import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const MAC_SCREENSAVER_APP = '/System/Library/CoreServices/ScreenSaverEngine.app';
const MAX_POLL_MS = 5_000;
const MIN_POLL_MS = 1_000;

/** Ask macOS to show the screen saver without touching the global preference. */
export async function launchMacScreenSaver() {
  await runFile('/usr/bin/open', ['-a', MAC_SCREENSAVER_APP], { timeout: 5_000 });
}

/**
 * Launch the screen saver once per idle period.
 *
 * The timer only runs while a wake session is active and the option is enabled,
 * and it steps with the remaining idle time instead of polling on a fixed beat.
 */
export function createScreenSaverController({
  powerMonitor,
  platform = process.platform,
  launch = launchMacScreenSaver,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  const supported = platform === 'darwin' && typeof powerMonitor?.getSystemIdleTime === 'function';
  let active = false;
  let enabled = false;
  let idleMinutes = 1;
  let lockedOrSuspended = false;
  let triggeredInCurrentIdle = false;
  let launching = false;
  let closed = false;
  let timer;

  function clearScheduled() {
    if (timer === undefined) return;
    clearTimer(timer);
    timer = undefined;
  }

  function scheduleNext(delayMs) {
    clearScheduled();
    if (closed || !supported || !active || !enabled || lockedOrSuspended) return;
    timer = setTimer(() => {
      timer = undefined;
      void tick();
    }, Math.max(MIN_POLL_MS, Math.min(MAX_POLL_MS, delayMs)));
    timer?.unref?.();
  }

  async function tick() {
    if (closed || !supported || !active || !enabled || lockedOrSuspended) return;
    const thresholdSec = Math.max(1, idleMinutes) * 60;
    let idleSec = 0;
    try {
      idleSec = Number(powerMonitor.getSystemIdleTime());
    } catch {
      scheduleNext(MAX_POLL_MS);
      return;
    }
    if (idleSec < thresholdSec) {
      // Activity returned (or the threshold is not reached): reset the latch and
      // step forward by the remaining idle time.
      triggeredInCurrentIdle = false;
      scheduleNext((thresholdSec - idleSec) * 1000);
      return;
    }
    if (!triggeredInCurrentIdle && !launching) {
      launching = true;
      triggeredInCurrentIdle = true;
      try {
        await launch();
      } catch {
        // A failed launch may retry on the next beat instead of staying stuck.
        triggeredInCurrentIdle = false;
      } finally {
        launching = false;
      }
    }
    scheduleNext(MAX_POLL_MS);
  }

  function onLockOrSuspend() {
    lockedOrSuspended = true;
    clearScheduled();
  }

  function onUnlockOrResume() {
    lockedOrSuspended = false;
    triggeredInCurrentIdle = false;
    if (active && enabled) scheduleNext(MIN_POLL_MS);
  }

  powerMonitor?.on?.('lock-screen', onLockOrSuspend);
  powerMonitor?.on?.('suspend', onLockOrSuspend);
  powerMonitor?.on?.('unlock-screen', onUnlockOrResume);
  powerMonitor?.on?.('resume', onUnlockOrResume);
  powerMonitor?.on?.('user-did-become-active', onUnlockOrResume);

  return {
    supported,
    configure(next) {
      if (closed) return;
      const wasRunning = active && enabled;
      const previousMinutes = idleMinutes;
      active = Boolean(next?.active);
      enabled = Boolean(next?.enabled);
      idleMinutes = Math.max(1, Math.trunc(Number(next?.idleMinutes) || 1));
      if (!active || !enabled || !supported) {
        triggeredInCurrentIdle = false;
        clearScheduled();
        return;
      }
      if (!wasRunning || previousMinutes !== idleMinutes) {
        triggeredInCurrentIdle = false;
        scheduleNext(MIN_POLL_MS);
      }
    },
    close() {
      closed = true;
      clearScheduled();
      powerMonitor?.removeListener?.('lock-screen', onLockOrSuspend);
      powerMonitor?.removeListener?.('suspend', onLockOrSuspend);
      powerMonitor?.removeListener?.('unlock-screen', onUnlockOrResume);
      powerMonitor?.removeListener?.('resume', onUnlockOrResume);
      powerMonitor?.removeListener?.('user-did-become-active', onUnlockOrResume);
    },
  };
}
