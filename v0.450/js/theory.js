// Music theory helpers.
//
// Genre: EDM / dubstep / rave. Minimal dark harmony + long phrase structure,
// parallel "rave" stabs, pedal tones, per-run key + mode, per-sector style
// rotation, 16-bar progressions, and a gameplay-driven build -> drop.
//
// Every run picks a per-run key (D/E/F/F#) and a dark mode (Aeolian/Phrygian).
// Each sector rotates a style: rave -> dubstep -> trance -> rave ...
// Each style builds a 16-bar progression from 4-bar harmonic cells.

import { mulberry32, shuffle } from './rng.js';

// ---- Per-run key -----------------------------------------------------------

export const KEYS = [
  { name: 'D', root: 50 },  // D3; sub D1  ~36.7 Hz
  { name: 'E', root: 52 },  // E3; sub E1  ~41.2 Hz
  { name: 'F', root: 53 },  // F3; sub F1  ~43.7 Hz
  { name: 'F#', root: 54 }, // F#3; sub F#1 ~46.2 Hz
];

// Weight D / E / F a little higher than F# to favor the 35-45 Hz sub pocket.
const KEY_WEIGHTS = [3, 2, 2, 1];

// Live bindings: reassigned by setMusicSeed(); read at render/schedule time.
export let KEY_ROOT = 54;     // tonic midi note (F#3 by default)
export let KEY_NAME = 'F#';
export let KEY_LABEL = 'F# minor';
export let KEY_MODE = 'minor'; // 'minor' (Aeolian) | 'phrygian'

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

// ---- Per-sector style rotation --------------------------------------------

export const STYLE_ROTATION = ['rave', 'dubstep', 'trance'];
const STYLE_LABELS = { rave: 'RAVE', dubstep: 'DUBSTEP', trance: 'TRANCE' };

// ---- Harmonic cells --------------------------------------------------------
// Each cell = 4 bars, one chord per bar. root = semitones above the tonic.
const MINOR = [0, 3, 7];
const MAJOR = [0, 4, 7];
function chord(root, tones = MINOR, seventh) {
  const sev = seventh != null ? seventh : (tones[1] === 3 ? 10 : 11);
  return { root, tones, seventh: sev };
}

const CELLS = {
  // Rave / house, natural minor
  rave: [
    [chord(0), chord(10, MAJOR), chord(0), chord(10, MAJOR)],       // i - bVII - i - bVII
    [chord(0), chord(3, MAJOR), chord(10, MAJOR), chord(5)],        // i - bIII - bVII - iv
    [chord(0), chord(8, MAJOR), chord(10, MAJOR), chord(0)],        // i - bVI - bVII - i
  ],
  // Dubstep, phrygian (b2 tension)
  dubstep: [
    [chord(0), chord(1, MAJOR), chord(0), chord(1, MAJOR)],         // i - bII - i - bII
    [chord(0), chord(10, MAJOR), chord(8, MAJOR), chord(1, MAJOR)], // i - bVII - bVI - bII
    [chord(0), chord(0), chord(1, MAJOR), chord(0)],                // i - i - bII - i
  ],
  // Trance, natural minor / harmonic uplift
  trance: [
    [chord(0), chord(8, MAJOR), chord(3, MAJOR), chord(10, MAJOR)], // i - bVI - bIII - bVII
    [chord(0), chord(10, MAJOR), chord(8, MAJOR), chord(10, MAJOR)],// i - bVII - bVI - bVII
    [chord(0), chord(3, MAJOR), chord(10, MAJOR), chord(8, MAJOR)], // i - bIII - bVII - bVI
  ],
};

// 16-bar form patterns (which 4-bar cell plays in each quarter).
const FORM_PATTERNS = [
  [0, 0, 1, 0],
  [0, 1, 0, 2],
  [0, 1, 0, 1],
  [0, 0, 0, 1],
  [0, 1, 2, 0],
];

const FORM_LEN = 16; // bars per progression

function cellLabel(cell) {
  return cell.map((c) => chordName(c)).join('–');
}

function chordName(c) {
  const pc = NOTE_NAMES[((KEY_ROOT + c.root) % 12 + 12) % 12];
  let suffix = '';
  if (c.tones[1] === 3 && c.tones[2] === 6) suffix = 'dim';
  else if (c.tones[1] === 3) suffix = 'm';
  return pc + suffix;
}

