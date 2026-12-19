import {
  MIN_FREQ,
  MAX_FREQ,
  MAX_FREQUENCIES,
  clamp,
  clampFreq,
  clampIntervalSec,
  clampCpm,
  intervalSecToCpm,
  cpmToIntervalSec,
  freqToSlider,
  sliderToFreq,
  freqToMusicalNote,
  formatFreq,
  formatSeconds,
  formatCpm,
  computeCycleSchedule
} from './schedule.js';
import { BUILTIN_PRESETS } from './presets.js';
import { AudioLoopEngine } from './audio-engine.js';

const STORAGE_STATE_KEY = 'sirenloop_state_v1';
const STORAGE_PRESETS_KEY = 'sirenloop_custom_presets_v1';

const WAVE_LABELS_FR = {
  sine: 'Sinus',
  triangle: 'Triangle',
  square: 'Carré',
  sawtooth: 'Scie'
};

const QUICK_RHYTHM_SEC = [0.25, 0.5, 1, 2, 5, 10];
const QUICK_RHYTHM_CPM = [6, 12, 30, 60, 120, 240];

function parseLocaleNumber(raw) {
  if (typeof raw !== 'string') return Number(raw);
  const cleaned = raw.replace(/\s+/g, '').replace(',', '.');
  return Number.parseFloat(cleaned);
}

function sliderToIntervalSec(sliderVal) {
  const u = clamp(Number(sliderVal), 0, 1000) / 1000;
  const minS = 0.05;
  const maxS = 120;
  const val = minS * Math.pow(maxS / minS, u);
  return val < 2 ? Math.round(val * 100) / 100 : Math.round(val * 10) / 10;
}

function intervalSecToSlider(sec) {
  const minS = 0.05;
  const maxS = 120;
  const safe = clamp(sec, minS, maxS);
  return Math.round((Math.log(safe / minS) / Math.log(maxS / minS)) * 1000);
}

function sliderToCpm(sliderVal) {
  const u = clamp(Number(sliderVal), 0, 1000) / 1000;
  const minC = 0.5;
  const maxC = 600;
  const val = minC * Math.pow(maxC / minC, u);
  return val < 10 ? Math.round(val * 10) / 10 : Math.round(val);
}

function cpmToSlider(cpm) {
  const minC = 0.5;
  const maxC = 600;
  const safe = clamp(cpm, minC, maxC);
  return Math.round((Math.log(safe / minC) / Math.log(maxC / minC)) * 1000);
}

