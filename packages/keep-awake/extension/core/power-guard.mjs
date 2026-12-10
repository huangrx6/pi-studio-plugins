import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const DEFAULT_BATTERY_GRACE_MS = 3_000;
const DEFAULT_DISPLAY_GRACE_MS = 2_000;
const BATTERY_POLL_MS = 60_000;

/** Read the built-in battery and the active power source on macOS. */
export async function readMacBatteryStatus() {
  const { stdout } = await runFile('/usr/bin/pmset', ['-g', 'batt'], { timeout: 2_000 });
  const match = /InternalBattery[^\n]*?\b(\d{1,3})%/.exec(stdout);
  if (!match) return { hasBattery: false, onBattery: false, percent: null };
  const percent = Math.min(100, Number(match[1]));
  const onBattery = /Now drawing from 'Battery Power'/.test(stdout);
  return { hasBattery: true, onBattery, percent };
}

function countExternalDisplays(screenApi, hasBattery = false) {
  if (typeof screenApi?.getAllDisplays !== 'function') return 0;
  try {
    const displays = screenApi.getAllDisplays() || [];
    const internalCount = displays.filter(display => display.internal === true).length;
    if (internalCount > 0) return Math.max(0, displays.length - internalCount);
    // In clamshell mode a laptop's built-in display is disabled, leaving only
    // external displays with `internal === false`.
    if (hasBattery) return displays.filter(display => display.internal === false).length;
    return Math.max(0, displays.length - 1);
  } catch {
    return 0;
  }
}

/**
 * Power and departure guard.
 *
 * Emits `power-update`, `battery-disconnected` (3 s debounce on AC→battery),
 * `ac-connected`, `external-display-removed` (2 s debounce), `low-battery` and
 * `screen-locked`. The engine decides what each event means for the session.
 */
