import { EventEmitter } from 'node:events';

/**
 * Deterministic clock with injectable timers.
 *
 * `advance()` fires every timer that becomes due, `jump()` moves the wall clock
 * without firing anything (system sleep), so expiry-on-resume can be tested.
 */
export function createManualTimers(start = 1_767_225_600_000) {
  let now = start;
  let sequence = 0;
  const timeouts = new Map();
  const intervals = new Map();

  const clock = () => now;
  const setTimer = (fn, delay) => {
    const id = ++sequence;
    timeouts.set(id, { fn, at: now + Math.max(0, Number(delay) || 0) });
    return id;
  };
  const clearTimer = id => { timeouts.delete(id); };
  const setRepeat = (fn, delay) => {
    const id = ++sequence;
    const every = Math.max(1, Number(delay) || 1);
    intervals.set(id, { fn, every, at: now + every });
    return id;
  };
  const clearRepeat = id => { intervals.delete(id); };

  function nextDue(target) {
    let pick;
    for (const [id, timer] of timeouts) {
      if (timer.at > target) continue;
      if (!pick || timer.at < pick.timer.at) pick = { id, timer, interval: false };
    }
    for (const [id, timer] of intervals) {
      if (timer.at > target) continue;
      if (!pick || timer.at < pick.timer.at) pick = { id, timer, interval: true };
    }
    return pick;
  }

  function fireDue(target) {
    for (let pick = nextDue(target); pick; pick = nextDue(target)) {
      now = Math.max(now, pick.timer.at);
      if (pick.interval) {
        pick.timer.at += pick.timer.every;
      } else {
        timeouts.delete(pick.id);
      }
      pick.timer.fn();
    }
  }

  function advance(ms) {
    const target = now + Math.max(0, ms);
    fireDue(target);
    now = target;
  }

  function jump(ms) {
    now += Math.max(0, ms);
  }

  return {
    clock,
    setTimer,
    clearTimer,
    setRepeat,
    clearRepeat,
    advance,
    jump,
    now: () => now,
    get pending() { return timeouts.size + intervals.size; },
  };
}

/** `powerSaveBlocker` double that records the live assertion and every transition. */
export function createBlocker({ failStart = false, failStop = false } = {}) {
  const locks = new Map();
  const history = [];
  let next = 0;
  return {
    locks,
    history,
    highest: 0,
    start(type) {
      if (failStart) throw new Error('start failed');
      const id = next++;
      locks.set(id, type);
      this.highest = Math.max(this.highest, locks.size);
      history.push({ op: 'start', id, type, size: locks.size });
      return id;
    },
    stop(id) {
      if (failStop) throw new Error('stop failed');
      locks.delete(id);
      history.push({ op: 'stop', id, size: locks.size });
    },
    isStarted: id => locks.has(id),
    reset() {
      locks.clear();
      history.length = 0;
      this.highest = 0;
    },
  };
}

/** In-memory replacement for `createJsonFileStore`. */
export function createMemoryStore({ options, session } = {}) {
  let state = {
    options: options ?? {},
    session: session ?? { mode: 'off', startedAt: null, endsAt: null, untilLabel: '' },
  };
  const store = {
    saved: [],
    load: () => state,
    save(next) {
      state = { options: next.options, session: next.session };
      store.saved.push(JSON.parse(JSON.stringify(state)));
    },
    get state() { return state; },
    failWrites: false,
  };
  const save = store.save;
  store.save = next => {
    if (store.failWrites) throw new Error('disk full');
    save(next);
  };
  return store;
}

export function createPowerMonitor({ onBattery = false, thermal = 'nominal', idleSec = 0 } = {}) {
  const monitor = new EventEmitter();
  monitor.isOnBatteryPower = () => onBattery;
  monitor.getCurrentThermalState = () => thermal;
  monitor.getSystemIdleTime = () => idleSec;
  return monitor;
}

export function createScreen(displays = [{ id: 1, internal: true }]) {
  const screen = new EventEmitter();
  screen.displays = displays;
  screen.getAllDisplays = () => screen.displays;
  return screen;
}