function loadInitialState() {
  const defaults = {
    frequencies: [440],
    selectedIndex: 0,
    timingMode: 'seconds',
    intervalSec: 1.0,
    dutyPercent: 50,
    stepTimingMode: 'cycle',
    transitionMode: 'cut',
    waveform: 'sine',
    volume: 65,
    muted: false,
    lastNonZeroVolume: 65,
    maxCycles: 0,
    wakeLockEnabled: true,
    activePresetId: 'la-440-pulse'
  };

  try {
    const raw = localStorage.getItem(STORAGE_STATE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    const frequencies =
      Array.isArray(parsed.frequencies) && parsed.frequencies.length > 0
        ? parsed.frequencies.slice(0, MAX_FREQUENCIES).map(clampFreq)
        : defaults.frequencies;

    return {
      ...defaults,
      ...parsed,
      frequencies,
      selectedIndex: clamp(Number(parsed.selectedIndex) || 0, 0, frequencies.length - 1),
      intervalSec: clampIntervalSec(parsed.intervalSec ?? defaults.intervalSec),
      dutyPercent: clamp(Number(parsed.dutyPercent) ?? defaults.dutyPercent, 5, 100),
      volume: clamp(Number(parsed.volume) ?? defaults.volume, 0, 100),
      maxCycles: Math.max(0, Math.round(Number(parsed.maxCycles) || 0))
    };
  } catch {
    return defaults;
  }
}

function loadCustomPresets() {
  try {
    const raw = localStorage.getItem(STORAGE_PRESETS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const state = loadInitialState();
let customPresets = loadCustomPresets();
let wakeLockSentinel = null;
let rafId = null;
let idlePhase = 0;

// DOM references
const el = {
  statusBadge: document.getElementById('statusBadge'),
  statusText: document.getElementById('statusText'),
  scopeCanvas: document.getElementById('scopeCanvas'),
  hudFreq: document.getElementById('hudFreq'),
  hudNote: document.getElementById('hudNote'),
  hudRate: document.getElementById('hudRate'),
  hudWave: document.getElementById('hudWave'),
  cycleTimeline: document.getElementById('cycleTimeline'),
  cyclePlayhead: document.getElementById('cyclePlayhead'),
  cycleSummaryLine: document.getElementById('cycleSummaryLine'),

  presetsTrack: document.getElementById('presetsTrack'),
  savePresetBtn: document.getElementById('savePresetBtn'),

  freqCountHint: document.getElementById('freqCountHint'),
  addFreqBtn: document.getElementById('addFreqBtn'),
  freqSequence: document.getElementById('freqSequence'),
  editingStepLabel: document.getElementById('editingStepLabel'),
  previewBtn: document.getElementById('previewBtn'),
  moveLeftBtn: document.getElementById('moveLeftBtn'),
  moveRightBtn: document.getElementById('moveRightBtn'),
  dupFreqBtn: document.getElementById('dupFreqBtn'),
  delFreqBtn: document.getElementById('delFreqBtn'),
  freqInput: document.getElementById('freqInput'),
  noteBadge: document.getElementById('noteBadge'),
  freqSlider: document.getElementById('freqSlider'),

  modeSecondsBtn: document.getElementById('modeSecondsBtn'),
  modeCpmBtn: document.getElementById('modeCpmBtn'),
  intervalInput: document.getElementById('intervalInput'),
  intervalUnitTag: document.getElementById('intervalUnitTag'),
  intervalDecBtn: document.getElementById('intervalDecBtn'),
  intervalIncBtn: document.getElementById('intervalIncBtn'),
  reciprocalReadout: document.getElementById('reciprocalReadout'),
  intervalSlider: document.getElementById('intervalSlider'),
  intervalTicks: document.getElementById('intervalTicks'),
  rhythmChips: document.getElementById('rhythmChips'),

  dutySlider: document.getElementById('dutySlider'),
  dutyReadout: document.getElementById('dutyReadout'),
  dutyDetail: document.getElementById('dutyDetail'),
  multiModeBlock: document.getElementById('multiModeBlock'),
  stepModeCycleBtn: document.getElementById('stepModeCycleBtn'),
  stepModePerStepBtn: document.getElementById('stepModePerStepBtn'),
  stepModeHint: document.getElementById('stepModeHint'),

  maxCyclesBadge: document.getElementById('maxCyclesBadge'),
  customMaxCyclesInput: document.getElementById('customMaxCyclesInput'),

  transCutBtn: document.getElementById('transCutBtn'),
  transGlideBtn: document.getElementById('transGlideBtn'),
  transitionHint: document.getElementById('transitionHint'),
  wakeLockToggle: document.getElementById('wakeLockToggle'),

  muteBtn: document.getElementById('muteBtn'),
  volIconOn: document.getElementById('volIconOn'),
  volIconOff: document.getElementById('volIconOff'),
  volumeSlider: document.getElementById('volumeSlider'),
  volumeText: document.getElementById('volumeText'),
  playToggleBtn: document.getElementById('playToggleBtn'),
  playIcon: document.getElementById('playIcon'),
  playLabel: document.getElementById('playLabel'),
  cycleCounterPill: document.getElementById('cycleCounterPill'),

  saveModal: document.getElementById('saveModal'),
  presetNameInput: document.getElementById('presetNameInput'),
  cancelSaveBtn: document.getElementById('cancelSaveBtn'),
  confirmSaveBtn: document.getElementById('confirmSaveBtn')
};

const engine = new AudioLoopEngine({
  onAutoStop: () => {
    syncPlaybackUI(false);
    releaseWakeLock();
  },
  onStateChange: (playing) => {
    syncPlaybackUI(playing);
    if (playing) {
      acquireWakeLock();
    } else {
      releaseWakeLock();
    }
  }
});

function saveState() {
  try {
    localStorage.setItem(STORAGE_STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

function saveCustomPresets() {
  try {
    localStorage.setItem(STORAGE_PRESETS_KEY, JSON.stringify(customPresets));
  } catch {
    // Ignore storage quota errors
  }
}

function getEngineConfig() {
  return {
    frequencies: [...state.frequencies],
    intervalSec: state.intervalSec,
    dutyPercent: state.dutyPercent,
    stepTimingMode: state.stepTimingMode,
    transitionMode: state.transitionMode,
    waveform: state.waveform,
    volume: state.muted ? 0 : state.volume / 100,
    maxCycles: state.maxCycles
  };
}

function syncEngine() {
  engine.updateConfig(getEngineConfig());
}

async function acquireWakeLock() {
  if (!state.wakeLockEnabled || !('wakeLock' in navigator)) return;
  try {
    if (!wakeLockSentinel || wakeLockSentinel.released) {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
    }
  } catch {
    // Wake Lock denied or unavailable on current battery/device state
  }
}

async function releaseWakeLock() {
  if (wakeLockSentinel) {
    try {
      await wakeLockSentinel.release();
    } catch {
      // Ignore
    }
    wakeLockSentinel = null;
  }
}

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && engine.isPlaying) {
    try {
      await engine.unlockContext();
    } catch {
      // Ignore
    }
    acquireWakeLock();
  }
});

function renderPresets() {
  const all = [
    ...BUILTIN_PRESETS.map((p) => ({ ...p, isCustom: false })),
    ...customPresets.map((p) => ({ ...p, isCustom: true }))
  ];

  el.presetsTrack.innerHTML = '';
  for (const preset of all) {
    const card = document.createElement('div');
    card.className = `preset-card${state.activePresetId === preset.id ? ' active' : ''}`;
    card.setAttribute('role', 'listitem');
    card.tabIndex = 0;

    const top = document.createElement('div');
    top.className = 'preset-top';

    const badge = document.createElement('span');
    badge.className = `preset-badge${preset.isCustom ? ' custom' : ''}`;
    badge.textContent = preset.isCustom ? 'Perso' : preset.badge;
    top.appendChild(badge);

    if (preset.isCustom) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'preset-delete';
      del.textContent = '✕';
      del.setAttribute('aria-label', `Supprimer ${preset.name}`);
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        customPresets = customPresets.filter((item) => item.id !== preset.id);
        if (state.activePresetId === preset.id) {
          state.activePresetId = null;
        }
        saveCustomPresets();
        saveState();
        renderPresets();
      });
      top.appendChild(del);
    }

    const name = document.createElement('span');
    name.className = 'preset-name';
    name.textContent = preset.name;

    const sub = document.createElement('span');
    sub.className = 'preset-sub';
    sub.textContent = preset.subtitle;

    card.appendChild(top);
    card.appendChild(name);
    card.appendChild(sub);

    const applyPreset = () => {
      const cfg = preset.config;
      state.frequencies = cfg.frequencies.map(clampFreq);
      state.selectedIndex = 0;
      state.timingMode = cfg.timingMode === 'cpm' ? 'cpm' : 'seconds';
      state.intervalSec = clampIntervalSec(cfg.intervalSec);
      state.dutyPercent = clamp(cfg.dutyPercent, 5, 100);
      state.stepTimingMode = cfg.stepTimingMode === 'step' ? 'step' : 'cycle';
      state.transitionMode = cfg.transitionMode === 'glide' ? 'glide' : 'cut';
      state.waveform = cfg.waveform || 'sine';
      state.activePresetId = preset.id;
      saveState();
      syncEngine();
      renderAll();
    };

    card.addEventListener('click', applyPreset);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        applyPreset();
      }
    });

    el.presetsTrack.appendChild(card);
  }
}

