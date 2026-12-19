export const MIN_FREQ = 20;
export const MAX_FREQ = 20000;
export const MIN_INTERVAL_SEC = 0.05;
export const MAX_INTERVAL_SEC = 300;
export const MIN_CPM = 60 / MAX_INTERVAL_SEC; // 0.2 cycles/min
export const MAX_CPM = 60 / MIN_INTERVAL_SEC; // 1200 cycles/min
export const MIN_DUTY_PERCENT = 5;
export const MAX_DUTY_PERCENT = 100;
export const MAX_FREQUENCIES = 16;

export function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function clampFreq(freq) {
  return Math.round(clamp(Number(freq), MIN_FREQ, MAX_FREQ) * 10) / 10;
}

export function clampIntervalSec(sec) {
  return Math.round(clamp(Number(sec), MIN_INTERVAL_SEC, MAX_INTERVAL_SEC) * 1000) / 1000;
}

export function clampCpm(cpm) {
  return Math.round(clamp(Number(cpm), MIN_CPM, MAX_CPM) * 100) / 100;
}

export function intervalSecToCpm(sec) {
  const safeSec = clampIntervalSec(sec);
  return clampCpm(60 / safeSec);
}

export function cpmToIntervalSec(cpm) {
  const safeCpm = clampCpm(cpm);
  return clampIntervalSec(60 / safeCpm);
}

export function freqToSlider(freq, steps = 1000) {
  const safeFreq = clamp(Number(freq), MIN_FREQ, MAX_FREQ);
  const ratio = Math.log(safeFreq / MIN_FREQ) / Math.log(MAX_FREQ / MIN_FREQ);
  return Math.round(ratio * steps);
}

export function sliderToFreq(sliderValue, steps = 1000) {
  const u = clamp(Number(sliderValue), 0, steps) / steps;
  const raw = MIN_FREQ * Math.pow(MAX_FREQ / MIN_FREQ, u);
  if (raw < 100) return Math.round(raw * 10) / 10;
  return Math.round(raw);
}

const NOTE_NAMES_FR = [
  'Do', 'Do♯', 'Ré', 'Ré♯', 'Mi', 'Fa',
  'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'
];

export function freqToMusicalNote(freq) {
  const safeFreq = clamp(Number(freq), MIN_FREQ, MAX_FREQ);
  const midi = 69 + 12 * Math.log2(safeFreq / 440);
  const nearestMidi = Math.round(midi);
  const cents = Math.round((midi - nearestMidi) * 100);
  const noteName = NOTE_NAMES_FR[((nearestMidi % 12) + 12) % 12];
  const octave = Math.floor(nearestMidi / 12) - 1;
  const centsLabel = cents === 0 ? '' : cents > 0 ? ` +${cents}c` : ` ${cents}c`;
  return `${noteName}${octave}${centsLabel}`;
}

export function formatFreq(freq) {
  const f = clampFreq(freq);
  return Number.isInteger(f) ? `${f}` : f.toFixed(1);
}

export function formatSeconds(sec) {
  if (sec >= 100) return `${sec.toFixed(0)} s`;
  if (sec >= 10) return `${sec.toFixed(1)} s`;
  return `${sec.toFixed(2)} s`;
}

export function formatCpm(cpm) {
  if (cpm >= 100) return `${Math.round(cpm)}`;
  if (cpm >= 10) return `${Number(cpm.toFixed(1))}`;
  return `${Number(cpm.toFixed(2))}`;
}

/**
 * Computes one deterministic loop cycle schedule from configuration.
 *
 * stepTimingMode:
 *  - 'cycle': entire frequency sequence + optional pause fits within `intervalSec`
 *  - 'step': each frequency occupies its own `intervalSec` slot (total = N * intervalSec)
 */
export function computeCycleSchedule(config) {
  const rawFreqs = Array.isArray(config.frequencies) && config.frequencies.length > 0
    ? config.frequencies
    : [440];
  const frequencies = rawFreqs.slice(0, MAX_FREQUENCIES).map(clampFreq);
  const n = frequencies.length;

  const intervalSec = clampIntervalSec(config.intervalSec ?? 1.0);
  const dutyPercent = clamp(Number(config.dutyPercent ?? 50), MIN_DUTY_PERCENT, MAX_DUTY_PERCENT);
  const stepTimingMode = config.stepTimingMode === 'step' && n > 1 ? 'step' : 'cycle';
  const transitionMode = config.transitionMode === 'glide' && n > 1 ? 'glide' : 'cut';

  const steps = [];
  let totalCycleDuration = 0;
  let totalSoundDuration = 0;
  let totalPauseDuration = 0;

  if (stepTimingMode === 'cycle') {
    totalCycleDuration = intervalSec;
    totalSoundDuration = totalCycleDuration * (dutyPercent / 100);
    totalPauseDuration = Math.max(0, totalCycleDuration - totalSoundDuration);
    const stepDuration = totalSoundDuration / n;

    for (let i = 0; i < n; i++) {
      const startOffset = i * stepDuration;
      const freq = frequencies[i];
      const nextFreq = frequencies[(i + 1) % n];
      steps.push({
        index: i,
        freq,
        nextFreq: transitionMode === 'glide' ? nextFreq : freq,
        startOffset,
        duration: stepDuration,
        slotDuration: totalCycleDuration / n,
        isContiguousWithPrev: i > 0,
        isContiguousWithNext: i < n - 1 || dutyPercent >= 100
      });
    }
  } else {
    // 'step' mode: each frequency gets its own `intervalSec` slot
    totalCycleDuration = intervalSec * n;
    const slotSoundDuration = intervalSec * (dutyPercent / 100);
    const slotPauseDuration = Math.max(0, intervalSec - slotSoundDuration);
    totalSoundDuration = slotSoundDuration * n;
    totalPauseDuration = slotPauseDuration * n;

    for (let i = 0; i < n; i++) {
      const startOffset = i * intervalSec;
      const freq = frequencies[i];
      const nextFreq = frequencies[(i + 1) % n];
      const continuous = dutyPercent >= 100;
      steps.push({
        index: i,
        freq,
        nextFreq: transitionMode === 'glide' ? nextFreq : freq,
        startOffset,
        duration: slotSoundDuration,
        slotDuration: intervalSec,
        isContiguousWithPrev: continuous && i > 0,
        isContiguousWithNext: continuous
      });
    }
  }

  return {
    frequencies,
    stepTimingMode,
    transitionMode,
    dutyPercent,
    intervalSec,
    cpm: intervalSecToCpm(intervalSec),
    totalCycleDuration,
    totalSoundDuration,
    totalPauseDuration,
    effectiveCyclesPerMin: 60 / totalCycleDuration,
    isContinuousLoop: dutyPercent >= 100,
    steps
  };
}
