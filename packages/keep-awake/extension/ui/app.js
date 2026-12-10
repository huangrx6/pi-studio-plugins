import { createTransport } from './transport.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

const els = {
  hero: $('#hero'),
  heroValue: $('#hero-value'),
  heroTag: $('#hero-tag'),
  heroSub: $('#hero-sub'),
  primaryToggle: $('#btn-primary-toggle'),
  retry: $('#retry'),
  progressWrap: $('#hero-progress-wrap'),
  progressBar: $('#hero-progress-bar'),
  extend15: $('#extend-15'),
  extend60: $('#extend-60'),
  notice: $('#notice'),
  noticeText: $('#notice-text'),
  dismiss: $('#dismiss'),
  customToggle: $('#custom-toggle'),
  custom: $('#custom'),
  tabDuration: $('#tab-duration'),
  tabUntil: $('#tab-until'),
  formDuration: $('#form-duration'),
  formUntil: $('#form-until'),
  inputHours: $('#input-hours'),
  inputMinutes: $('#input-minutes'),
  inputUntil: $('#input-until'),
  displaySleep: $('#opt-display-sleep'),
  displaySleepSub: $('#display-sleep-sub'),
  screenSaverRow: $('#screensaver-row'),
  screenSaver: $('#opt-screensaver'),
  screenSaverMinGroup: $('#screensaver-min-group'),
  lid: $('#lid'),
  lidSwitch: $('#opt-lid'),
  lidStatus: $('#lid-status'),
  guardToggle: $('#guard-toggle'),
  guardSummary: $('#guard-summary'),
  guardBody: $('#guard-body'),
  batteryRow: $('#battery-row'),
  stopLidBatteryRow: $('#stop-lid-battery-row'),
  stopLidBattery: $('#opt-stop-lid-battery'),
  displayRemovedRow: $('#display-removed-row'),
  displayRemoved: $('#opt-display-removed'),
  lowBatteryRow: $('#low-battery-row'),
  screenLock: $('#opt-screen-lock'),
};

const LID_LABELS = {
  off: '需管理员授权，随会话生效',
  authorizing: '等待 macOS 管理员授权…',
  armed: '已授权，随唤醒会话自动生效',
  active: '合盖运行已生效，电量 ≤ 20% 自动关闭',
  external: '系统已由其他工具保持唤醒',
  stopping: '正在释放本次合盖请求…',
};

const BATTERY_POLICY_SHORT = {
  stop: '拔电结束',
  pause: '拔电暂停',
  keep: '拔电保持',
};

let state = null;
let writable = false;
let failure = '';
let busy = false;
let reportedHeight = 0;
let countdownTimer;

function formatClock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = value => String(value).padStart(2, '0');
  return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

function reportHeight() {
  if (!state && !failure) return;
  const height = Math.ceil(document.body.getBoundingClientRect().height);
  if (height <= 0 || height === reportedHeight) return;
  reportedHeight = height;
  transport.resize(height);
}

function actionable() {
  return writable && !busy && Boolean(state);
}

function buildGuardSummary(snapshot) {
  const opts = snapshot.options || {};
  const parts = [];
  if (snapshot.capabilities.batteryGuardSupported) {
    parts.push(BATTERY_POLICY_SHORT[opts.onBatteryPolicy] || '拔电结束');
    if (opts.lowBatteryThreshold > 0) parts.push(`≤${opts.lowBatteryThreshold}%`);
  }
  if (snapshot.capabilities.displayGuardSupported && opts.stopOnExternalDisplayRemoved) {
    parts.push('断屏结束');
  }
  if (opts.stopOnScreenLock) {
    parts.push('锁屏结束');
  }
  return parts.length ? parts.join(' · ') : '未启用';
}

function updateLiveTimer() {
  if (!state) return;
  const isTimed = (state.mode === 'duration' || state.mode === 'until') && Boolean(state.endsAt);
  if (!isTimed) return;
  const now = Date.now();
  const remaining = Math.max(0, state.endsAt - now);
  els.heroValue.textContent = formatClock(remaining);
  if (state.startedAt && state.endsAt > state.startedAt) {
    const ratio = Math.max(0, Math.min(1, remaining / (state.endsAt - state.startedAt)));
    els.progressBar.style.width = `${(ratio * 100).toFixed(1)}%`;
  } else {
    els.progressBar.style.width = '100%';
  }
}