function renderFrequencies() {
  const freqs = state.frequencies;
  state.selectedIndex = clamp(state.selectedIndex, 0, freqs.length - 1);
  const currentFreq = freqs[state.selectedIndex];

  el.freqCountHint.textContent =
    freqs.length === 1
      ? '1 fréquence dans la boucle'
      : `${freqs.length} fréquences en boucle`;
  el.addFreqBtn.disabled = freqs.length >= MAX_FREQUENCIES;

  el.freqSequence.innerHTML = '';
  freqs.forEach((f, idx) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `seq-chip${idx === state.selectedIndex ? ' selected' : ''}`;
    chip.dataset.stepIndex = String(idx);
    chip.setAttribute('role', 'tab');
    chip.setAttribute('aria-selected', String(idx === state.selectedIndex));
    chip.innerHTML = `<span class="seq-idx">#${idx + 1}</span><span>${formatFreq(f)} Hz</span>`;
    chip.addEventListener('click', () => {
      state.selectedIndex = idx;
      saveState();
      renderFrequencies();
    });
    el.freqSequence.appendChild(chip);
  });

  el.editingStepLabel.textContent =
    freqs.length > 1 ? `Étape ${state.selectedIndex + 1} / ${freqs.length}` : 'Fréquence active';

  el.moveLeftBtn.disabled = state.selectedIndex <= 0;
  el.moveRightBtn.disabled = state.selectedIndex >= freqs.length - 1;
  el.dupFreqBtn.disabled = freqs.length >= MAX_FREQUENCIES;
  el.delFreqBtn.disabled = freqs.length <= 1;

  if (document.activeElement !== el.freqInput) {
    el.freqInput.value = formatFreq(currentFreq);
  }
  el.noteBadge.textContent = freqToMusicalNote(currentFreq);
  el.freqSlider.value = String(freqToSlider(currentFreq));

  document.querySelectorAll('[data-quick-freq]').forEach((btn) => {
    const qf = Number(btn.dataset.quickFreq);
    btn.classList.toggle('active', Math.abs(qf - currentFreq) < 0.2);
  });
}

