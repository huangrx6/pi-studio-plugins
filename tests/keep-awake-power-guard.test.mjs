import assert from 'node:assert/strict';
import test from 'node:test';
import { createPowerGuard } from '../packages/keep-awake/extension/core/power-guard.mjs';
import { createManualTimers, createPowerMonitor, createScreen } from './helpers/keep-awake-fakes.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture({ battery = null, displays = [{ id: 1, internal: true }], onBattery = false, displayGuard = true } = {}) {
  const timers = createManualTimers();
  const powerMonitor = createPowerMonitor({ onBattery });
  const screen = createScreen(displays);
  const events = [];
  const guard = createPowerGuard({
    powerMonitor,
    screen,
    readBattery: battery,
    batteryGraceMs: 3_000,
    displayGraceMs: 2_000,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    setRepeat: timers.setRepeat,
    clearRepeat: timers.clearRepeat,
    ...(displayGuard ? {} : { screen: { ...screen, on: undefined } }),
  });
  guard.subscribe(event => events.push(event));
  return { guard, timers, powerMonitor, screen, events, types: () => events.map(event => event.type) };
}

test('unplugging a charger is confirmed only after the debounce', () => {
  const f = fixture();
  f.powerMonitor.emit('on-battery');
  assert.deepEqual(f.types(), ['power-update']);
  f.timers.advance(1_000);
  // The cable was loose: reconnecting cancels the pending disconnect.
  f.powerMonitor.emit('on-ac');
  f.timers.advance(10_000);
  assert.deepEqual(f.types(), ['power-update', 'ac-connected']);
  assert.equal(f.timers.pending, 0);

  f.powerMonitor.emit('on-battery');
  f.timers.advance(3_000);
  assert.deepEqual(f.types(), ['power-update', 'ac-connected', 'power-update', 'battery-disconnected']);
  assert.equal(f.events.at(-1).power.onBattery, true);
});

test('the battery probe polls only while a session runs on battery power', async () => {
  let percent = 40;
  const f = fixture({
    battery: async () => ({ hasBattery: true, onBattery: true, percent }),
    onBattery: true,
  });
  assert.equal(f.guard.capabilities.battery, true);

  f.guard.configure({ sessionActive: false, lowBatteryThreshold: 20 });
  await tick();
  assert.equal(f.timers.pending, 0);

  f.guard.configure({ sessionActive: true, lowBatteryThreshold: 20 });
  await tick();
  assert.deepEqual(f.types(), ['power-update']);

  // A timed session reconciles every 30 s; that must not postpone the sample.
  f.guard.configure({ sessionActive: true, lowBatteryThreshold: 20 });
  f.guard.configure({ sessionActive: true, lowBatteryThreshold: 20 });
  f.timers.advance(30_000);
  f.guard.configure({ sessionActive: true, lowBatteryThreshold: 20 });
  assert.equal(f.timers.pending, 1);

  percent = 15;
  f.timers.advance(30_000);
  await tick();
  assert.equal(f.types().filter(type => type === 'low-battery').length, 1);
  assert.equal(f.events.find(event => event.type === 'low-battery').percent, 15);

  // Plugging in stops the sampling immediately.
  f.powerMonitor.emit('on-ac');
  assert.equal(f.timers.pending, 0);
  assert.equal(f.types().at(-1), 'ac-connected');
});

test('a disabled threshold keeps the probe idle', async () => {
  const f = fixture({ battery: async () => ({ hasBattery: true, onBattery: true, percent: 5 }), onBattery: true });
  f.guard.configure({ sessionActive: true, lowBatteryThreshold: 0 });
  await tick();
  assert.equal(f.timers.pending, 0);
  assert.deepEqual(f.types(), []);
});

