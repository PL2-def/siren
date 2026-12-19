import { computeCycleSchedule, clampFreq } from './schedule.js';

const LOOKAHEAD_MS = 25;
const SCHEDULE_AHEAD_SEC = 0.16;
const MAX_MASTER_GAIN = 0.95;

function createSilentWavDataUri() {
  const sampleRate = 22050;
  const numSamples = 11025; // 0.5s silent 16-bit mono PCM
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // ByteRate
  view.setUint16(32, 2, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `data:audio/wav;base64,${btoa(binary)}`;
}

export class AudioLoopEngine {
  constructor({ onCycleComplete, onAutoStop, onStateChange } = {}) {
    this.ctx = null;
    this.osc = null;
    this.envGain = null;
    this.masterGain = null;
    this.analyser = null;
    this.waveformBuffer = null;

    this.silentAudio = null;
    this._silentWavUri = null;
    this._unlockedBuffer = false;

    this.previewOsc = null;
    this.previewGain = null;
    this.previewTimer = null;

    this.isPlaying = false;
    this.timerId = null;

    this.onCycleComplete = onCycleComplete || (() => {});
    this.onAutoStop = onAutoStop || (() => {});
    this.onStateChange = onStateChange || (() => {});

    this.config = {
      frequencies: [440],
      intervalSec: 1.0,
      dutyPercent: 50,
      stepTimingMode: 'cycle',
      transitionMode: 'cut',
      waveform: 'sine',
      volume: 0.65,
      maxCycles: 0 // 0 = infinite loop
    };

    this.schedule = computeCycleSchedule(this.config);

    // Lookahead scheduler state
    this.nextCycleIndex = 0;
    this.nextStepIdx = 0;
    this.nextStepTime = 0;
    this.currentCycleStartTime = 0;
    this._envOpen = false;
    this._lastScheduledEndFreq = 440;
    this._lastSoundEndTime = 0;
    this._autoStopTime = null;
    this._needsTimeAnchor = false;

    // Visual synchronization queue
    this.visualEvents = [];
    this.completedCycles = 0;
  }

  _enablePlaybackSession() {
    try {
      if (typeof navigator !== 'undefined' && 'audioSession' in navigator) {
        navigator.audioSession.type = 'playback';
      }
    } catch {
      // Ignore if unsupported
    }
  }

  _ensureSilentAudio() {
    if (typeof Audio === 'undefined') return null;
    if (!this.silentAudio) {
      if (!this._silentWavUri) {
        this._silentWavUri = createSilentWavDataUri();
      }
      const el = new Audio();
      el.src = this._silentWavUri;
      // Keep looping silent audio only when AudioSession API is unavailable (older iOS / WKWebView)
      el.loop = !(typeof navigator !== 'undefined' && 'audioSession' in navigator);
      el.preload = 'auto';
      el.playsInline = true;
      el.setAttribute('playsinline', '');
      el.setAttribute('webkit-playsinline', '');
      el.volume = 1.0;
      this.silentAudio = el;
    }
    return this.silentAudio;
  }

  _playSilentAudioSync() {
    const audio = this._ensureSilentAudio();
    if (!audio) return;
    try {
      if (audio.ended) audio.currentTime = 0;
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {});
      }
    } catch {
      // Ignore autoplay errors
    }
  }

  _pauseSilentAudio() {
    if (!this.silentAudio) return;
    try {
      this.silentAudio.pause();
    } catch {
      // Ignore
    }
  }

  _ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        throw new Error('Web Audio API non supportée par ce navigateur.');
      }
      this.ctx = new AudioCtx();
      this.ctx.addEventListener?.('statechange', () => {
        if (!this.isPlaying || !this.ctx) return;
        if (this.ctx.state === 'running') {
          this._runScheduler();
        } else {
          try {
            this.ctx.resume().catch(() => {});
          } catch {
            // Ignore
          }
        }
      });
    }
    if (!this.masterGain) {
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this._effectiveMasterGain(this.config.volume);

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.78;
      this.waveformBuffer = new Uint8Array(this.analyser.fftSize);

      // Direct output + parallel analyser tap (safer on iOS WebKit)
      this.masterGain.connect(this.ctx.destination);
      this.masterGain.connect(this.analyser);
    }
    return this.ctx;
  }

  _effectiveMasterGain(vol) {
    const clamped = Math.max(0, Math.min(1, Number(vol) || 0));
    if (clamped === 0) return 0;
    return Math.pow(clamped, 1.4) * MAX_MASTER_GAIN;
  }

  /**
   * Synchronous user-gesture unlock for iOS Safari & Chrome.
   * Must be called directly inside click/touchend without preceding await.
   */
  unlockSync() {
    this._enablePlaybackSession();
    const ctx = this._ensureContext();

    if (ctx.state !== 'running') {
      try {
        const res = ctx.resume();
        if (res && typeof res.then === 'function') {
          res
            .then(() => {
              if (this.isPlaying) this._runScheduler();
            })
            .catch(() => {});
        }
      } catch {
        // Ignore
      }
    }

    // Play a 1-sample silent buffer synchronously to wake iOS hardware audio
    if (!this._unlockedBuffer || ctx.state !== 'running') {
      try {
        const silentBuf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = silentBuf;
        src.connect(ctx.destination);
        src.start(0);
        this._unlockedBuffer = true;
      } catch {
        // Ignore
      }
    }

    // Force iOS Media Playback audio session (works even when Silent/Mute switch is ON)
    this._playSilentAudioSync();

    return ctx;
  }

  async unlockContext() {
    const ctx = this.unlockSync();
    if (ctx.state !== 'running') {
      try {
        await ctx.resume();
      } catch {
        // Ignore
      }
    }
    return ctx;
  }

  start(newConfig = null) {
    if (newConfig) {
      this.config = { ...this.config, ...newConfig };
      this.schedule = computeCycleSchedule(this.config);
    }

    // Unlock synchronously inside user tap BEFORE any await!
    const ctx = this.unlockSync();
    this.stopPreview(true);
    this._teardownOscillator();

    const now = ctx.currentTime;
    const startAt = now + 0.03;

    this.envGain = ctx.createGain();
    this.envGain.gain.setValueAtTime(0, now);
    this.envGain.connect(this.masterGain);

    this.osc = ctx.createOscillator();
    this.osc.type = this.config.waveform || 'sine';
    this.osc.frequency.setValueAtTime(this.schedule.frequencies[0], now);
    this.osc.connect(this.envGain);
    this.osc.start(now);

    this.isPlaying = true;
    this.nextCycleIndex = 0;
    this.nextStepIdx = 0;
    this.nextStepTime = startAt;
    this.currentCycleStartTime = startAt;
    this._envOpen = false;
    this._lastScheduledEndFreq = this.schedule.frequencies[0];
    this._lastSoundEndTime = startAt;
    this._autoStopTime = null;
    this._needsTimeAnchor = ctx.state !== 'running';
    this.visualEvents = [];
    this.completedCycles = 0;

    if (!this._needsTimeAnchor) {
      this._runScheduler();
    }
    this.timerId = window.setInterval(() => this._runScheduler(), LOOKAHEAD_MS);
    this.onStateChange(true);
  }

  stop() {
    if (!this.isPlaying) return;
    this.isPlaying = false;

    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }

    this._teardownOscillator();
    this._pauseSilentAudio();
    this.visualEvents = [];
    this._autoStopTime = null;
    this._needsTimeAnchor = false;
    this.onStateChange(false);
  }

  _teardownOscillator() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;

    if (this.envGain) {
      try {
        this.envGain.gain.cancelScheduledValues(now);
        this.envGain.gain.setValueAtTime(this.envGain.gain.value, now);
        this.envGain.gain.linearRampToValueAtTime(0, now + 0.015);
      } catch {
        // Ignore cleanup errors during rapid stop
      }
    }

    if (this.osc) {
      const oldOsc = this.osc;
      const oldEnv = this.envGain;
      this.osc = null;
      this.envGain = null;
      try {
        oldOsc.stop(now + 0.025);
        window.setTimeout(() => {
          try {
            oldOsc.disconnect();
            if (oldEnv) oldEnv.disconnect();
          } catch {
            // Already disconnected
          }
        }, 60);
      } catch {
        try {
          oldOsc.disconnect();
        } catch {
          // Ignore
        }
      }
    }
  }

  updateConfig(partialConfig) {
    const prev = this.config;
    this.config = { ...this.config, ...partialConfig };
    const nextSchedule = computeCycleSchedule(this.config);

    if (this.masterGain && this.ctx && partialConfig.volume !== undefined) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(
        this._effectiveMasterGain(this.config.volume),
        now,
        0.015
      );
    }

    if (this.osc && this.ctx && partialConfig.waveform !== undefined) {
      this.osc.type = this.config.waveform;
    }

    const freqListChanged =
      JSON.stringify(prev.frequencies) !== JSON.stringify(this.config.frequencies);
    const timingChanged =
      prev.intervalSec !== this.config.intervalSec ||
      prev.dutyPercent !== this.config.dutyPercent ||
      prev.stepTimingMode !== this.config.stepTimingMode ||
      prev.transitionMode !== this.config.transitionMode ||
      prev.maxCycles !== this.config.maxCycles;

    this.schedule = nextSchedule;

    if (!this.isPlaying || !this.ctx || !this.osc || !this.envGain) {
      return;
    }

    const singleFreqContinuousEdit =
      !timingChanged &&
      freqListChanged &&
      prev.frequencies.length === 1 &&
      this.config.frequencies.length === 1 &&
      this.schedule.isContinuousLoop;

    if (singleFreqContinuousEdit) {
      const now = this.ctx.currentTime;
      const newFreq = this.schedule.frequencies[0];
      this.osc.frequency.cancelScheduledValues(now);
      this.osc.frequency.setTargetAtTime(newFreq, now, 0.015);
      this._lastScheduledEndFreq = newFreq;
      for (const ev of this.visualEvents) {
        if (ev.endTime > now) ev.freq = newFreq;
      }
      return;
    }

    if (freqListChanged || timingChanged) {
      this._resyncFromNow();
    }
  }

  _resyncFromNow() {
    if (!this.isPlaying || !this.ctx || !this.osc || !this.envGain) return;
    const now = this.ctx.currentTime;
    const restartAt = now + 0.03;

    this.envGain.gain.cancelScheduledValues(now);
    this.envGain.gain.setValueAtTime(this.envGain.gain.value, now);
    this.envGain.gain.linearRampToValueAtTime(0, now + 0.018);

    this.osc.frequency.cancelScheduledValues(now);
    this.osc.frequency.setValueAtTime(this.schedule.frequencies[0], restartAt);

    this.visualEvents = this.visualEvents.filter((ev) => ev.endTime <= now);
    this._envOpen = false;
    this._lastScheduledEndFreq = this.schedule.frequencies[0];
    this._lastSoundEndTime = restartAt;
    this.nextStepIdx = 0;
    this.nextStepTime = restartAt;
    this.currentCycleStartTime = restartAt;
    this._autoStopTime = null;

    this._runScheduler();
  }

  _runScheduler() {
    if (!this.isPlaying || !this.ctx || !this.osc || !this.envGain) return;

    if (this.ctx.state !== 'running') {
      try {
        this.ctx.resume().catch(() => {});
      } catch {
        // Ignore
      }
      return;
    }

    const now = this.ctx.currentTime;

    if (this._needsTimeAnchor) {
      this._needsTimeAnchor = false;
      const startAt = now + 0.025;
      this.nextStepTime = startAt;
      this.currentCycleStartTime = startAt;
      this._lastSoundEndTime = startAt;
    } else if (this.nextStepTime < now - 0.15) {
      // Recover cleanly if OS backgrounding/audio startup stalled JS timer
      const catchUp = now + 0.025;
      this.envGain.gain.cancelScheduledValues(now);
      this.envGain.gain.setValueAtTime(0, now);
      this._envOpen = false;
      this.nextStepIdx = 0;
      this.nextStepTime = catchUp;
      this.currentCycleStartTime = catchUp;
    }

    if (this._autoStopTime !== null && now >= this._autoStopTime) {
      this.stop();
      this.onAutoStop();
      return;
    }

    while (
      this.visualEvents.length > 0 &&
      this.visualEvents[0].cycleStartTime + this.visualEvents[0].cycleDuration < now - 0.2
    ) {
      this.visualEvents.shift();
    }

    const horizon = now + SCHEDULE_AHEAD_SEC;
    const maxCycles = Number(this.config.maxCycles) || 0;

    while (this.nextStepTime < horizon) {
      if (maxCycles > 0 && this.nextCycleIndex >= maxCycles) {
        if (this._autoStopTime === null) {
          this._autoStopTime = this._lastSoundEndTime + 0.06;
        }
        break;
      }

      const steps = this.schedule.steps;
      if (this.nextStepIdx >= steps.length) {
        this.nextStepIdx = 0;
        this.nextCycleIndex += 1;
        this.currentCycleStartTime = this.nextStepTime;
        this.onCycleComplete(this.nextCycleIndex);
        continue;
      }

      const step = steps[this.nextStepIdx];
      const stepStartTime = this.currentCycleStartTime + step.startOffset;

      this._scheduleStep(step, this.nextCycleIndex, stepStartTime, this.currentCycleStartTime);

      if (this.nextStepIdx + 1 < steps.length) {
        this.nextStepIdx += 1;
        this.nextStepTime = this.currentCycleStartTime + steps[this.nextStepIdx].startOffset;
      } else {
        this.nextStepIdx = 0;
        this.nextCycleIndex += 1;
        this.currentCycleStartTime += this.schedule.totalCycleDuration;
        this.nextStepTime = this.currentCycleStartTime;
        this.onCycleComplete(this.nextCycleIndex);
      }
    }
  }

  _scheduleStep(step, cycleIdx, stepStartTime, cycleStartTime) {
    const soundDur = step.duration;
    const maxCycles = Number(this.config.maxCycles) || 0;
    const isVeryLastStep =
      maxCycles > 0 &&
      cycleIdx === maxCycles - 1 &&
      step.index === this.schedule.steps.length - 1;

    if (soundDur <= 0.001) {
      this._envOpen = false;
      return;
    }

    const startsNewBurst = !this._envOpen;
    const mustCloseAfterStep = !step.isContiguousWithNext || isVeryLastStep;

    const fadeIn = Math.min(0.01, soundDur * 0.25);
    const fadeOut = Math.min(0.012, soundDur * 0.25);

    if (startsNewBurst) {
      this.envGain.gain.setValueAtTime(0, stepStartTime);
      this.envGain.gain.linearRampToValueAtTime(1, stepStartTime + fadeIn);
      this._envOpen = true;
    }

    if (mustCloseAfterStep) {
      const fadeStart = Math.max(stepStartTime + fadeIn, stepStartTime + soundDur - fadeOut);
      this.envGain.gain.setValueAtTime(1, fadeStart);
      this.envGain.gain.linearRampToValueAtTime(0, stepStartTime + soundDur);
      this._envOpen = false;
    }

    if (this.schedule.transitionMode === 'glide' && step.nextFreq !== step.freq && soundDur > 0.015) {
      if (!startsNewBurst && this._lastScheduledEndFreq !== step.freq) {
        this.osc.frequency.setValueAtTime(this._lastScheduledEndFreq, stepStartTime);
        this.osc.frequency.exponentialRampToValueAtTime(
          step.freq,
          stepStartTime + Math.min(0.005, soundDur * 0.15)
        );
        this.osc.frequency.exponentialRampToValueAtTime(step.nextFreq, stepStartTime + soundDur);
      } else {
        this.osc.frequency.setValueAtTime(step.freq, stepStartTime);
        this.osc.frequency.exponentialRampToValueAtTime(step.nextFreq, stepStartTime + soundDur);
      }
      this._lastScheduledEndFreq = step.nextFreq;
    } else {
      if (!startsNewBurst && this._lastScheduledEndFreq !== step.freq) {
        const microRamp = Math.min(0.005, soundDur * 0.25);
        this.osc.frequency.setValueAtTime(this._lastScheduledEndFreq, stepStartTime);
        this.osc.frequency.exponentialRampToValueAtTime(step.freq, stepStartTime + microRamp);
      } else {
        this.osc.frequency.setValueAtTime(step.freq, stepStartTime);
      }
      this._lastScheduledEndFreq = step.freq;
    }

    this._lastSoundEndTime = Math.max(this._lastSoundEndTime, stepStartTime + soundDur);

    this.visualEvents.push({
      startTime: stepStartTime,
      endTime: stepStartTime + soundDur,
      slotEndTime: stepStartTime + step.slotDuration,
      cycleStartTime,
      cycleDuration: this.schedule.totalCycleDuration,
      cycleIndex: cycleIdx,
      stepIndex: step.index,
      freq: step.freq,
      nextFreq: step.nextFreq
    });
  }

  startPreview(freq, waveform = this.config.waveform, autoStopMs = 0) {
    if (this.isPlaying) return;
    const ctx = this.unlockSync();
    this.stopPreview(true);

    const safeFreq = clampFreq(freq);
    const now = ctx.currentTime;

    this.previewGain = ctx.createGain();
    this.previewGain.gain.setValueAtTime(0, now);
    this.previewGain.gain.linearRampToValueAtTime(0.9, now + 0.015);
    this.previewGain.connect(this.masterGain);

    this.previewOsc = ctx.createOscillator();
    this.previewOsc.type = waveform || 'sine';
    this.previewOsc.frequency.setValueAtTime(safeFreq, now);
    this.previewOsc.connect(this.previewGain);
    this.previewOsc.start(now);

    this._previewStartedAt = performance.now();

    if (autoStopMs > 0) {
      this.previewTimer = window.setTimeout(() => this.stopPreview(true), autoStopMs);
    }
  }

  stopPreview(immediate = false) {
    if (this.previewTimer) {
      clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    if (!this.previewOsc || !this.ctx) {
      if (!this.isPlaying) this._pauseSilentAudio();
      return;
    }

    const elapsed = performance.now() - (this._previewStartedAt || 0);
    if (!immediate && elapsed < 260) {
      this.previewTimer = window.setTimeout(() => this.stopPreview(true), 260 - elapsed);
      return;
    }

    const now = this.ctx.currentTime;
    const oldOsc = this.previewOsc;
    const oldGain = this.previewGain;
    this.previewOsc = null;
    this.previewGain = null;

    try {
      oldGain.gain.cancelScheduledValues(now);
      oldGain.gain.setValueAtTime(oldGain.gain.value, now);
      oldGain.gain.linearRampToValueAtTime(0, now + 0.025);
      oldOsc.stop(now + 0.035);
      window.setTimeout(() => {
        try {
          oldOsc.disconnect();
          oldGain.disconnect();
        } catch {
          // Ignore
        }
        if (!this.isPlaying && !this.previewOsc) {
          this._pauseSilentAudio();
        }
      }, 60);
    } catch {
      if (!this.isPlaying) this._pauseSilentAudio();
    }
  }

  getContextState() {
    return this.ctx ? this.ctx.state : 'uninitialized';
  }

  getVisualState() {
    if (!this.ctx || (!this.isPlaying && !this.previewOsc)) {
      return {
        active: false,
        isSounding: false,
        activeStepIndex: -1,
        activeCycleNumber: 0,
        cycleProgress: 0,
        currentFreq: this.schedule.frequencies[0],
        waveformBytes: null
      };
    }

    if (this.analyser && this.waveformBuffer) {
      this.analyser.getByteTimeDomainData(this.waveformBuffer);
    }

    if (!this.isPlaying && this.previewOsc) {
      return {
        active: true,
        isPreview: true,
        isSounding: true,
        activeStepIndex: -1,
        activeCycleNumber: 0,
        cycleProgress: 0,
        currentFreq: this.previewOsc.frequency.value,
        waveformBytes: this.waveformBuffer
      };
    }

    const now = this.ctx.currentTime;
    let activeEvent = null;
    let latestEvent = null;

    for (const ev of this.visualEvents) {
      if (ev.startTime <= now) {
        latestEvent = ev;
        if (now <= ev.endTime) {
          activeEvent = ev;
        }
      }
    }

    const refEvent = activeEvent || latestEvent;
    let cycleProgress = 0;
    let cycleNumber = 1;
    let currentFreq = this.schedule.frequencies[0];

    if (refEvent) {
      cycleNumber = refEvent.cycleIndex + 1;
      const elapsedInCycle = Math.max(0, now - refEvent.cycleStartTime);
      cycleProgress = Math.min(1, (elapsedInCycle % refEvent.cycleDuration) / refEvent.cycleDuration);
      if (activeEvent) {
        if (this.schedule.transitionMode === 'glide' && activeEvent.nextFreq !== activeEvent.freq) {
          const t = Math.min(
            1,
            Math.max(0, (now - activeEvent.startTime) / (activeEvent.endTime - activeEvent.startTime))
          );
          currentFreq = activeEvent.freq * Math.pow(activeEvent.nextFreq / activeEvent.freq, t);
        } else {
          currentFreq = activeEvent.freq;
        }
      }
    }

    return {
      active: true,
      isPreview: false,
      isSounding: Boolean(activeEvent),
      activeStepIndex: activeEvent ? activeEvent.stepIndex : -1,
      activeCycleNumber: cycleNumber,
      cycleProgress,
      currentFreq,
      waveformBytes: this.waveformBuffer
    };
  }
}