function renderTiming() {
  const isCpm = state.timingMode === 'cpm';
  const cpm = intervalSecToCpm(state.intervalSec);

  el.modeSecondsBtn.classList.toggle('active', !isCpm);
  el.modeSecondsBtn.setAttribute('aria-selected', String(!isCpm));
  el.modeCpmBtn.classList.toggle('active', isCpm);
  el.modeCpmBtn.setAttribute('aria-selected', String(isCpm));

  el.intervalUnitTag.textContent = isCpm ? 'c/min' : 's';

  if (document.activeElement !== el.intervalInput) {
    el.intervalInput.value = isCpm
      ? formatCpm(cpm)
      : state.intervalSec < 10
        ? state.intervalSec.toFixed(2)
        : state.intervalSec.toFixed(1);
  }

  el.reciprocalReadout.textContent = isCpm
    ? `${formatSeconds(state.intervalSec)} / cycle`
    : `${formatCpm(cpm)} cycles/min`;

  el.intervalSlider.value = String(
    isCpm ? cpmToSlider(cpm) : intervalSecToSlider(state.intervalSec)
  );

  el.intervalTicks.innerHTML = isCpm
    ? '<span>0.5</span><span>5</span><span>30</span><span>120</span><span>600 c/m</span>'
    : '<span>0.05s</span><span>0.5s</span><span>2s</span><span>15s</span><span>120s</span>';

  // Quick rhythm chips
  const values = isCpm ? QUICK_RHYTHM_CPM : QUICK_RHYTHM_SEC;
  el.rhythmChips.innerHTML = '';
  for (const val of values) {
    const btn = document.createElement('button');
    btn.type = 'button';
    const currentVal = isCpm ? cpm : state.intervalSec;
    const isMatch = Math.abs(currentVal - val) < (isCpm ? 0.2 : 0.01);
    btn.className = `mini-chip${isMatch ? ' active' : ''}`;
    btn.textContent = isCpm ? `${val} c/min` : `${val} s`;
    btn.addEventListener('click', () => {
      state.activePresetId = null;
      state.intervalSec = isCpm ? cpmToIntervalSec(val) : clampIntervalSec(val);
      saveState();
      syncEngine();
      renderTiming();
      renderMonitorSummary();
      renderPresets();
    });
    el.rhythmChips.appendChild(btn);
  }

  // Duty cycle
  el.dutySlider.value = String(state.dutyPercent);
  el.dutyReadout.textContent =
    state.dutyPercent >= 100 ? '100% (Continu)' : `${state.dutyPercent}%`;

  const sched = computeCycleSchedule(getEngineConfig());
  if (state.dutyPercent >= 100) {
    el.dutyDetail.textContent =
      state.frequencies.length > 1
        ? `Son continu (${formatSeconds(sched.totalCycleDuration)} par cycle)`
        : 'Son continu sans silence entre les cycles';
  } else {
    el.dutyDetail.textContent = `Son : ${formatSeconds(sched.totalSoundDuration)} • Silence : ${formatSeconds(sched.totalPauseDuration)}`;
  }

  // Multi-frequency timing mode
  const isMulti = state.frequencies.length > 1;
  el.multiModeBlock.hidden = !isMulti;
  el.stepModeCycleBtn.classList.toggle('active', state.stepTimingMode === 'cycle');
  el.stepModePerStepBtn.classList.toggle('active', state.stepTimingMode === 'step');
  el.stepModeHint.textContent =
    state.stepTimingMode === 'cycle'
      ? `Toutes les fréquences s'enchaînent en ${formatSeconds(sched.totalCycleDuration)} (${formatCpm(sched.effectiveCyclesPerMin)} c/min).`
      : `Chaque fréquence dure ${formatSeconds(state.intervalSec)} (cycle complet : ${formatSeconds(sched.totalCycleDuration)}).`;

  // Max cycles
  el.maxCyclesBadge.textContent =
    state.maxCycles === 0 ? 'Infini ∞' : `${state.maxCycles} cycles`;
  document.querySelectorAll('[data-max-cycles]').forEach((btn) => {
    const val = Number(btn.dataset.maxCycles);
    btn.classList.toggle('active', val === state.maxCycles);
  });
  if (document.activeElement !== el.customMaxCyclesInput) {
    const presets = [0, 3, 5, 10, 30];
    el.customMaxCyclesInput.value = presets.includes(state.maxCycles) ? '' : String(state.maxCycles);
  }
}

function renderSoundOptions() {
  document.querySelectorAll('[data-wave]').forEach((btn) => {
    const active = btn.dataset.wave === state.waveform;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', String(active));
  });

  const isMulti = state.frequencies.length > 1;
  el.transCutBtn.classList.toggle('active', state.transitionMode === 'cut');
  el.transGlideBtn.classList.toggle('active', state.transitionMode === 'glide');
  el.transGlideBtn.disabled = !isMulti;
  el.transitionHint.textContent = isMulti
    ? state.transitionMode === 'glide'
      ? 'La fréquence glisse en continu d’une étape à la suivante (effet sirène).'
      : 'Passage direct d’une fréquence à l’autre.'
    : 'Ajoutez au moins 2 fréquences pour activer le glissement sirène.';

  el.wakeLockToggle.checked = Boolean(state.wakeLockEnabled);
}

function renderVolume() {
  const effectiveVol = state.muted ? 0 : state.volume;
  el.volumeSlider.value = String(effectiveVol);
  el.volumeText.textContent = `${effectiveVol}%`;
  el.volIconOn.hidden = effectiveVol === 0;
  el.volIconOff.hidden = effectiveVol > 0;
}