test('removing the last external display is confirmed after the debounce', () => {
  const f = fixture({ displays: [{ id: 1, internal: true }, { id: 2, internal: false }] });
  assert.equal(f.guard.capabilities.display, true);

  f.screen.displays = [{ id: 1, internal: true }];
  f.screen.emit('display-removed');
  assert.deepEqual(f.types(), ['power-update']);
  f.timers.advance(2_000);
  assert.deepEqual(f.types(), ['power-update', 'external-display-removed']);
  assert.equal(f.events.at(-1).power.externalDisplayCount, 0);

  // A display that comes back cancels the pending removal.
  f.screen.displays = [{ id: 1, internal: true }, { id: 2, internal: false }];
  f.screen.emit('display-added');
  f.screen.displays = [{ id: 1, internal: true }];
  f.screen.emit('display-removed');
  f.screen.displays = [{ id: 1, internal: true }, { id: 3, internal: false }];
  f.screen.emit('display-added');
  f.timers.advance(2_000);
  assert.equal(f.types().filter(type => type === 'external-display-removed').length, 1);
});

test('the screen lock event is forwarded and close releases every listener and timer', () => {
  const f = fixture({ battery: async () => ({ hasBattery: true, onBattery: true, percent: 30 }), onBattery: true });
  f.guard.configure({ sessionActive: true, lowBatteryThreshold: 20 });
  f.powerMonitor.emit('lock-screen');
  assert.equal(f.types().includes('screen-locked'), true);

  f.guard.close();
  assert.equal(f.timers.pending, 0);
  assert.equal(f.powerMonitor.listenerCount('on-battery'), 0);
  assert.equal(f.powerMonitor.listenerCount('on-ac'), 0);
  assert.equal(f.powerMonitor.listenerCount('lock-screen'), 0);
  assert.equal(f.screen.listenerCount('display-added'), 0);
  assert.equal(f.screen.listenerCount('display-removed'), 0);

  f.powerMonitor.emit('on-battery');
  f.timers.advance(10_000);
  assert.equal(f.types().filter(type => type === 'battery-disconnected').length, 0);
});

test('a desktop without a battery or display API reports that honestly', async () => {
  const guard = createPowerGuard({
    powerMonitor: {},
    screen: {},
    platform: 'win32',
    readBattery: null,
  });
  assert.deepEqual(guard.capabilities, { battery: false, display: false });
  guard.close();

  // A desktop Mac has pmset and powerMonitor, but no InternalBattery.
  const desktopMac = fixture({
    battery: async () => ({ hasBattery: false, onBattery: false, percent: null }),
    onBattery: false,
  });
  await tick();
  assert.equal(desktopMac.guard.capabilities.battery, false);
  desktopMac.guard.close();
});

test('stale in-flight battery samples cannot fire low-battery after AC reconnects', async () => {
  let resolveSample;
  let calls = 0;
  const f = fixture({
    battery: () => {
      calls += 1;
      if (calls === 1) return Promise.resolve({ hasBattery: true, onBattery: true, percent: 50 });
      return new Promise(resolve => { resolveSample = resolve; });
    },
    onBattery: true,
  });
  await tick();
  f.guard.configure({ sessionActive: true, lowBatteryThreshold: 20 });
  assert.equal(typeof resolveSample, 'function');
  f.powerMonitor.emit('on-ac');
  resolveSample({ hasBattery: true, onBattery: true, percent: 12 });
  await tick();
  assert.equal(f.guard.snapshot.onBattery, false);
  assert.equal(f.types().includes('low-battery'), false);
  f.guard.close();
});

test('a clamshell MacBook with one external display detects unplugging that display', async () => {
  const f = fixture({
    battery: async () => ({ hasBattery: true, onBattery: false, percent: 100 }),
    displays: [{ id: 2, internal: false }],
    onBattery: false,
  });
  await tick();
  assert.equal(f.guard.snapshot.externalDisplayCount, 1);
  f.screen.displays = [{ id: 1, internal: true }];
  f.screen.emit('display-removed');
  f.timers.advance(2_000);
  assert.equal(f.types().includes('external-display-removed'), true);
  f.guard.close();
});
