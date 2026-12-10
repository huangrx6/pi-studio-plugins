import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { computeUntilTarget, createKeepAwakeEngine, formatShortRemaining } from '../packages/keep-awake/extension/core/engine.mjs';
import {
  createJsonFileStore,
  normalizeOptions,
  normalizePersistedState,
} from '../packages/keep-awake/extension/core/store.mjs';
import {
  createBlocker,
  createManualTimers,
  createMemoryStore,
  createPowerMonitor,
} from './helpers/keep-awake-fakes.mjs';

const IDLE = { mode: 'off', startedAt: null, endsAt: null, untilLabel: '' };

function createGuard({ battery = true, display = true } = {}) {
  const listeners = new Set();
  let snapshot = { onBattery: false, batteryPercent: 100, externalDisplayCount: 0 };
  const guard = {
    configured: [],
    closed: false,
    capabilities: { battery, display },
    get snapshot() { return snapshot; },
    configure(next) { guard.configured.push(next); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    send(event) {
      if (event.power) snapshot = event.power;
      for (const listener of listeners) listener({ ...event, power: snapshot });
    },
    close() { guard.closed = true; listeners.clear(); },
  };
  return guard;
}

function createScreenSaver() {
  return {
    supported: true,
    configured: [],
    closed: false,
    configure(next) { this.configured.push(next); },
    close() { this.closed = true; },
  };
}

function createLid() {
  const lid = {
    snapshot: { phase: 'off', enabled: false, message: '' },
    wanted: [],
    changes: 0,
    closed: false,
    thermal: 0,
    setOnChange(listener) { lid.onChange = listener; },
    setWanted(value) { lid.wanted.push(value); },
    setEnabled(value) {
      lid.snapshot = { ...lid.snapshot, phase: value ? 'active' : 'off', enabled: value };
      lid.onChange?.();
    },
    close() { lid.closed = true; },
  };
  return lid;
}

function fixture({ options, session } = {}) {
  const timers = createManualTimers();
  const blocker = createBlocker();
  const store = createMemoryStore({ options, session });
  const monitor = createPowerMonitor();
  const guard = createGuard();
  const screenSaver = createScreenSaver();
  const lid = createLid();
  const engine = createKeepAwakeEngine({
    blocker,
    powerMonitor: monitor,
    store,
    powerGuard: guard,
    screenSaver,
    lidControl: lid,
    clock: timers.clock,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  return { engine, blocker, store, monitor, guard, screenSaver, lid, timers };
}

test('the wall clock stays the only source of truth for timed sessions', () => {
  const founded = new Date(2026, 0, 1, 23, 30, 0, 0).getTime();
  assert.deepEqual(computeUntilTarget(1, 0, founded), {
    endsAt: new Date(2026, 0, 2, 1, 0, 0, 0).getTime(),
    untilLabel: '明天 01:00',
  });
  assert.deepEqual(computeUntilTarget(23, 59, founded), {
    endsAt: new Date(2026, 0, 1, 23, 59, 0, 0).getTime(),
    untilLabel: '23:59',
  });
  assert.throws(() => computeUntilTarget(24, 0, founded), /小时/);
  assert.throws(() => computeUntilTarget(8, 60, founded), /分钟/);
  assert.equal(formatShortRemaining(45 * 60_000), '45m');
  assert.equal(formatShortRemaining(90 * 60_000), '1h 30m');
  assert.equal(formatShortRemaining(0), '<1m');
});

test('starting, extending and stopping a session follows the blocker and the label', () => {
  const f = fixture();
  assert.equal(f.engine.snapshot.mode, 'off');
  assert.equal(f.engine.snapshot.chipLabel, '关闭');

  const indefinite = f.engine.invoke('startIndefinite');
  assert.equal(indefinite.mode, 'indefinite');
  assert.equal(indefinite.active, true);
  assert.equal(indefinite.chipLabel, '唤醒 · ∞');
  assert.deepEqual([...f.blocker.locks.values()], ['prevent-app-suspension']);

  const duration = f.engine.invoke('startDuration', { minutes: 45 });
  assert.equal(duration.chipLabel, '唤醒 · 45m');
  assert.equal(duration.label, '定时唤醒 · 已生效');
  assert.equal(f.engine.invoke('extend', { minutes: 15 }).endsAt, duration.endsAt + 15 * 60_000);

  assert.throws(() => f.engine.invoke('extend', { minutes: 0 }), /延长/);
  assert.throws(() => f.engine.invoke('startDuration', { minutes: 1_441 }), /1–1440/);
  assert.throws(() => f.engine.invoke('startDuration', { minutes: 1.5 }), /1–1440/);
  assert.throws(() => f.engine.invoke('unknown'), /不支持/);

  const stopped = f.engine.invoke('stop');
  assert.equal(stopped.mode, 'off');
  assert.equal(f.blocker.locks.size, 0);
  assert.equal(f.guard.configured.at(-1).sessionActive, false);
  assert.equal(f.screenSaver.configured.at(-1).active, false);
  // A stopped engine still keeps the persisted preferences.
  assert.deepEqual(f.store.state.options, normalizeOptions());
  assert.deepEqual(f.store.state.session, IDLE);
});

test('a timed session expires through the sliced timer and releases the assertion', () => {
  const f = fixture();
  const started = f.engine.invoke('startDuration', { minutes: 2 });
  assert.equal(f.timers.pending > 0, true);

  f.timers.advance(30_000);
  assert.equal(f.engine.snapshot.mode, 'duration');
  assert.equal(f.engine.snapshot.chipLabel, '唤醒 · 2m');

  f.timers.advance(90_000);
  assert.equal(f.engine.snapshot.mode, 'off');
  assert.equal(f.engine.snapshot.active, false);
  assert.equal(f.blocker.locks.size, 0);
  assert.equal(f.timers.pending, 0);
  assert.equal(started.endsAt - f.timers.now(), 0);
});

test('system sleep cannot extend a session because resume re-checks the wall clock', () => {
  const f = fixture();
  f.engine.invoke('startUntil', { hour: 8, minute: 0 });
  assert.equal(f.engine.snapshot.mode, 'until');
  assert.match(f.engine.snapshot.untilLabel, /^\d{2}:\d{2}$|^明天 \d{2}:\d{2}$/);

  f.timers.jump(25 * 60 * 60 * 1000);
  assert.equal(f.engine.snapshot.mode, 'until');
  f.monitor.emit('resume');
  assert.equal(f.engine.snapshot.mode, 'off');
  assert.equal(f.blocker.locks.size, 0);
});

test('switching the display policy keeps one assertion alive at every instant', () => {
  const f = fixture();
  f.engine.invoke('startIndefinite');
  assert.deepEqual([...f.blocker.locks.values()], ['prevent-app-suspension']);

  f.blocker.history.length = 0;
  f.engine.invoke('updateOptions', { allowDisplaySleep: false });
  assert.deepEqual([...f.blocker.locks.values()], ['prevent-display-sleep']);
  assert.deepEqual(f.blocker.history.map(item => `${item.op}#${item.id}:${item.size}`), ['start#1:2', 'stop#0:1']);
  assert.equal(f.blocker.highest, 2);

  f.blocker.history.length = 0;
  f.engine.invoke('updateOptions', { allowDisplaySleep: true });
  assert.deepEqual([...f.blocker.locks.values()], ['prevent-app-suspension']);
  assert.equal(f.blocker.history.every(item => item.size >= 1), true);
});

test('battery, display, low-power and lock guards stop the session they protect', () => {
  const f = fixture({ options: { onBatteryPolicy: 'stop' } });
  f.engine.invoke('startIndefinite');

  // A 3 s debounce is the guard's job; the engine reacts to the confirmed event.
  f.guard.send({ type: 'battery-disconnected' });
  assert.equal(f.engine.snapshot.mode, 'off');
  assert.match(f.engine.snapshot.lastAutoReason, /拔掉充电器/);
  assert.equal(f.blocker.locks.size, 0);

  f.engine.invoke('dismissNotice');
  assert.equal(f.engine.snapshot.lastAutoReason, '');

  const pause = fixture({ options: { onBatteryPolicy: 'pause' } });
  pause.engine.invoke('startDuration', { minutes: 30 });
  pause.guard.send({ type: 'battery-disconnected' });
  assert.equal(pause.engine.snapshot.paused, true);
  assert.equal(pause.engine.snapshot.status, '已暂停');
  assert.equal(pause.engine.snapshot.chipLabel, '防休眠 · 暂停');
  assert.equal(pause.blocker.locks.size, 0);
  pause.guard.send({ type: 'ac-connected' });
  assert.equal(pause.engine.snapshot.paused, false);
  assert.equal(pause.engine.snapshot.active, true);

  const keep = fixture({ options: { onBatteryPolicy: 'keep', stopLidOnBattery: true } });
  keep.engine.invoke('startIndefinite');
  keep.engine.invoke('setLidEnabled', { enabled: true });
  assert.equal(keep.lid.snapshot.enabled, true);
  keep.guard.send({ type: 'battery-disconnected' });
  assert.equal(keep.engine.snapshot.mode, 'indefinite');
  assert.equal(keep.engine.snapshot.active, true);
  assert.equal(keep.lid.snapshot.enabled, false);
  assert.match(keep.engine.snapshot.lastAutoReason, /合盖运行/);

  const display = fixture({ options: { stopOnExternalDisplayRemoved: true } });
  display.engine.invoke('startIndefinite');
  display.guard.send({ type: 'external-display-removed' });
  assert.equal(display.engine.snapshot.mode, 'off');
  assert.match(display.engine.snapshot.lastAutoReason, /外接显示器/);

  const low = fixture({ options: { lowBatteryThreshold: 20 } });
  low.engine.invoke('startIndefinite');
  low.guard.send({ type: 'low-battery', percent: 18 });
  assert.equal(low.engine.snapshot.mode, 'off');
  assert.match(low.engine.snapshot.lastAutoReason, /18%/);

  const lock = fixture({ options: { stopOnScreenLock: true } });
  lock.engine.invoke('startIndefinite');
  lock.guard.send({ type: 'screen-locked' });
  assert.equal(lock.engine.snapshot.mode, 'off');

  const unlocked = fixture({ options: { stopOnScreenLock: false } });
  unlocked.engine.invoke('startIndefinite');
  unlocked.guard.send({ type: 'screen-locked' });
  assert.equal(unlocked.engine.snapshot.mode, 'indefinite');
});

test('the lid follows the real session and ends on quit or a disabled engine', () => {
  const f = fixture();
  f.engine.invoke('setLidEnabled', { enabled: true });
  assert.equal(f.lid.wanted.at(-1), false);

  f.engine.invoke('startIndefinite');
  assert.equal(f.lid.wanted.at(-1), true);
  f.engine.invoke('stop');
  // Stopping the session releases the assertion but keeps the authorization armed.
  assert.equal(f.lid.wanted.at(-1), false);

  f.engine.invoke('startDuration', { minutes: 10 });
  assert.equal(f.lid.wanted.at(-1), true);

  f.engine.close();
  assert.equal(f.guard.configured.at(-1).sessionActive, false);
  assert.equal(f.blocker.locks.size, 0);
  assert.equal(f.lid.closed, true);
  assert.equal(f.guard.closed, true);
  assert.equal(f.screenSaver.closed, true);
  assert.equal(f.monitor.listenerCount('resume'), 0);
  assert.equal(f.timers.pending, 0);
});

test('paused sessions settle cleanly when policy changes to stop or when the timer expires', () => {
  const switched = fixture({ options: { onBatteryPolicy: 'pause' } });
  switched.engine.invoke('startIndefinite');
  switched.guard.send({ type: 'battery-disconnected' });
  assert.equal(switched.engine.snapshot.paused, true);
  switched.engine.invoke('updateOptions', { onBatteryPolicy: 'stop' });
  assert.equal(switched.engine.snapshot.mode, 'off');
  assert.equal(switched.engine.snapshot.paused, false);
  assert.equal(switched.blocker.locks.size, 0);
  switched.engine.close();

  const expired = fixture({ options: { onBatteryPolicy: 'pause' } });
  expired.engine.invoke('startDuration', { minutes: 2 });
  expired.guard.send({ type: 'battery-disconnected' });
  assert.equal(expired.engine.snapshot.paused, true);
  assert.match(expired.engine.snapshot.lastAutoReason, /暂停/);
  expired.timers.advance(2 * 60_000);
  assert.equal(expired.engine.snapshot.mode, 'off');
  assert.equal(expired.engine.snapshot.paused, false);
  assert.equal(expired.engine.snapshot.lastAutoReason, '');
  expired.engine.close();
});

test('native and storage failures surface instead of pretending success', () => {
  const timers = createManualTimers();
  const blocker = createBlocker({ failStart: true });
  const store = createMemoryStore();
  const engine = createKeepAwakeEngine({
    blocker, powerMonitor: createPowerMonitor(), store, clock: timers.clock,
    setTimer: timers.setTimer, clearTimer: timers.clearTimer,
  });
  const failed = engine.invoke('startIndefinite');
  assert.equal(failed.active, false);
  assert.equal(failed.status, '状态异常');
  assert.match(failed.error, /防休眠请求/);
  engine.close();

  const working = fixture();
  working.store.failWrites = true;
  // A failed write must not stop the system assertion from being aligned.
  const started = working.engine.invoke('startDuration', { minutes: 5 });
  assert.equal(started.active, true);
  assert.equal(working.blocker.locks.size, 1);
  working.engine.close();
  assert.equal(working.blocker.locks.size, 0);
});

test('a persisted session resumes inside one boot and never across a cold start', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-keep-awake-'));
  try {
    const file = path.join(directory, 'state.json');
    const now = new Date(2026, 0, 1, 12, 0, 0, 0).getTime();
    const store = createJsonFileStore(file, { bootId: 'boot-a', clock: () => now });
    store.save({
      options: { allowDisplaySleep: false, lowBatteryThreshold: 30 },
      session: { mode: 'duration', startedAt: now - 60_000, endsAt: now + 600_000, untilLabel: '' },
    });

    const sameBoot = createJsonFileStore(file, { bootId: 'boot-a', clock: () => now }).load();
    assert.equal(sameBoot.session.mode, 'duration');
    assert.equal(sameBoot.options.allowDisplaySleep, false);
    assert.equal(sameBoot.options.lowBatteryThreshold, 30);

    const coldStart = createJsonFileStore(file, { bootId: 'boot-b', clock: () => now }).load();
    assert.deepEqual(coldStart.session, IDLE);
    assert.equal(coldStart.options.allowDisplaySleep, false);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);

    const expired = normalizePersistedState({
      bootId: 'boot-a',
      session: { mode: 'until', startedAt: now - 90_000, endsAt: now - 1, untilLabel: '12:00' },
    }, { now, bootId: 'boot-a' });
    assert.deepEqual(expired.session, IDLE);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('invalid persisted options fall back to safe defaults', () => {
  assert.deepEqual(normalizeOptions({
    allowDisplaySleep: 'yes',
    screenSaverIdleMinutes: 0,
    onBatteryPolicy: 'explode',
    lowBatteryThreshold: 99,
    stopOnScreenLock: true,
  }), {
    allowDisplaySleep: true,
    screenSaverEnabled: false,
    screenSaverIdleMinutes: 1,
    onBatteryPolicy: 'stop',
    stopLidOnBattery: true,
    stopOnExternalDisplayRemoved: false,
    lowBatteryThreshold: 20,
    stopOnScreenLock: true,
  });
  assert.equal(normalizeOptions({ lowBatteryThreshold: 0 }).lowBatteryThreshold, 0);
  assert.equal(normalizeOptions({ screenSaverIdleMinutes: 120 }).screenSaverIdleMinutes, 120);
});