function renderMonitorSummary() {
  const sched = computeCycleSchedule(getEngineConfig());
  const selectedFreq = state.frequencies[state.selectedIndex] ?? state.frequencies[0];

  el.hudFreq.textContent = `${formatFreq(selectedFreq)} Hz`;
  el.hudNote.textContent = freqToMusicalNote(selectedFreq);
  el.hudRate.textContent = `${formatCpm(sched.effectiveCyclesPerMin)} c/min • ${formatSeconds(sched.totalCycleDuration)}`;
  el.hudWave.textContent = WAVE_LABELS_FR[state.waveform] || state.waveform;

  // Timeline segments
  el.cycleTimeline.innerHTML = '';
  const total = sched.totalCycleDuration || 1;

  if (sched.stepTimingMode === 'cycle') {
    sched.steps.forEach((step, idx) => {
      const pct = (step.duration / total) * 100;
      const seg = document.createElement('div');
      seg.className = `timeline-seg tone${idx % 2 === 1 ? ' alt' : ''}`;
      seg.dataset.segStep = String(idx);
      seg.style.width = `${pct}%`;
      el.cycleTimeline.appendChild(seg);
    });
    if (sched.totalPauseDuration > 0.0005) {
      const pauseSeg = document.createElement('div');
      pauseSeg.className = 'timeline-seg pause';
      pauseSeg.style.width = `${(sched.totalPauseDuration / total) * 100}%`;
      el.cycleTimeline.appendChild(pauseSeg);
    }
  } else {
    sched.steps.forEach((step, idx) => {
      const tonePct = (step.duration / total) * 100;
      const pauseDur = Math.max(0, step.slotDuration - step.duration);
      const pausePct = (pauseDur / total) * 100;

      const seg = document.createElement('div');
      seg.className = `timeline-seg tone${idx % 2 === 1 ? ' alt' : ''}`;
      seg.dataset.segStep = String(idx);
      seg.style.width = `${tonePct}%`;
      el.cycleTimeline.appendChild(seg);

      if (pausePct > 0.1) {
        const pSeg = document.createElement('div');
        pSeg.className = 'timeline-seg pause';
        pSeg.style.width = `${pausePct}%`;
        el.cycleTimeline.appendChild(pSeg);
      }
    });
  }

  const freqLabel = state.frequencies.map((f) => `${formatFreq(f)} Hz`).join(' → ');
  el.cycleSummaryLine.textContent = `${freqLabel} • ${formatSeconds(sched.totalCycleDuration)}/cycle (${formatCpm(sched.effectiveCyclesPerMin)} c/min)`;
}

function syncPlaybackUI(isPlaying) {
  el.statusBadge.classList.toggle('active', isPlaying);
  el.playToggleBtn.classList.toggle('playing', isPlaying);
  el.playIcon.textContent = isPlaying ? '■' : '▶';
  el.playLabel.textContent = isPlaying ? 'Arrêter la boucle' : 'Jouer en boucle';
  el.cycleCounterPill.hidden = !isPlaying;
  el.cyclePlayhead.classList.toggle('visible', isPlaying);

  if (!isPlaying) {
    el.statusText.textContent = 'En pause';
    el.cyclePlayhead.style.left = '0%';
    document.querySelectorAll('.seq-chip.playing').forEach((node) => {
      node.classList.remove('playing');
    });
    document.querySelectorAll('.timeline-seg.active').forEach((node) => {
      node.classList.remove('active');
    });
    renderMonitorSummary();
  }
}

function renderAll() {
  renderPresets();
  renderFrequencies();
  renderTiming();
  renderSoundOptions();
  renderVolume();
  renderMonitorSummary();
}

function setCurrentFreq(newFreq) {
  state.activePresetId = null;
  state.frequencies[state.selectedIndex] = clampFreq(newFreq);
  saveState();
  syncEngine();
  renderFrequencies();
  renderMonitorSummary();
  renderPresets();
}

// Event bindings — Frequencies
el.addFreqBtn.addEventListener('click', () => {
  if (state.frequencies.length >= MAX_FREQUENCIES) return;
  const last = state.frequencies[state.frequencies.length - 1] ?? 440;
  const nextDefault = last < 600 ? clampFreq(Math.round(last * 1.5)) : clampFreq(Math.round(last * 0.75));
  state.frequencies.push(nextDefault);
  state.selectedIndex = state.frequencies.length - 1;
  state.activePresetId = null;
  saveState();
  syncEngine();
  renderAll();
});

el.dupFreqBtn.addEventListener('click', () => {
  if (state.frequencies.length >= MAX_FREQUENCIES) return;
  const val = state.frequencies[state.selectedIndex];
  state.frequencies.splice(state.selectedIndex + 1, 0, val);
  state.selectedIndex += 1;
  state.activePresetId = null;
  saveState();
  syncEngine();
  renderAll();
});

el.delFreqBtn.addEventListener('click', () => {
  if (state.frequencies.length <= 1) return;
  state.frequencies.splice(state.selectedIndex, 1);
  state.selectedIndex = clamp(state.selectedIndex, 0, state.frequencies.length - 1);
  if (state.frequencies.length === 1 && state.transitionMode === 'glide') {
    state.transitionMode = 'cut';
  }
  state.activePresetId = null;
  saveState();
  syncEngine();
  renderAll();
});

el.moveLeftBtn.addEventListener('click', () => {
  const i = state.selectedIndex;
  if (i <= 0) return;
  [state.frequencies[i - 1], state.frequencies[i]] = [state.frequencies[i], state.frequencies[i - 1]];
  state.selectedIndex = i - 1;
  state.activePresetId = null;
  saveState();
  syncEngine();
  renderFrequencies();
  renderMonitorSummary();
  renderPresets();
});

el.moveRightBtn.addEventListener('click', () => {
  const i = state.selectedIndex;
  if (i >= state.frequencies.length - 1) return;
  [state.frequencies[i], state.frequencies[i + 1]] = [state.frequencies[i + 1], state.frequencies[i]];
  state.selectedIndex = i + 1;
  state.activePresetId = null;
  saveState();
  syncEngine();
  renderFrequencies();
  renderMonitorSummary();
  renderPresets();
});

