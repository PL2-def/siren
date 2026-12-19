import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampFreq,
  clampIntervalSec,
  intervalSecToCpm,
  cpmToIntervalSec,
  freqToSlider,
  sliderToFreq,
  freqToMusicalNote,
  computeCycleSchedule,
  MIN_FREQ,
  MAX_FREQ
} from '../src/schedule.js';

test('seconds and cycles/min conversions are accurate reciprocals', () => {
  assert.equal(intervalSecToCpm(1.0), 60);
  assert.equal(intervalSecToCpm(2.0), 30);
  assert.equal(intervalSecToCpm(0.5), 120);
  assert.equal(intervalSecToCpm(60), 1);

  assert.equal(cpmToIntervalSec(60), 1);
  assert.equal(cpmToIntervalSec(30), 2);
  assert.equal(cpmToIntervalSec(120), 0.5);
  assert.equal(cpmToIntervalSec(12), 5);
});

test('frequency clamping and log slider roundtrip stay within bounds', () => {
  assert.equal(clampFreq(5), MIN_FREQ);
  assert.equal(clampFreq(50000), MAX_FREQ);
  assert.equal(clampFreq(440), 440);

  const slider440 = freqToSlider(440);
  const back440 = sliderToFreq(slider440);
  assert.ok(Math.abs(back440 - 440) <= 2, `Expected ~440, got ${back440}`);

  assert.equal(sliderToFreq(0), MIN_FREQ);
  assert.equal(sliderToFreq(1000), MAX_FREQ);
});

test('musical note helper identifies La4 at 440 Hz', () => {
  assert.equal(freqToMusicalNote(440), 'La4');
});

test('computeCycleSchedule in cycle mode divides active sound across frequencies', () => {
  const sched = computeCycleSchedule({
    frequencies: [435, 650],
    intervalSec: 2.0,
    dutyPercent: 50,
    stepTimingMode: 'cycle',
    transitionMode: 'cut'
  });

  assert.equal(sched.totalCycleDuration, 2.0);
  assert.equal(sched.totalSoundDuration, 1.0);
  assert.equal(sched.totalPauseDuration, 1.0);
  assert.equal(sched.effectiveCyclesPerMin, 30);
  assert.equal(sched.steps.length, 2);
  assert.equal(sched.steps[0].duration, 0.5);
  assert.equal(sched.steps[0].startOffset, 0);
  assert.equal(sched.steps[1].duration, 0.5);
  assert.equal(sched.steps[1].startOffset, 0.5);
  assert.equal(sched.steps[0].isContiguousWithNext, true);
  assert.equal(sched.steps[1].isContiguousWithNext, false);
});

test('computeCycleSchedule in step mode gives each frequency its own interval slot', () => {
  const sched = computeCycleSchedule({
    frequencies: [400, 800, 1200],
    intervalSec: 1.0,
    dutyPercent: 100,
    stepTimingMode: 'step',
    transitionMode: 'glide'
  });

  assert.equal(sched.totalCycleDuration, 3.0);
  assert.equal(sched.totalSoundDuration, 3.0);
  assert.equal(sched.totalPauseDuration, 0);
  assert.equal(sched.effectiveCyclesPerMin, 20);
  assert.equal(sched.steps.length, 3);
  assert.equal(sched.steps[0].nextFreq, 800);
  assert.equal(sched.steps[1].nextFreq, 1200);
  assert.equal(sched.steps[2].nextFreq, 400);
  assert.equal(sched.steps[2].isContiguousWithNext, true);
});

test('interval clamping stays safe under extreme inputs', () => {
  assert.equal(clampIntervalSec(0), 0.05);
  assert.equal(clampIntervalSec(9999), 300);
});