function renderHero(error) {
  const hasSession = Boolean(state && state.mode !== 'off');
  const isTimed = hasSession && (state.mode === 'duration' || state.mode === 'until') && Boolean(state.endsAt);

  let heroState = 'off';
  if (error) heroState = 'error';
  else if (state?.paused) heroState = 'paused';
  else if (state?.active) heroState = 'active';
  els.hero.dataset.state = heroState;

  if (!state) {
    els.heroValue.textContent = error ? '状态异常' : '正在读取…';
    els.heroTag.hidden = true;
    els.heroSub.textContent = error || '正在连接防休眠引擎';
    els.primaryToggle.hidden = true;
    els.retry.hidden = !error;
    els.progressWrap.hidden = true;
    return;
  }

  els.retry.hidden = !error;
  els.primaryToggle.hidden = false;

  if (!hasSession) {
    els.heroValue.textContent = '未开启';
    els.heroTag.hidden = true;
    els.heroSub.textContent = error || '允许电脑按系统设置休眠';
    els.primaryToggle.textContent = '保持唤醒';
    els.primaryToggle.classList.remove('is-stop');
    els.progressWrap.hidden = true;
    return;
  }

  els.heroTag.hidden = false;
  els.heroTag.textContent = error ? '异常' : state.status;
  els.primaryToggle.textContent = '结束';
  els.primaryToggle.classList.add('is-stop');
  els.progressWrap.hidden = !isTimed;

  if (isTimed) {
    updateLiveTimer();
    els.heroSub.textContent = error
      || (state.paused
        ? '电池供电已暂停 · 插电后自动恢复'
        : state.untilLabel
          ? `直到 ${state.untilLabel} 自动结束`
          : '定时唤醒进行中');
  } else {
    els.heroValue.textContent = '无限期';
    els.heroSub.textContent = error
      || (state.paused
        ? '电池供电已暂停 · 插电后自动恢复'
        : '持续保持唤醒，直到手动结束');
  }
}

function renderPresets() {
  const mode = state?.mode;
  const totalMinutes = state?.startedAt && state?.endsAt
    ? Math.round((state.endsAt - state.startedAt) / 60_000)
    : null;
  for (const button of $$('.preset[data-action], .preset[data-minutes]')) {
    const selected = (button.dataset.action === 'indefinite' && mode === 'indefinite')
      || (Boolean(button.dataset.minutes) && mode === 'duration' && Number(button.dataset.minutes) === totalMinutes);
    button.classList.toggle('is-selected', selected);
  }
  els.customToggle.classList.toggle('is-selected', !els.custom.hidden || mode === 'until');
}

function render() {
  const error = failure || state?.error || '';
  renderHero(error);
  renderPresets();

  els.notice.hidden = !state?.lastAutoReason;
  if (state?.lastAutoReason) els.noticeText.textContent = state.lastAutoReason;

  if (state) {
    const options = state.options || {};
    els.displaySleep.checked = Boolean(options.allowDisplaySleep);
    els.displaySleepSub.textContent = options.allowDisplaySleep
      ? '系统保持唤醒，屏幕可自动熄灭'
      : '同时保持屏幕常亮不熄灭';

    els.screenSaverRow.hidden = !state.capabilities.screenSaverSupported;
    els.screenSaver.checked = Boolean(options.screenSaverEnabled);
    els.screenSaverMinGroup.classList.toggle('is-dim', !options.screenSaverEnabled);
    for (const pill of $$('[data-ss-min]')) {
      pill.classList.toggle('is-active', Number(pill.dataset.ssMin) === options.screenSaverIdleMinutes);
    }

    els.lid.hidden = !state.lid;
    if (state.lid) {
      els.lidSwitch.checked = Boolean(state.lid.enabled);
      els.lidStatus.textContent = state.lid.message || LID_LABELS[state.lid.phase] || '';
    }

    els.batteryRow.hidden = !state.capabilities.batteryGuardSupported;
    els.lowBatteryRow.hidden = !state.capabilities.batteryGuardSupported;
    els.stopLidBatteryRow.hidden = !state.lid;
    els.stopLidBattery.checked = Boolean(options.stopLidOnBattery);
    els.displayRemovedRow.hidden = !state.capabilities.displayGuardSupported;
    els.displayRemoved.checked = Boolean(options.stopOnExternalDisplayRemoved);
    els.screenLock.checked = Boolean(options.stopOnScreenLock);

    for (const btn of $$('[data-battery-policy]')) {
      const active = btn.dataset.batteryPolicy === options.onBatteryPolicy;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    }
    for (const btn of $$('[data-low-battery]')) {
      const active = Number(btn.dataset.lowBattery) === options.lowBatteryThreshold;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    }

    els.guardSummary.textContent = buildGuardSummary(state);
  }

  const disabled = !actionable();
  for (const control of $$('.cta-btn, .chip-btn, .preset, .custom button, .custom input, .mini-pill, .guard-body button, input[type="checkbox"]')) {
    if (control === els.retry) continue;
    control.disabled = disabled;
  }
  if (state?.lid) {
    els.lidSwitch.disabled = disabled || state.lid.phase === 'stopping';
  }
  els.dismiss.disabled = disabled;
  els.retry.disabled = busy;
  reportHeight();
}

const transport = createTransport({
  onTheme({ theme, tokens }) {
    document.documentElement.style.colorScheme = theme === 'dark' ? 'dark' : 'light';
    for (const [name, value] of Object.entries(tokens)) {
      document.documentElement.style.setProperty(name, value);
    }
  },
  onSnapshot({ invocable, error, data }) {
    writable = invocable;
    failure = error;
    if (data) state = data;
    render();
  },
});