el.freqInput.addEventListener('input', () => {
  const val = parseLocaleNumber(el.freqInput.value);
  if (!Number.isFinite(val)) return;
  const clamped = clampFreq(val);
  state.frequencies[state.selectedIndex] = clamped;
  state.activePresetId = null;
  el.noteBadge.textContent = freqToMusicalNote(clamped);
  el.freqSlider.value = String(freqToSlider(clamped));
  saveState();
  syncEngine();
  renderMonitorSummary();
  // Update chip label without full rebuild while typing
  const chip = el.freqSequence.querySelector(`[data-step-index="${state.selectedIndex}"] span:last-child`);
  if (chip) chip.textContent = `${formatFreq(clamped)} Hz`;
});

el.freqInput.addEventListener('blur', () => {
  const val = parseLocaleNumber(el.freqInput.value);
  const finalFreq = Number.isFinite(val) ? clampFreq(val) : state.frequencies[state.selectedIndex];
  setCurrentFreq(finalFreq);
});

el.freqInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el.freqInput.blur();
});

el.freqSlider.addEventListener('input', () => {
  const f = sliderToFreq(Number(el.freqSlider.value));
  setCurrentFreq(f);
});

document.querySelectorAll('[data-freq-delta]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const delta = Number(btn.dataset.freqDelta);
    setCurrentFreq(state.frequencies[state.selectedIndex] + delta);
  });
});

document.querySelectorAll('[data-quick-freq]').forEach((btn) => {
  btn.addEventListener('click', () => {
    setCurrentFreq(Number(btn.dataset.quickFreq));
  });
});

// Preview hold (mouse) + reliable tap preview (touch/click on iOS Safari)
let previewActiveByMouse = false;
let ignoreNextPreviewClick = false;
let previewVisualTimer = null;

const stopPreviewVisual = () => {
  if (previewVisualTimer) {
    clearTimeout(previewVisualTimer);
    previewVisualTimer = null;
  }
  el.previewBtn.classList.remove('active');
};

el.previewBtn.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'mouse' || engine.isPlaying) return;
  previewActiveByMouse = true;
  ignoreNextPreviewClick = true;
  stopPreviewVisual();
  el.previewBtn.classList.add('active');
  try {
    engine.startPreview(state.frequencies[state.selectedIndex], state.waveform);
  } catch {
    stopPreviewVisual();
  }
});

const endMousePreview = () => {
  if (!previewActiveByMouse) return;
  previewActiveByMouse = false;
  stopPreviewVisual();
  engine.stopPreview(false);
  window.setTimeout(() => {
    ignoreNextPreviewClick = false;
  }, 120);
};

el.previewBtn.addEventListener('pointerup', endMousePreview);
el.previewBtn.addEventListener('pointercancel', endMousePreview);
el.previewBtn.addEventListener('pointerleave', endMousePreview);

el.previewBtn.addEventListener('click', () => {
  if (engine.isPlaying || previewActiveByMouse || ignoreNextPreviewClick) {
    ignoreNextPreviewClick = false;
    return;
  }
  stopPreviewVisual();
  el.previewBtn.classList.add('active');
  try {
    engine.startPreview(state.frequencies[state.selectedIndex], state.waveform, 750);
    previewVisualTimer = window.setTimeout(stopPreviewVisual, 750);
  } catch {
    stopPreviewVisual();
  }
});

// Event bindings — Timing & Loop
el.modeSecondsBtn.addEventListener('click', () => {
  state.timingMode = 'seconds';
  saveState();
  renderTiming();
});

el.modeCpmBtn.addEventListener('click', () => {
  state.timingMode = 'cpm';
  saveState();
  renderTiming();
});

el.intervalInput.addEventListener('input', () => {
  const val = parseLocaleNumber(el.intervalInput.value);
  if (!Number.isFinite(val) || val <= 0) return;
  state.activePresetId = null;
  state.intervalSec =
    state.timingMode === 'cpm' ? cpmToIntervalSec(val) : clampIntervalSec(val);
  saveState();
  syncEngine();
  renderTiming();
  renderMonitorSummary();
  renderPresets();
});

el.intervalInput.addEventListener('blur', () => {
  const val = parseLocaleNumber(el.intervalInput.value);
  if (Number.isFinite(val) && val > 0) {
    state.intervalSec =
      state.timingMode === 'cpm' ? cpmToIntervalSec(val) : clampIntervalSec(val);
  }
  saveState();
  syncEngine();
  renderTiming();
  renderMonitorSummary();
});

el.intervalInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el.intervalInput.blur();
});

el.intervalSlider.addEventListener('input', () => {
  const raw = Number(el.intervalSlider.value);
  state.activePresetId = null;
  state.intervalSec =
    state.timingMode === 'cpm'
      ? cpmToIntervalSec(sliderToCpm(raw))
      : clampIntervalSec(sliderToIntervalSec(raw));
  saveState();
  syncEngine();
  renderTiming();
  renderMonitorSummary();
  renderPresets();
});

