export const BUILTIN_PRESETS = [
  {
    id: 'la-440-pulse',
    name: 'La 440 Hz',
    subtitle: 'Impulsion 1 s',
    badge: 'Test',
    config: {
      frequencies: [440],
      timingMode: 'seconds',
      intervalSec: 1.0,
      dutyPercent: 50,
      stepTimingMode: 'cycle',
      transitionMode: 'cut',
      waveform: 'sine'
    }
  },
  {
    id: 'sirene-2-tons',
    name: 'Sirène 2 tons',
    subtitle: '435 / 650 Hz',
    badge: 'Sirène',
    config: {
      frequencies: [435, 650],
      timingMode: 'cpm',
      intervalSec: 1.5,
      dutyPercent: 100,
      stepTimingMode: 'cycle',
      transitionMode: 'cut',
      waveform: 'triangle'
    }
  },
  {
    id: 'sirene-glissee',
    name: 'Sirène glissée',
    subtitle: '400 ↔ 950 Hz',
    badge: 'Alerte',
    config: {
      frequencies: [400, 950],
      timingMode: 'cpm',
      intervalSec: 3.0,
      dutyPercent: 100,
      stepTimingMode: 'cycle',
      transitionMode: 'glide',
      waveform: 'sine'
    }
  },
  {
    id: 'bip-cadence',
    name: 'Bip rapide',
    subtitle: '1000 Hz • 60/min',
    badge: 'Rythme',
    config: {
      frequencies: [1000],
      timingMode: 'cpm',
      intervalSec: 1.0,
      dutyPercent: 15,
      stepTimingMode: 'cycle',
      transitionMode: 'cut',
      waveform: 'sine'
    }
  },
  {
    id: 'respiration-zen',
    name: 'Onde douce',
    subtitle: '432 ↔ 528 Hz',
    badge: 'Zen',
    config: {
      frequencies: [432, 528],
      timingMode: 'cpm',
      intervalSec: 10.0,
      dutyPercent: 90,
      stepTimingMode: 'cycle',
      transitionMode: 'glide',
      waveform: 'sine'
    }
  },
  {
    id: 'gamme-test',
    name: 'Balayage 4 tons',
    subtitle: '100 → 4000 Hz',
    badge: 'Audio',
    config: {
      frequencies: [100, 440, 1000, 4000],
      timingMode: 'seconds',
      intervalSec: 0.75,
      dutyPercent: 85,
      stepTimingMode: 'step',
      transitionMode: 'cut',
      waveform: 'sine'
    }
  }
];
