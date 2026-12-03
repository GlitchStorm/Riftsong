// Music theory helpers. The whole game lives in F# minor; each run rolls its
// own tempo, production, per-stack patterns, and shuffled progression order.

import { mulberry32, shuffle } from './rng.js';

export const KEY_ROOT = 54; // F#3
export const KEY_NAME = 'F#';
export const KEY_LABEL = 'F# minor';

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const SCALES = {
  pentatonic: [0, 3, 5, 7, 10],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  blues: [0, 3, 5, 6, 7, 10],
};

export const SCALE_LABELS = {
  pentatonic: 'five-note',
  minor: 'minor',
  dorian: 'dorian',
  phrygian: 'phrygian',
  lydian: 'lydian',
  harmonicMinor: 'harmonic minor',
  blues: 'blues',
};

// Six four-bar loops in F# minor. Each sector selects a different one; every
// run shuffles the order and chooses a new starting point.
export const PROGRESSIONS = [
  {
    label: 'F#m–D–A–E',
    chords: [
      { root: 0, tones: [0, 3, 7], seventh: 10, name: 'F#m' },
      { root: 8, tones: [0, 4, 7], seventh: 11, name: 'D' },
      { root: 3, tones: [0, 4, 7], seventh: 11, name: 'A' },
      { root: 10, tones: [0, 4, 7], seventh: 10, name: 'E' },
    ],
  },
  {
    label: 'F#m–E–D–C#m',
    chords: [
      { root: 0, tones: [0, 3, 7], seventh: 10, name: 'F#m' },
      { root: 10, tones: [0, 4, 7], seventh: 10, name: 'E' },
      { root: 8, tones: [0, 4, 7], seventh: 11, name: 'D' },
      { root: 7, tones: [0, 3, 7], seventh: 10, name: 'C#m' },
    ],
  },
  {
    label: 'F#m–Bm–D–C#m',
    chords: [
      { root: 0, tones: [0, 3, 7], seventh: 10, name: 'F#m' },
      { root: 5, tones: [0, 3, 7], seventh: 10, name: 'Bm' },
      { root: 8, tones: [0, 4, 7], seventh: 11, name: 'D' },
      { root: 7, tones: [0, 3, 7], seventh: 10, name: 'C#m' },
    ],
  },
  {
    label: 'F#m–A–E–Bm',
    chords: [
      { root: 0, tones: [0, 3, 7], seventh: 10, name: 'F#m' },
      { root: 3, tones: [0, 4, 7], seventh: 11, name: 'A' },
      { root: 10, tones: [0, 4, 7], seventh: 10, name: 'E' },
      { root: 5, tones: [0, 3, 7], seventh: 10, name: 'Bm' },
    ],
  },
  {
    label: 'F#m–D–Bm–C#m',
    chords: [
      { root: 0, tones: [0, 3, 7], seventh: 10, name: 'F#m' },
      { root: 8, tones: [0, 4, 7], seventh: 11, name: 'D' },
      { root: 5, tones: [0, 3, 7], seventh: 10, name: 'Bm' },
      { root: 7, tones: [0, 3, 7], seventh: 10, name: 'C#m' },
    ],
  },
  {
    label: 'F#m–C#m–D–E',
    chords: [
      { root: 0, tones: [0, 3, 7], seventh: 10, name: 'F#m' },
      { root: 7, tones: [0, 3, 7], seventh: 10, name: 'C#m' },
      { root: 8, tones: [0, 4, 7], seventh: 11, name: 'D' },
      { root: 10, tones: [0, 4, 7], seventh: 10, name: 'E' },
    ],
  },
];

let active = 0;
let activeOrder = PROGRESSIONS.map((_, index) => index);
let progressionOffset = 0;

export function setMusicSeed(seed) {
  const r = mulberry32(seed >>> 0);
  const n = PROGRESSIONS.length;
  activeOrder = shuffle(r, PROGRESSIONS.map((_, index) => index));
  progressionOffset = Math.floor(r() * n);
  return setProgressionForSector(1);
}

export function setProgressionForSector(sector) {
  const n = PROGRESSIONS.length;
  const sectorIndex = Math.max(1, sector) - 1;
  active = activeOrder[(progressionOffset + sectorIndex) % n];
  return PROGRESSIONS[active];
}

export function progressionLabel() {
  return PROGRESSIONS[active].label;
}

export function barChord(bar) {
  const prog = PROGRESSIONS[active];
  const p = prog.chords[((bar % 4) + 4) % 4];
  return {
    root: KEY_ROOT + p.root,
    tones: p.tones,
    seventh: p.seventh,
    name: p.name,
    pcName: NOTE_NAMES[(KEY_ROOT + p.root) % 12],
  };
}

export function midiToFreq(m) {
  return 440 * Math.pow(2, (m - 69) / 12);
}

// degree can be any integer; octaves wrap automatically.
export function scaleMidi(scale, degree, octave = 0) {
  const s = SCALES[scale] || SCALES.pentatonic;
  const oct = Math.floor(degree / s.length);
  const i = ((degree % s.length) + s.length) % s.length;
  return KEY_ROOT + 12 + s[i] + 12 * (oct + octave);
}

export function snapToChord(midi, chord) {
  const pcs = chord.tones.map((t) => (chord.root + t) % 12);
  for (const d of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
    if (pcs.includes((((midi + d) % 12) + 12) % 12)) return midi + d;
  }
  return midi;
}

// Loudness that also reads well as a visual pulse.
export function beatPulse(phase) {
  return Math.pow(1 - phase, 2.2);
}