function nudgeInterval(direction) {
  state.activePresetId = null;
  if (state.timingMode === 'cpm') {
    const cpm = intervalSecToCpm(state.intervalSec);
    const step = cpm >= 60 ? 5 : cpm >= 10 ? 1 : 0.5;
    state.intervalSec = cpmToIntervalSec(clampCpm(cpm + direction * step));
  } else {
    const s = state.intervalSec;
    const step = s >= 10 ? 1 : s >= 1 ? 0.25 : 0.05;
    state.intervalSec = clampIntervalSec(s + direction * step);
  }
  saveState();
  syncEngine();
  renderTiming();
  renderMonitorSummary();
  renderPresets();
}

el.intervalDecBtn.addEventListener('click', () => nudgeInterval(-1));
el.intervalIncBtn.addEventListener('click', () => nudgeInterval(1));

el.dutySlider.addEventListener('input', () => {
  state.activePresetId = null;
  state.dutyPercent = clamp(Number(el.dutySlider.value), 5, 100);
  saveState();
  syncEngine();
  renderTiming();
  renderMonitorSummary();
  renderPresets();
});

el.stepModeCycleBtn.addEventListener('click', () => {
  state.activePresetId = null;
  state.stepTimingMode = 'cycle';
  saveState();
  syncEngine();
  renderTiming();
  renderMonitorSummary();
  renderPresets();
});

el.stepModePerStepBtn.addEventListener('click', () => {
  state.activePresetId = null;
  state.stepTimingMode = 'step';
  saveState();
  syncEngine();
  renderTiming();
  renderMonitorSummary();
  renderPresets();
});

document.querySelectorAll('[data-max-cycles]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.maxCycles = Number(btn.dataset.maxCycles);
    saveState();
    syncEngine();
    renderTiming();
  });
});

el.customMaxCyclesInput.addEventListener('input', () => {
  const num = Number.parseInt(el.customMaxCyclesInput.value, 10);
  if (Number.isFinite(num) && num >= 1) {
    state.maxCycles = Math.min(9999, num);
    saveState();
    syncEngine();
    renderTiming();
  }
});

el.customMaxCyclesInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el.customMaxCyclesInput.blur();
});

// Event bindings — Sound & Options
document.querySelectorAll('[data-wave]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.activePresetId = null;
    state.waveform = btn.dataset.wave;
    saveState();
    syncEngine();
    renderSoundOptions();
    renderMonitorSummary();
    renderPresets();
  });
});

el.transCutBtn.addEventListener('click', () => {
  state.activePresetId = null;
  state.transitionMode = 'cut';
  saveState();
  syncEngine();
  renderSoundOptions();
  renderPresets();
});

el.transGlideBtn.addEventListener('click', () => {
  if (state.frequencies.length < 2) return;
  state.activePresetId = null;
  state.transitionMode = 'glide';
  saveState();
  syncEngine();
  renderSoundOptions();
  renderPresets();
});

el.wakeLockToggle.addEventListener('change', () => {
  state.wakeLockEnabled = el.wakeLockToggle.checked;
  saveState();
  if (engine.isPlaying) {
    if (state.wakeLockEnabled) acquireWakeLock();
    else releaseWakeLock();
  }
});

// Event bindings — Volume & Play
el.volumeSlider.addEventListener('input', () => {
  const vol = clamp(Number(el.volumeSlider.value), 0, 100);
  state.volume = vol;
  state.muted = vol === 0;
  if (vol > 0) state.lastNonZeroVolume = vol;
  saveState();
  syncEngine();
  renderVolume();
});

el.muteBtn.addEventListener('click', () => {
  if (state.muted || state.volume === 0) {
    state.muted = false;
    state.volume = state.lastNonZeroVolume > 0 ? state.lastNonZeroVolume : 50;
  } else {
    state.lastNonZeroVolume = state.volume;
    state.muted = true;
  }
  saveState();
  syncEngine();
  renderVolume();
});

el.playToggleBtn.addEventListener('click', () => {
  if (engine.isPlaying) {
    engine.stop();
  } else {
    try {
      engine.start(getEngineConfig());
    } catch (err) {
      el.statusText.textContent = err?.message || 'Erreur audio';
    }
  }
});

// Save Custom Preset Modal
el.savePresetBtn.addEventListener('click', () => {
  el.presetNameInput.value = '';
  el.saveModal.hidden = false;
  el.presetNameInput.focus();
});

el.cancelSaveBtn.addEventListener('click', () => {
  el.saveModal.hidden = true;
});

el.saveModal.addEventListener('click', (e) => {
  if (e.target === el.saveModal) el.saveModal.hidden = true;
});

el.presetNameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el.confirmSaveBtn.click();
});

el.confirmSaveBtn.addEventListener('click', () => {
  const rawName = el.presetNameInput.value.trim();
  const fallbackName =
    state.frequencies.length > 1
      ? `Séquence ${formatFreq(state.frequencies[0])}/${formatFreq(state.frequencies[1])} Hz`
      : `Ton ${formatFreq(state.frequencies[0])} Hz`;
  const name = rawName || fallbackName;
  const cpm = intervalSecToCpm(state.intervalSec);
  const subtitle =
    state.timingMode === 'cpm'
      ? `${formatFreq(state.frequencies[0])} Hz • ${formatCpm(cpm)} c/min`
      : `${formatFreq(state.frequencies[0])} Hz • ${formatSeconds(state.intervalSec)}`;

  const newPreset = {
    id: `custom-${Date.now()}`,
    name,
    subtitle,
    config: {
      frequencies: [...state.frequencies],
      timingMode: state.timingMode,
      intervalSec: state.intervalSec,
      dutyPercent: state.dutyPercent,
      stepTimingMode: state.stepTimingMode,
      transitionMode: state.transitionMode,
      waveform: state.waveform
    }
  };

  customPresets = [newPreset, ...customPresets].slice(0, 12);
  state.activePresetId = newPreset.id;
  saveCustomPresets();
  saveState();
  el.saveModal.hidden = true;
  renderPresets();
});