async function run(method, params) {
  if (!writable || busy) return;
  busy = true;
  failure = '';
  render();
  try {
    const next = await transport.invoke(method, params);
    if (next) state = next;
  } catch (error) {
    failure = error?.message || '操作失败';
  } finally {
    busy = false;
    render();
  }
}

function setCustomOpen(open) {
  els.custom.hidden = !open;
  els.customToggle.setAttribute('aria-expanded', String(open));
  renderPresets();
  if (open) els.inputHours.focus({ preventScroll: true });
  reportHeight();
}

function selectTab(until) {
  els.tabDuration.classList.toggle('is-active', !until);
  els.tabUntil.classList.toggle('is-active', until);
  els.tabDuration.setAttribute('aria-selected', String(!until));
  els.tabUntil.setAttribute('aria-selected', String(until));
  els.formDuration.hidden = until;
  els.formUntil.hidden = !until;
  (until ? els.inputUntil : els.inputHours).focus({ preventScroll: true });
  reportHeight();
}

els.primaryToggle.addEventListener('click', () => {
  setCustomOpen(false);
  if (state && state.mode !== 'off') void run('stop');
  else void run('startIndefinite');
});
els.extend15.addEventListener('click', () => void run('extend', { minutes: 15 }));
els.extend60.addEventListener('click', () => void run('extend', { minutes: 60 }));
els.dismiss.addEventListener('click', () => void run('dismissNotice'));
els.retry.addEventListener('click', () => (writable ? void run('retry') : transport.retry()));
els.customToggle.addEventListener('click', () => setCustomOpen(els.custom.hidden));
els.tabDuration.addEventListener('click', () => selectTab(false));
els.tabUntil.addEventListener('click', () => selectTab(true));

els.guardToggle.addEventListener('click', () => {
  const nextOpen = els.guardBody.hidden;
  els.guardBody.hidden = !nextOpen;
  els.guardToggle.setAttribute('aria-expanded', String(nextOpen));
  reportHeight();
});

document.addEventListener('click', event => {
  const preset = event.target.closest('.preset[data-action], .preset[data-minutes]');
  if (preset) {
    setCustomOpen(false);
    if (preset.dataset.action === 'indefinite') void run('startIndefinite');
    else if (preset.dataset.minutes) void run('startDuration', { minutes: Number(preset.dataset.minutes) });
    return;
  }
  const ssMin = event.target.closest('[data-ss-min]');
  if (ssMin) {
    void run('updateOptions', {
      screenSaverEnabled: true,
      screenSaverIdleMinutes: Number(ssMin.dataset.ssMin),
    });
    return;
  }
  const batteryBtn = event.target.closest('[data-battery-policy]');
  if (batteryBtn) {
    void run('updateOptions', { onBatteryPolicy: batteryBtn.dataset.batteryPolicy });
    return;
  }
  const lowBtn = event.target.closest('[data-low-battery]');
  if (lowBtn) {
    void run('updateOptions', { lowBatteryThreshold: Number(lowBtn.dataset.lowBattery) });
  }
});

els.formDuration.addEventListener('submit', event => {
  event.preventDefault();
  const hoursRaw = els.inputHours.value.trim();
  const minsRaw = els.inputMinutes.value.trim();
  const hours = hoursRaw === '' ? 0 : Number(hoursRaw);
  const mins = minsRaw === '' ? 0 : Number(minsRaw);
  if (!Number.isInteger(hours) || hours < 0 || !Number.isInteger(mins) || mins < 0) {
    failure = '小时和分钟需为非负整数';
    render();
    return;
  }
  const minutes = hours * 60 + mins;
  if (minutes < 1 || minutes > 1440) {
    failure = '时长需在 1 分钟到 24 小时之间';
    render();
    return;
  }
  setCustomOpen(false);
  void run('startDuration', { minutes });
});

els.formUntil.addEventListener('submit', event => {
  event.preventDefault();
  const [hour, minute] = String(els.inputUntil.value || '').split(':').map(Number);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return;
  setCustomOpen(false);
  void run('startUntil', { hour, minute });
});

const switchBindings = [
  [els.displaySleep, () => ({ allowDisplaySleep: els.displaySleep.checked })],
  [els.screenSaver, () => ({ screenSaverEnabled: els.screenSaver.checked })],
  [els.stopLidBattery, () => ({ stopLidOnBattery: els.stopLidBattery.checked })],
  [els.displayRemoved, () => ({ stopOnExternalDisplayRemoved: els.displayRemoved.checked })],
  [els.screenLock, () => ({ stopOnScreenLock: els.screenLock.checked })],
];
for (const [control, patch] of switchBindings) {
  control.addEventListener('change', () => void run('updateOptions', patch()));
}

els.lidSwitch.addEventListener('change', () => {
  void run('setLidEnabled', { enabled: els.lidSwitch.checked });
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') transport.close();
});

countdownTimer = setInterval(updateLiveTimer, 1_000);
window.addEventListener('beforeunload', () => {
  clearInterval(countdownTimer);
  transport.destroy();
});
new ResizeObserver(reportHeight).observe(document.body);
