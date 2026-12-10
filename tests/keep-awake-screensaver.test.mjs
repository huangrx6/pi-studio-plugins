import assert from 'node:assert/strict';
import test from 'node:test';
import { createScreenSaverController } from '../packages/keep-awake/extension/core/screen-saver.mjs';
import { createManualTimers, createPowerMonitor } from './helpers/keep-awake-fakes.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture({ platform = 'darwin', idleSec = 0, launch } = {}) {
  const timers = createManualTimers();
  const powerMonitor = createPowerMonitor({ idleSec });
  let launches = 0;
  const controller = createScreenSaverController({
    powerMonitor,
    platform,
    launch: async () => {
      launches += 1;
      if (launch) await launch(launches);
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  return {
    controller,
    timers,
    powerMonitor,
    launches: () => launches,
    idle(seconds) { powerMonitor.getSystemIdleTime = () => seconds; },
  };
}

test('the idle threshold launches the screen saver exactly once per idle period', async () => {
  const f = fixture();
  assert.equal(f.controller.supported, true);
  f.controller.configure({ active: true, enabled: true, idleMinutes: 1 });
  assert.equal(f.timers.pending, 1);

  f.timers.advance(1_000);
  await tick();
  assert.equal(f.launches(), 0);
  // Below the threshold the controller steps forward instead of polling blindly.
  assert.equal(f.timers.pending, 1);

  f.idle(60);
  f.timers.advance(5_000);
  await tick();
  assert.equal(f.launches(), 1);

  f.timers.advance(5_000);
  await tick();
  assert.equal(f.launches(), 1);

  // Activity resets the latch, so a second idle period may trigger again.
  f.idle(0);
  f.timers.advance(5_000);
  await tick();
  assert.equal(f.launches(), 1);
  f.idle(60);
  f.timers.advance(5_000);
  await tick();
  assert.equal(f.launches(), 2);
});

test('a failed launch can retry on the next beat', async () => {
  let attempts = 0;
  const f = fixture({
    launch: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('open failed');
    },
  });
  f.idle(120);
  f.controller.configure({ active: true, enabled: true, idleMinutes: 2 });
  f.timers.advance(5_000);
  await tick();
  assert.equal(f.launches(), 1);
  f.timers.advance(5_000);
  await tick();
  assert.equal(f.launches(), 2);
});

test('lock or suspend pauses the scheduler and unlocking resumes it', async () => {
  const f = fixture();
  f.controller.configure({ active: true, enabled: true, idleMinutes: 1 });
  f.powerMonitor.emit('lock-screen');
  assert.equal(f.timers.pending, 0);

  f.idle(600);
  f.timers.advance(10_000);
  await tick();
  assert.equal(f.launches(), 0);

  f.powerMonitor.emit('unlock-screen');
  assert.equal(f.timers.pending, 1);
  f.timers.advance(1_000);
  await tick();
  assert.equal(f.launches(), 1);
});

test('only an active, enabled session on macOS keeps a timer', () => {
  const f = fixture();
  f.controller.configure({ active: false, enabled: true, idleMinutes: 1 });
  assert.equal(f.timers.pending, 0);
  f.controller.configure({ active: true, enabled: false, idleMinutes: 1 });
  assert.equal(f.timers.pending, 0);
  f.controller.configure({ active: true, enabled: true, idleMinutes: 3 });
  assert.equal(f.timers.pending, 1);

  const windows = fixture({ platform: 'win32' });
  assert.equal(windows.controller.supported, false);
  windows.controller.configure({ active: true, enabled: true, idleMinutes: 1 });
  assert.equal(windows.timers.pending, 0);

  f.controller.close();
  assert.equal(f.timers.pending, 0);
  assert.equal(f.powerMonitor.listenerCount('lock-screen'), 0);
  assert.equal(f.powerMonitor.listenerCount('resume'), 0);
});