// ---- Active progression state ---------------------------------------------

let activeStyle = 'rave';
let activeProg = { style: 'rave', chords: [], label: '', cellLabels: [] };
let styleForms = { rave: [], dubstep: [], trance: [] };
let styleOffset = 0;

function buildForm(cells, rng) {
  const pat = shuffle(rng, FORM_PATTERNS.slice()).shift() || FORM_PATTERNS[0];
  const chosen = pat.map((i) => cells[((i % cells.length) + cells.length) % cells.length]);
  const chords = [];
  for (const cell of chosen) for (const c of cell) chords.push(c);
  return { chords, cellLabels: chosen.map(cellLabel) };
}

export function setMusicSeed(seed) {
  const r = mulberry32(seed >>> 0);

  // Per-run key (weighted) + dark mode. Style tilts mode, but run-level
  // choice still applies for rave/trance; dubstep sectors lean phrygian.
  let total = KEY_WEIGHTS.reduce((a, b) => a + b, 0);
  let roll = r() * total;
  let keyIndex = KEYS.length - 1;
  for (let i = 0; i < KEYS.length; i++) {
    if (roll < KEY_WEIGHTS[i]) { keyIndex = i; break; }
    roll -= KEY_WEIGHTS[i];
  }
  const key = KEYS[keyIndex];
  KEY_ROOT = key.root;
  KEY_NAME = key.name;
  KEY_MODE = r() < 0.55 ? 'phrygian' : 'minor';
  KEY_LABEL = `${key.name} ${KEY_MODE === 'phrygian' ? 'phrygian' : 'minor'}`;

  // Build two seeded 16-bar variants per style.
  styleForms = {};
  for (const style of STYLE_ROTATION) {
    const cells = CELLS[style];
    styleForms[style] = [
      { style, ...buildForm(cells, r) },
      { style, ...buildForm(cells, r) },
    ];
  }
  styleOffset = Math.floor(r() * STYLE_ROTATION.length);

  return setProgressionForSector(1);
}

export function setProgressionForSector(sector) {
  const n = STYLE_ROTATION.length;
  const sectorIndex = Math.max(1, sector) - 1;
  activeStyle = STYLE_ROTATION[(styleOffset + sectorIndex) % n];
  const variant = Math.floor(sectorIndex / n) % 2;
  const forms = styleForms[activeStyle] && styleForms[activeStyle].length
    ? styleForms[activeStyle]
    : [{ style: activeStyle, ...buildForm(CELLS[activeStyle], mulberry32(1)) }];
  const form = forms[variant % forms.length];
  const label = `${STYLE_LABELS[activeStyle]} · ${form.cellLabels.join('  ')}`;
  activeProg = {
    style: activeStyle,
    chords: form.chords,
    cellLabels: form.cellLabels,
    label,
  };
  return activeProg;
}

export function currentStyle() { return activeStyle; }
export function styleLabel(style) { return STYLE_LABELS[style] || style; }
export function progressionLabel() { return activeProg.label; }

// 16-bar progression info for the HUD. `bar` = global bar count.
export function progressionInfo(bar = 0) {
  const b = ((Math.floor(bar) % FORM_LEN) + FORM_LEN) % FORM_LEN;
  const quarter = Math.floor(b / 4); // which 4-bar cell
  return {
    style: activeStyle,
    styleLabel: STYLE_LABELS[activeStyle],
    key: KEY_LABEL,
    barInForm: b + 1,
    formLength: FORM_LEN,
    cellLabel: activeProg.cellLabels[quarter] || '',
    label: activeProg.label,
  };
}

export function barChord(bar) {
  const prog = activeProg;
  const len = prog.chords.length || FORM_LEN;
  const idx = ((Math.floor(bar) % len) + len) % len;
  const p = prog.chords[idx];
  return {
    root: KEY_ROOT + p.root,
    tones: p.tones,
    seventh: p.seventh,
    name: chordName(p),
    pcName: NOTE_NAMES[((KEY_ROOT + p.root) % 12 + 12) % 12],
    kind: p.tones[1] === 3 ? 'minor' : 'major',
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
export const KEY_NAMES = KEYS.map((k) => k.name);