// Oscilloscope + Sync Animation Loop
function sampleIdleWave(phase, type) {
  const p = phase - Math.floor(phase);
  switch (type) {
    case 'square':
      return p < 0.5 ? 0.72 : -0.72;
    case 'triangle':
      return 1 - 4 * Math.abs(Math.round(p - 0.25) - (p - 0.25));
    case 'sawtooth':
      return 2 * p - 1;
    case 'sine':
    default:
      return Math.sin(p * Math.PI * 2);
  }
}

function drawFrame() {
  const canvas = el.scopeCanvas;
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.max(200, Math.round(rect.width * dpr));
  const targetH = Math.max(80, Math.round(rect.height * dpr));

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx2d = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const midY = h * 0.54;

  ctx2d.clearRect(0, 0, w, h);

  // Grid reticle
  ctx2d.strokeStyle = 'rgba(255, 255, 255, 0.05)';
  ctx2d.lineWidth = 1;
  ctx2d.beginPath();
  ctx2d.moveTo(0, midY);
  ctx2d.lineTo(w, midY);
  for (let i = 1; i < 6; i++) {
    const x = (w / 6) * i;
    ctx2d.moveTo(x, 0);
    ctx2d.lineTo(x, h);
  }
  ctx2d.stroke();

  const vis = engine.getVisualState();

  if (vis.active && vis.waveformBytes) {
    const data = vis.waveformBytes;
    const isGlide = state.transitionMode === 'glide' && state.frequencies.length > 1;
    const strokeColor = vis.isSounding
      ? isGlide
        ? '#f97316'
        : '#22d3ee'
      : 'rgba(147, 161, 188, 0.35)';

    ctx2d.save();
    ctx2d.strokeStyle = strokeColor;
    ctx2d.lineWidth = 2.4 * dpr;
    ctx2d.shadowColor = vis.isSounding ? strokeColor : 'transparent';
    ctx2d.shadowBlur = vis.isSounding ? 12 * dpr : 0;
    ctx2d.beginPath();

    const sliceW = w / (data.length - 1);
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      const y = midY + v * (h * 0.36);
      const x = i * sliceW;
      if (i === 0) ctx2d.moveTo(x, y);
      else ctx2d.lineTo(x, y);
    }
    ctx2d.stroke();
    ctx2d.restore();

    if (!vis.isPreview) {
      if (engine.getContextState() !== 'running') {
        el.statusText.textContent = 'Activation audio…';
      } else {
        el.statusText.textContent = vis.isSounding
          ? `En boucle • Cycle ${vis.activeCycleNumber}`
          : `Silence • Cycle ${vis.activeCycleNumber}`;
      }
      el.cycleCounterPill.textContent =
        state.maxCycles > 0
          ? `Cycle ${vis.activeCycleNumber}/${state.maxCycles}`
          : `Cycle ${vis.activeCycleNumber}`;

      el.hudFreq.textContent = vis.isSounding
        ? `${formatFreq(vis.currentFreq)} Hz`
        : 'Silence';
      el.hudNote.textContent = vis.isSounding ? freqToMusicalNote(vis.currentFreq) : 'Pause';

      el.cyclePlayhead.style.left = `${(vis.cycleProgress * 100).toFixed(2)}%`;

      document.querySelectorAll('.seq-chip').forEach((chip) => {
        const idx = Number(chip.dataset.stepIndex);
        chip.classList.toggle('playing', vis.isSounding && idx === vis.activeStepIndex);
      });
      document.querySelectorAll('.timeline-seg[data-seg-step]').forEach((seg) => {
        const idx = Number(seg.dataset.segStep);
        seg.classList.toggle('active', vis.isSounding && idx === vis.activeStepIndex);
      });
    }
  } else {
    // Calm idle waveform preview
    idlePhase += 0.02;
    ctx2d.save();
    ctx2d.strokeStyle = 'rgba(34, 211, 238, 0.38)';
    ctx2d.lineWidth = 2 * dpr;
    ctx2d.beginPath();
    const samples = 120;
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const amp = Math.sin(t * Math.PI);
      const y = midY + sampleIdleWave(t * 3 + idlePhase, state.waveform) * (h * 0.2) * amp;
      const x = t * w;
      if (i === 0) ctx2d.moveTo(x, y);
      else ctx2d.lineTo(x, y);
    }
    ctx2d.stroke();
    ctx2d.restore();
  }

  rafId = window.requestAnimationFrame(drawFrame);
}

// Register PWA service worker
if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Ignore registration error in restricted preview environments
    });
  });
}

// Initial paint
renderAll();
syncEngine();
if (rafId === null) {
  rafId = window.requestAnimationFrame(drawFrame);
}
