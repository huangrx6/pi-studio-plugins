import { IDLE_SESSION, MAX_DURATION_MINUTES, normalizeOptions } from './store.mjs';

// A short slice keeps the status label and the wall-clock expiry honest without
// overflowing 32-bit timers for long sessions.
const MAX_TIMER_SLICE_MS = 30_000;
const MINUTE_MS = 60_000;

export function computeUntilTarget(hour, minute, nowMs = Date.now()) {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error('小时必须在 0–23 之间');
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) throw new Error('分钟必须在 0–59 之间');
  const target = new Date(nowMs);
  target.setHours(hour, minute, 0, 0);
  const tomorrow = target.getTime() <= nowMs;
  if (tomorrow) target.setDate(target.getDate() + 1);
  const label = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return { endsAt: target.getTime(), untilLabel: tomorrow ? `明天 ${label}` : label };
}

export function formatShortRemaining(remainingMs) {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return '<1m';
  const totalMinutes = Math.ceil(remainingMs / MINUTE_MS);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

function chipText(active, status, mode, remainingMs) {
  if (status === '状态异常') return '防休眠 · 异常';
  if (status === '已暂停') return '防休眠 · 暂停';
  if (mode === 'off') return '关闭';
  if (mode === 'indefinite') return active ? '唤醒 · ∞' : '无限期 · 未生效';
  return active ? `唤醒 · ${formatShortRemaining(remainingMs)}` : '定时 · 未生效';
}

function detailText(mode, untilLabel, status) {
  const names = {
    off: '关闭',
    indefinite: '无限期',
    duration: '定时唤醒',
    until: untilLabel ? `直到 ${untilLabel}` : '定时唤醒',
  };
  return `${names[mode]} · ${status}`;
}

/**
 * Session state machine plus the system power assertion.
 *
 * Everything here is host-agnostic: the caller injects Electron's
 * `powerSaveBlocker`/`powerMonitor`, a JSON store and the optional guard,
 * screen-saver and lid helpers.
 */
export function createKeepAwakeEngine({
  blocker,
  powerMonitor,
  store,
  powerGuard,
  screenSaver,
  lidControl,
  clock = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  const initial = store?.load?.() ?? { options: normalizeOptions(), session: { ...IDLE_SESSION } };
  let options = normalizeOptions(initial.options);
  let session = { ...initial.session };
  let powerState = powerGuard?.snapshot
    ? { ...powerGuard.snapshot }
    : { onBattery: false, batteryPercent: null, externalDisplayCount: 0 };
  let pausedByBattery = false;
  let lastAutoReason = '';
  let blockerId;
  let blockerType;
  let expiryTimer;
  let closed = false;
  let snapshot;
  const listeners = new Set();

  function persist() {
    try {
      store?.save?.({ options, session });
    } catch {
      // A failed write must not desynchronise the real system power state.
    }
  }

  function clearExpiryTimer() {
    if (expiryTimer === undefined) return;
    clearTimer(expiryTimer);
    expiryTimer = undefined;
  }

  function scheduleExpiry(now) {
    clearExpiryTimer();
    if (closed) return;
    if ((session.mode !== 'duration' && session.mode !== 'until') || !session.endsAt) return;
    const remaining = session.endsAt - now;
    if (remaining <= 0) return;
    expiryTimer = setTimer(() => {
      expiryTimer = undefined;
      reconcile();
    }, Math.min(remaining, MAX_TIMER_SLICE_MS));
    expiryTimer?.unref?.();
  }

  function desiredBlockerType() {
    return options.allowDisplaySleep ? 'prevent-app-suspension' : 'prevent-display-sleep';
  }

  function alignBlocker(wanted) {
    const targetType = desiredBlockerType();
    let active = blockerId !== undefined && blocker.isStarted(blockerId);
    if (!active) {
      blockerId = undefined;
      blockerType = undefined;
    }
    if (wanted) {
      if (!active) {
        const nextId = blocker.start(targetType);
        if (!blocker.isStarted(nextId)) throw new Error('start-failed');
        blockerId = nextId;
        blockerType = targetType;
      } else if (blockerType !== targetType) {
        // Start the next assertion before releasing the previous one so the
        // machine can never suspend inside the switch.
        const previousId = blockerId;
        const nextId = blocker.start(targetType);
        if (!blocker.isStarted(nextId)) throw new Error('switch-failed');
        blockerId = nextId;
        blockerType = targetType;
        blocker.stop(previousId);
        if (blocker.isStarted(previousId)) throw new Error('switch-stop-failed');
      }
      return true;
    }
    if (active) {
      blocker.stop(blockerId);
      if (blocker.isStarted(blockerId)) throw new Error('stop-failed');
      blockerId = undefined;
      blockerType = undefined;
    }
    return false;
  }

  function reconcile() {
    const now = clock();
    if (!closed
      && (session.mode === 'duration' || session.mode === 'until')
      && session.endsAt
      && now >= session.endsAt) {
      session = { ...IDLE_SESSION };
      if (pausedByBattery) {
        pausedByBattery = false;
        lastAutoReason = '';
      }
      persist();
    }
    if (session.mode === 'off') pausedByBattery = false;

    const wanted = !closed && !pausedByBattery && session.mode !== 'off';
    let active = false;
    let error = '';
    try {
      active = alignBlocker(wanted);
    } catch {
      active = blockerId !== undefined && blocker.isStarted(blockerId);
      error = wanted ? '系统未确认防休眠请求' : '系统未确认释放防休眠请求';
    }

    let status = '未生效';
    if (error) status = '状态异常';
    else if (pausedByBattery) status = '已暂停';
    else if (active) status = '已生效';

    powerGuard?.configure?.({
      sessionActive: !closed && (session.mode !== 'off' || Boolean(lidControl?.snapshot?.enabled)),
      lowBatteryThreshold: options.lowBatteryThreshold,
    });
    screenSaver?.configure?.({
      active: wanted && active,
      enabled: options.screenSaverEnabled,
      idleMinutes: options.screenSaverIdleMinutes,
    });
    lidControl?.setWanted?.(wanted && active);
    scheduleExpiry(now);

    const remainingMs = (session.mode === 'duration' || session.mode === 'until') && session.endsAt
      ? Math.max(0, session.endsAt - now)
      : null;
    const lidState = lidControl?.snapshot;
    const next = {
      mode: session.mode,
      active,
      paused: pausedByBattery,
      status,
      chipLabel: chipText(active, status, session.mode, remainingMs),
      label: detailText(session.mode, session.untilLabel, status),
      lastAutoReason,
      error,
      startedAt: session.startedAt,
      endsAt: session.endsAt,
      remainingMs,
      untilLabel: session.untilLabel,
      power: { ...powerState },
      options: { ...options },
      capabilities: {
        screenSaverSupported: Boolean(screenSaver?.supported),
        batteryGuardSupported: Boolean(powerGuard?.capabilities?.battery),
        displayGuardSupported: Boolean(powerGuard?.capabilities?.display),
      },
      ...(lidState ? { lid: { ...lidState } } : {}),
    };

    const changed = !snapshot
      || snapshot.mode !== next.mode
      || snapshot.active !== next.active
      || snapshot.paused !== next.paused
      || snapshot.status !== next.status
      || snapshot.chipLabel !== next.chipLabel
      || snapshot.lastAutoReason !== next.lastAutoReason
      || snapshot.error !== next.error
      || snapshot.startedAt !== next.startedAt
      || snapshot.endsAt !== next.endsAt
      || snapshot.untilLabel !== next.untilLabel
      || snapshot.power.onBattery !== next.power.onBattery
      || snapshot.power.batteryPercent !== next.power.batteryPercent
      || snapshot.power.externalDisplayCount !== next.power.externalDisplayCount
      || snapshot.capabilities.screenSaverSupported !== next.capabilities.screenSaverSupported
      || snapshot.capabilities.batteryGuardSupported !== next.capabilities.batteryGuardSupported
      || snapshot.capabilities.displayGuardSupported !== next.capabilities.displayGuardSupported
      || JSON.stringify(snapshot.options) !== JSON.stringify(next.options)
      || snapshot.lid?.phase !== next.lid?.phase
      || snapshot.lid?.enabled !== next.lid?.enabled
      || snapshot.lid?.message !== next.lid?.message;

    snapshot = next;
    if (!changed) return snapshot;
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // A broken subscriber must not stop the power reconciliation.
      }
    }
    return snapshot;
  }

  function autoStopSession(reason, { disableLid = true } = {}) {
    if (disableLid && lidControl?.snapshot?.enabled) {
      try { lidControl.setEnabled(false); } catch { /* the lid guard reports its own failure */ }
    }
    if (session.mode === 'off' && !pausedByBattery) {
      if (!disableLid) return;
      lastAutoReason = reason;
      reconcile();
      return;
    }
    session = { ...IDLE_SESSION };
    pausedByBattery = false;
    lastAutoReason = reason;
    persist();
    reconcile();
  }

  function handleGuardEvent(event) {
    if (closed) return;
    if (event.power) powerState = { ...event.power };
    switch (event.type) {
      case 'power-update':
        reconcile();
        return;
      case 'battery-disconnected': {
        const lidWasOn = Boolean(lidControl?.snapshot?.enabled);
        if (options.stopLidOnBattery && lidWasOn) {
          try { lidControl.setEnabled(false); } catch { /* reported by the lid guard */ }
        }
        if (session.mode === 'off') {
          if (options.stopLidOnBattery && lidWasOn) {
            lastAutoReason = '已拔掉充电器，合盖运行已自动关闭。';
          }
          reconcile();
          return;
        }
        if (options.onBatteryPolicy === 'stop') {
          autoStopSession('已拔掉充电器，防休眠会话已自动结束。', { disableLid: options.stopLidOnBattery });
        } else if (options.onBatteryPolicy === 'pause') {
          pausedByBattery = true;
          lastAutoReason = '已拔掉充电器，防休眠已暂停，重新插电后将自动恢复。';
          reconcile();
        } else {
          if (options.stopLidOnBattery && lidWasOn) {
            lastAutoReason = '已拔掉充电器，合盖运行已自动关闭（普通防休眠继续运行）。';
          }
          reconcile();
        }
        return;
      }
      case 'ac-connected':
        if (pausedByBattery) {
          pausedByBattery = false;
          lastAutoReason = '';
        }
        reconcile();
        return;
      case 'external-display-removed':
        if (options.stopOnExternalDisplayRemoved
          && (session.mode !== 'off' || lidControl?.snapshot?.enabled)) {
          autoStopSession('已断开外接显示器，防休眠与合盖运行已自动结束。', { disableLid: true });
        } else {
          reconcile();
        }
        return;
      case 'low-battery':
        if (options.lowBatteryThreshold > 0
          && (session.mode !== 'off' || lidControl?.snapshot?.enabled)) {
          autoStopSession(
            `电池电量已降至 ${event.percent}%（≤ ${options.lowBatteryThreshold}%），已自动结束防休眠。`,
            { disableLid: true },
          );
        }
        return;
      case 'screen-locked':
        if (options.stopOnScreenLock && session.mode !== 'off') {
          autoStopSession('屏幕已锁定，防休眠会话已自动结束。', { disableLid: true });
        }
        return;
      default:
        reconcile();
    }
  }

  function assertOpen() {
    if (closed) throw new Error('防休眠引擎已关闭');
  }

  function startSession(next) {
    assertOpen();
    pausedByBattery = false;
    lastAutoReason = '';
    session = next;
    persist();
    return reconcile();
  }

  function startIndefinite() {
    return startSession({ mode: 'indefinite', startedAt: clock(), endsAt: null, untilLabel: '' });
  }

  function startDuration(minutes) {
    assertOpen();
    const value = Number(minutes);
    if (!Number.isInteger(value) || value < 1 || value > MAX_DURATION_MINUTES) {
      throw new Error(`定时时长必须在 1–${MAX_DURATION_MINUTES} 分钟之间`);
    }
    const now = clock();
    return startSession({ mode: 'duration', startedAt: now, endsAt: now + value * MINUTE_MS, untilLabel: '' });
  }

  function startUntil(hour, minute) {
    assertOpen();
    const now = clock();
    const target = computeUntilTarget(hour, minute, now);
    return startSession({ mode: 'until', startedAt: now, ...target });
  }

  function extend(minutes) {
    assertOpen();
    const value = Number(minutes);
    if (!Number.isInteger(value) || value < 1 || value > MAX_DURATION_MINUTES) {
      throw new Error('延长时间无效');
    }
    if ((session.mode !== 'duration' && session.mode !== 'until') || !session.endsAt) {
      throw new Error('仅定时会话支持延长时间');
    }
    const now = clock();
    const maximum = now + MAX_DURATION_MINUTES * MINUTE_MS;
    const endsAt = Math.min(Math.max(session.endsAt, now) + value * MINUTE_MS, maximum);
    session = { ...session, mode: 'duration', endsAt, untilLabel: '' };
    persist();
    return reconcile();
  }

  function stop() {
    assertOpen();
    pausedByBattery = false;
    lastAutoReason = '';
    session = { ...IDLE_SESSION };
    persist();
    return reconcile();
  }

  function updateOptions(patch) {
    assertOpen();
    options = normalizeOptions(patch, options);
    if (pausedByBattery) {
      if (options.onBatteryPolicy === 'keep') {
        pausedByBattery = false;
        lastAutoReason = '';
      } else if (options.onBatteryPolicy === 'stop') {
        autoStopSession('当前为电池供电，防休眠会话已按设置结束。', { disableLid: options.stopLidOnBattery });
        return snapshot;
      }
    }
    persist();
    return reconcile();
  }

  function dismissNotice() {
    assertOpen();
    lastAutoReason = '';
    return reconcile();
  }

  function setLidEnabled(enabled) {
    assertOpen();
    if (!lidControl || typeof enabled !== 'boolean') throw new Error('当前设备不支持合盖运行');
    lidControl.setEnabled(enabled);
    return reconcile();
  }

  function invoke(method, params = {}) {
    switch (method) {
      case 'startIndefinite': return startIndefinite();
      case 'startDuration': return startDuration(params?.minutes);
      case 'startUntil': return startUntil(params?.hour, params?.minute);
      case 'extend': return extend(params?.minutes);
      case 'stop': return stop();
      case 'updateOptions': return updateOptions(params);
      case 'setLidEnabled': return setLidEnabled(params?.enabled);
      case 'dismissNotice': return dismissNotice();
      case 'retry': return reconcile();
      default: throw new Error(`不支持的防休眠操作：${String(method)}`);
    }
  }

  const offGuard = powerGuard?.subscribe?.(handleGuardEvent);
  const onResume = () => reconcile();
  powerMonitor?.on?.('resume', onResume);
  lidControl?.setOnChange?.(() => reconcile());
  reconcile();

  return {
    get snapshot() { return snapshot; },
    invoke,
    subscribe(listener) {
      listeners.add(listener);
      listener(snapshot);
      return () => listeners.delete(listener);
    },
    close() {
      if (closed) return;
      closed = true;
      clearExpiryTimer();
      offGuard?.();
      powerMonitor?.removeListener?.('resume', onResume);
      // Reconcile while the helpers are still alive so the assertion and the lid
      // request are released before their listeners go away.
      reconcile();
      powerGuard?.close?.();
      screenSaver?.close?.();
      lidControl?.close?.();
      listeners.clear();
    },
  };
}