export function createPowerGuard({
  powerMonitor,
  screen,
  platform = process.platform,
  readBattery = platform === 'darwin' ? readMacBatteryStatus : null,
  batteryGraceMs = DEFAULT_BATTERY_GRACE_MS,
  displayGraceMs = DEFAULT_DISPLAY_GRACE_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  setRepeat = setInterval,
  clearRepeat = clearInterval,
}) {
  let batterySupported = typeof powerMonitor?.isOnBatteryPower === 'function' || Boolean(readBattery);
  const displaySupported = typeof screen?.on === 'function' && typeof screen?.getAllDisplays === 'function';

  let hasInternalBattery = false;
  let onBattery = Boolean(powerMonitor?.isOnBatteryPower?.());
  let batteryPercent = null;
  let externalDisplayCount = countExternalDisplays(screen, hasInternalBattery);
  let hadExternalDisplay = externalDisplayCount > 0;
  let sessionActive = false;
  let lowBatteryThreshold = 20;
  let batteryGraceTimer;
  let displayGraceTimer;
  let batteryPollTimer;
  let batteryPolling = false;
  let sampleEpoch = 0;
  let closed = false;
  const listeners = new Set();

  function currentSnapshot() {
    return { onBattery, batteryPercent, externalDisplayCount };
  }

  function emit(event) {
    if (closed) return;
    const payload = { ...event, power: currentSnapshot() };
    for (const listener of listeners) {
      try {
        listener(payload);
      } catch {
        // Guard events never depend on a subscriber succeeding.
      }
    }
  }

  function clearBatteryGrace() {
    if (batteryGraceTimer === undefined) return;
    clearTimer(batteryGraceTimer);
    batteryGraceTimer = undefined;
  }

  function clearDisplayGrace() {
    if (displayGraceTimer === undefined) return;
    clearTimer(displayGraceTimer);
    displayGraceTimer = undefined;
  }

  function stopBatteryPoll() {
    batteryPolling = false;
    sampleEpoch += 1;
    if (batteryPollTimer === undefined) return;
    clearRepeat(batteryPollTimer);
    batteryPollTimer = undefined;
  }

  async function sampleBattery() {
    if (closed || !readBattery) return;
    const epoch = sampleEpoch;
    try {
      const info = await readBattery();
      if (closed || epoch !== sampleEpoch) return;
      if (!info?.hasBattery) {
        hasInternalBattery = false;
        if (batterySupported) {
          batterySupported = false;
          stopBatteryPoll();
          emit({ type: 'power-update' });
        }
        return;
      }
      hasInternalBattery = true;
      batteryPercent = info.percent;
      onBattery = info.onBattery;
      emit({ type: 'power-update' });
      if (onBattery
        && lowBatteryThreshold > 0
        && batteryPercent !== null
        && batteryPercent <= lowBatteryThreshold) {
        emit({ type: 'low-battery', percent: batteryPercent });
      }
    } catch {
      // A transient pmset failure must not interrupt an active session.
    }
  }

  function syncBatteryPoll() {
    const wanted = !closed
      && batterySupported
      && Boolean(readBattery)
      && sessionActive
      && onBattery
      && lowBatteryThreshold > 0;
    if (!wanted) {
      stopBatteryPoll();
      return;
    }
    // Reconciles happen every 30 s for a timed session; restarting the interval
    // there would push the 60 s sample forever past the deadline.
    if (batteryPolling) return;
    batteryPolling = true;
    void sampleBattery();
    batteryPollTimer = setRepeat(() => { void sampleBattery(); }, BATTERY_POLL_MS);
    batteryPollTimer?.unref?.();
  }

  function handleOnBattery() {
    clearBatteryGrace();
    sampleEpoch += 1;
    onBattery = true;
    emit({ type: 'power-update' });
    syncBatteryPoll();
    batteryGraceTimer = setTimer(() => {
      batteryGraceTimer = undefined;
      if (closed || !onBattery) return;
      emit({ type: 'battery-disconnected' });
    }, batteryGraceMs);
    batteryGraceTimer?.unref?.();
  }

  function handleOnAC() {
    clearBatteryGrace();
    onBattery = false;
    stopBatteryPoll();
    emit({ type: 'ac-connected' });
  }

  function handleDisplayAdded() {
    clearDisplayGrace();
    externalDisplayCount = countExternalDisplays(screen, hasInternalBattery);
    if (externalDisplayCount > 0) hadExternalDisplay = true;
    emit({ type: 'power-update' });
  }

  function handleDisplayRemoved() {
    clearDisplayGrace();
    externalDisplayCount = countExternalDisplays(screen, hasInternalBattery);
    emit({ type: 'power-update' });
    if (hadExternalDisplay && externalDisplayCount === 0) {
      displayGraceTimer = setTimer(() => {
        displayGraceTimer = undefined;
        if (closed) return;
        externalDisplayCount = countExternalDisplays(screen, hasInternalBattery);
        if (externalDisplayCount === 0) {
          hadExternalDisplay = false;
          emit({ type: 'external-display-removed' });
        }
      }, displayGraceMs);
      displayGraceTimer?.unref?.();
    }
  }

  function handleScreenLock() {
    emit({ type: 'screen-locked' });
  }

  powerMonitor?.on?.('on-battery', handleOnBattery);
  powerMonitor?.on?.('on-ac', handleOnAC);
  powerMonitor?.on?.('lock-screen', handleScreenLock);
  screen?.on?.('display-added', handleDisplayAdded);
  screen?.on?.('display-removed', handleDisplayRemoved);

  // Probe once so battery-less desktop Macs hide battery-only controls and
  // clamshell MacBooks accurately count external displays.
  if (readBattery) {
    const initialEpoch = sampleEpoch;
    void Promise.resolve().then(() => readBattery()).then(info => {
      if (closed || initialEpoch !== sampleEpoch || !info) return;
      if (!info.hasBattery) {
        hasInternalBattery = false;
        if (batterySupported) {
          batterySupported = false;
          stopBatteryPoll();
          emit({ type: 'power-update' });
        }
        return;
      }
      hasInternalBattery = true;
      batteryPercent = info.percent;
      externalDisplayCount = countExternalDisplays(screen, true);
      if (externalDisplayCount > 0) hadExternalDisplay = true;
      emit({ type: 'power-update' });
    }).catch(() => {});
  }

  return {
    get snapshot() { return currentSnapshot(); },
    get capabilities() { return { battery: batterySupported, display: displaySupported }; },
    configure(next) {
      if (closed) return;
      sessionActive = Boolean(next?.sessionActive);
      lowBatteryThreshold = Math.max(0, Math.trunc(Number(next?.lowBatteryThreshold) || 0));
      syncBatteryPoll();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      closed = true;
      clearBatteryGrace();
      clearDisplayGrace();
      stopBatteryPoll();
      powerMonitor?.removeListener?.('on-battery', handleOnBattery);
      powerMonitor?.removeListener?.('on-ac', handleOnAC);
      powerMonitor?.removeListener?.('lock-screen', handleScreenLock);
      screen?.removeListener?.('display-added', handleDisplayAdded);
      screen?.removeListener?.('display-removed', handleDisplayRemoved);
      listeners.clear();
    },
  };
}
