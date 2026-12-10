import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_DURATION_MINUTES = 24 * 60;
export const MIN_SCREENSAVER_MINUTES = 1;
export const MAX_SCREENSAVER_MINUTES = 120;
export const VALID_BATTERY_POLICIES = new Set(['stop', 'pause', 'keep']);
const VALID_MODES = new Set(['off', 'indefinite', 'duration', 'until']);

export const DEFAULT_OPTIONS = Object.freeze({
  allowDisplaySleep: true,
  screenSaverEnabled: false,
  screenSaverIdleMinutes: 1,
  onBatteryPolicy: 'stop',
  stopLidOnBattery: true,
  stopOnExternalDisplayRemoved: false,
  lowBatteryThreshold: 20,
  stopOnScreenLock: false,
});

export const IDLE_SESSION = Object.freeze({ mode: 'off', startedAt: null, endsAt: null, untilLabel: '' });

export function normalizeOptions(raw, base = DEFAULT_OPTIONS) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const bool = key => (typeof input[key] === 'boolean' ? input[key] : base[key]);
  const parsedMinutes = Number(input.screenSaverIdleMinutes);
  const screenSaverIdleMinutes = Number.isInteger(parsedMinutes)
    && parsedMinutes >= MIN_SCREENSAVER_MINUTES
    && parsedMinutes <= MAX_SCREENSAVER_MINUTES
    ? parsedMinutes
    : base.screenSaverIdleMinutes;
  const onBatteryPolicy = VALID_BATTERY_POLICIES.has(input.onBatteryPolicy)
    ? input.onBatteryPolicy
    : base.onBatteryPolicy;
  const parsedBattery = Number(input.lowBatteryThreshold);
  const lowBatteryThreshold = Number.isInteger(parsedBattery)
    && (parsedBattery === 0 || (parsedBattery >= 10 && parsedBattery <= 50))
    ? parsedBattery
    : base.lowBatteryThreshold;
  return {
    allowDisplaySleep: bool('allowDisplaySleep'),
    screenSaverEnabled: bool('screenSaverEnabled'),
    screenSaverIdleMinutes,
    onBatteryPolicy,
    stopLidOnBattery: bool('stopLidOnBattery'),
    stopOnExternalDisplayRemoved: bool('stopOnExternalDisplayRemoved'),
    lowBatteryThreshold,
    stopOnScreenLock: bool('stopOnScreenLock'),
  };
}

/**
 * Restore the persisted preference and session.
 *
 * The session only survives a reload inside the same process boot: a cold start
 * always returns to `off` so a forgotten wake lock cannot last all night.
 */
export function normalizePersistedState(raw, { now = Date.now(), bootId = '' } = {}) {
  const options = normalizeOptions(raw?.options);
  const session = raw?.session && typeof raw.session === 'object' ? raw.session : null;
  const mode = session && VALID_MODES.has(session.mode) ? session.mode : 'off';
  const sameBoot = Boolean(bootId && raw?.bootId === bootId);
  if (!sameBoot) return { options, session: { ...IDLE_SESSION } };
  if (mode === 'indefinite') {
    return {
      options,
      session: {
        mode: 'indefinite',
        startedAt: Number.isFinite(session.startedAt) ? session.startedAt : now,
        endsAt: null,
        untilLabel: '',
      },
    };
  }
  if ((mode === 'duration' || mode === 'until') && Number.isFinite(session.endsAt) && session.endsAt > now) {
    return {
      options,
      session: {
        mode,
        startedAt: Number.isFinite(session.startedAt) ? session.startedAt : now,
        endsAt: session.endsAt,
        untilLabel: typeof session.untilLabel === 'string' ? session.untilLabel : '',
      },
    };
  }
  return { options, session: { ...IDLE_SESSION } };
}

/** Atomic JSON state file: a temporary file is fsynced and renamed into place. */
export function createJsonFileStore(filePath, { bootId = String(process.pid), clock = Date.now } = {}) {
  function load() {
    try {
      const text = fs.readFileSync(filePath, 'utf8');
      return normalizePersistedState(JSON.parse(text), { now: clock(), bootId });
    } catch {
      return normalizePersistedState(null, { now: clock(), bootId });
    }
  }

  function save(state) {
    const directory = path.dirname(filePath);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const payload = `${JSON.stringify({ version: 1, bootId, ...state }, null, 2)}\n`;
    const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const fd = fs.openSync(temporary, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
    try {
      fs.writeFileSync(fd, payload, 'utf8');
      fs.fsyncSync(fd);
    } catch (error) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
      fs.rmSync(temporary, { force: true });
      throw error;
    }
    fs.closeSync(fd);
    try {
      fs.renameSync(temporary, filePath);
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      throw error;
    }
  }

  return { load, save };
}
