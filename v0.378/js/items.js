// Stack progression. Instead of swapping discrete loot, a run owns three
// stacks (weapon / armor / skill). XP shards level the stacks up, and each
// level raises combat stats, changes the player's look, and rewrites that
// stack's part of the live score. Musical identity stays seeded per run, so a
// stack keeps its "voice" while its arrangement gets denser.

import { mulberry32, randInt, pick, clamp } from './rng.js';
import { SCALE_LABELS } from './theory.js';

export const SLOT_LABEL = { weapon: 'Weapon', armor: 'Armor', skill: 'Skill' };
export const SLOT_LETTER = { weapon: 'W', armor: 'A', skill: 'S' };

// Slot identity colours (used for shards, chips and player accents).
export const STACK_COLORS = {
  weapon: { color: '#ffb020', ring: '#ffe28a' },
  armor: { color: '#5ce1e6', ring: '#c8fbff' },
  skill: { color: '#c07bff', ring: '#e6c8ff' },
};

// Level tiers give a quick read on how far a stack has come.
const TIERS = [
  null,
  { name: 'Seed',   color: '#9fb0c9', ring: '#d7e3f4' },
  { name: 'Tuned',  color: '#37d99a', ring: '#9af5cf' },
  { name: 'Rare',   color: '#4aa8ff', ring: '#a8d4ff' },
  { name: 'Epic',   color: '#c07bff', ring: '#e6c8ff' },
  { name: 'Mythic', color: '#ffb020', ring: '#ffe28a' },
];

export function tierForLevel(level) {
  return clamp(1 + Math.floor((level - 1) / 2), 1, 5);
}

export function tierInfo(level) {
  return TIERS[tierForLevel(level)];
}

export function xpToNext(level) {
  return 4 + level * 3;
}

const WEAPON_PRE = ['Rust', 'Echo', 'Static', 'Velvet', 'Neon', 'Hollow', 'Gilded', 'Cinder', 'Frost', 'Pulse', 'Crystal', 'Wraith', 'Sun', 'Void', 'Chrome', 'Amber', 'Thorn', 'Ghost', 'Sonic', 'Ember', 'Glass', 'Storm'];
const WEAPON_NOUN = ['Blade', 'Fang', 'Cleaver', 'Saber', 'Lance', 'Claw', 'Edge', 'Stinger', 'Caster', 'Repeater', 'Scepter', 'Emitter'];
const ARMOR_PRE = ['Tattered', 'Iron', 'Echo', 'Bone', 'Moss', 'Storm', 'Obsidian', 'Radiant', 'Silk', 'Runed', 'Dusk', 'Thorn', 'Coral', 'Mirror', 'Ashen', 'Verdant'];
const ARMOR_NOUN = ['Vest', 'Plate', 'Mail', 'Coat', 'Cloak', 'Guard', 'Carapace', 'Mantle', 'Shell', 'Robe', 'Barding', 'Hauberk'];
const SKILL_PRE = ['Siren', 'Tempo', 'Echo', 'Rift', 'Hymn', 'Drum', 'Coda', 'Pulse', 'Wave', 'Chorus', 'Requiem', 'Fermata', 'Ostinato', 'Crescendo', 'Lullaby'];
const SKILL_NOUN = ['Song', 'Break', 'Step', 'Surge', 'Call', 'Ring', 'Nova', 'Shard', 'Beat', 'Bloom', 'Burst', 'Veil', 'Cadence'];

const LOW_SCALES = ['pentatonic', 'pentatonic', 'minor', 'blues'];
const MID_SCALES = ['pentatonic', 'minor', 'dorian', 'blues', 'harmonicMinor'];
const HIGH_SCALES = ['minor', 'dorian', 'lydian', 'harmonicMinor', 'phrygian', 'blues'];

const WEAPON_VOICES = {
  1: ['pulse', 'pluck'],
  2: ['pulse', 'square', 'pluck'],
  3: ['square', 'pluck', 'bell'],
  4: ['bell', 'vox', 'pluck', 'glass'],
  5: ['glass', 'vox', 'bell', 'pluck'],
};

const SKILL_VOICES = {
  1: ['arp', 'pluck'],
  2: ['arp', 'pluck', 'bell'],
  3: ['bell', 'glass', 'arp'],
  4: ['glass', 'bell', 'vox'],
  5: ['glass', 'vox', 'bell'],
};

function pickScale(rng, tier, slot) {
  if (slot === 'armor') return pick(rng, tier >= 4 ? MID_SCALES : LOW_SCALES);
  if (tier <= 2) return pick(rng, LOW_SCALES);
  if (tier === 3) return pick(rng, MID_SCALES);
  return pick(rng, HIGH_SCALES);
}

function makeMotif(rng, tier, level) {
  const density = clamp(0.26 + tier * 0.09 + Math.min(0.18, level * 0.012) + rng() * 0.12, 0.3, 0.95);
  const motif = [];
  for (let s = 0; s < 16; s++) {
    let p = density;
    if (s % 4 === 0) p = Math.min(0.97, density + 0.34);
    else if (s % 2 === 1) p = density * 0.82;
    if (rng() < p) {
      const strong = s % 8 === 0;
      const deg = strong ? pick(rng, [0, 2, 4, 7]) : randInt(rng, 0, 7) + (rng() < 0.16 ? 7 : 0);
      const len = Math.min(pick(rng, [1, 1, 2, 2, 3, 4]), 16 - s);
      motif.push({ step: s, deg, len, vel: 0.55 + rng() * 0.45, oct: rng() < 0.12 ? 1 : 0 });
      s += Math.max(0, len - 1);
    }
  }
  return motif;
}

function makeBass(rng, tier, level) {
  // Driving eighth-note pulse. Higher tiers/levels raise the hit rate and add
  // octave/fifth movement so the low end grows with the stack.
  const bass = [{ step: 0, len: 2, tone: 'root', vel: 1 }];
  const gap = tier >= 4 || level >= 6 ? 1 : 2;
  const chance = 0.46 + tier * 0.07 + Math.min(0.1, level * 0.01);
  for (let s = gap; s < 16; s += gap) {
    if (bass.some((n) => n.step === s)) continue;
    if (rng() >= chance) continue;
    const tone = s % 8 === 6 ? 'oct' : (s % 4 === 2 ? 'fifth' : 'root');
    bass.push({ step: s, len: Math.min(gap, 16 - s), tone, vel: 0.5 + rng() * 0.35 });
  }
  return bass;
}

function makeArp(rng, tier, level) {
  const arp = [];
  const every = tier >= 4 || level >= 5 ? 1 : tier >= 2 ? 2 : 4;
  for (let s = 0; s < 16; s += every) {
    if (rng() < 0.78) {
      arp.push({
        step: s,
        len: every,
        tone: randInt(rng, 0, 2),
        oct: rng() < 0.12 + tier * 0.045 ? 1 : 0,
        vel: 0.45 + rng() * 0.5,
      });
    }
  }
  return arp;
}

function makeVoice(rng, tier) {
  return {
    delay: 0.05 + tier * 0.055 + rng() * 0.05,
    reverb: 0.07 + tier * 0.05 + rng() * 0.04,
    cutoff: 1700 + tier * 420 + rng() * 900,
    detune: tier <= 1 ? 4 : 6 + tier * 3 + rng() * 6,
    vibrato: tier >= 4 ? 3 + rng() * 5 : 0,
  };
}

function makeName(seed, slot) {
  const r = mulberry32(seed ^ 0x9e3779b9);
  if (slot === 'weapon') return `${pick(r, WEAPON_PRE)} ${pick(r, WEAPON_NOUN)}`;
  if (slot === 'armor') return `${pick(r, ARMOR_PRE)} ${pick(r, ARMOR_NOUN)}`;
  return `${pick(r, SKILL_PRE)} ${pick(r, SKILL_NOUN)}`;
}

function makeMusic(slot, seed, level) {
  const tier = tierForLevel(level);
  const mr = mulberry32(seed);
  const scale = pickScale(mr, tier, slot);
  const voice = makeVoice(mr, tier);
  const music = { seed, scale, voice, instrument: 'pulse', level, tier };

  if (slot === 'weapon') {
    music.instrument = pick(mr, WEAPON_VOICES[tier]);
    music.motif = makeMotif(mr, tier, level);
  } else if (slot === 'armor') {
    music.bassInstrument = tier >= 4 ? pick(mr, ['sub', 'saw']) : 'sub';
    music.pad = {
      seventh: tier >= 3,
      ninth: tier >= 4,
      cutoff: 750 + tier * 220 + mr() * 500,
      detune: 8 + tier * 4,
    };
    music.bass = makeBass(mr, tier, level);
    music.motif = [];
  } else {
    music.arpInstrument = pick(mr, SKILL_VOICES[tier]);
    music.arp = makeArp(mr, tier, level);
    music.motif = [];
  }
  music.density = clamp(0.2 + tier * 0.12 + Math.min(0.2, level * 0.02) + mr() * 0.1, 0.2, 1);
  return music;
}

function weaponStats(level) {
  const shots = Math.min(6, level);
  return {
    // Hybrid: every swing is a melee arc AND fires projectiles. Levels widen
    // the volley, bend it toward targets, and eventually add vertical shots.
    kind: 'hybrid',
    damage: Math.round(6 + level * 2.6),
    cd: Math.max(0.16, 0.5 - level * 0.022),
    reach: Math.round(24 + level * 2.8),
    knock: 90 + level * 14,
    speed: 320 + level * 12,
    shots,
    spread: shots > 1 ? 0.09 + level * 0.012 : 0,
    homing: level >= 5 ? 1.4 + level * 0.22 : 0,
    pierce: level >= 6 ? Math.floor((level - 4) / 2) : 0,
    wave: level >= 4,
    vertical: level >= 6,
    r: 3 + Math.floor(level / 4),
  };
}

function armorStats(level) {
  return {
    hp: 16 + level * 15,
    def: Math.round(Math.min(2.4, (level - 1) * 0.16) * 10) / 10,
    regen: level >= 3 ? Math.round((0.5 + level * 0.14) * 10) / 10 : 0,
    thorns: level >= 5 ? Math.round(3 + level * 2) : 0,
  };
}

function skillStats(level) {
  return {
    power: Math.round(16 + level * 10),
    cd: Math.round(Math.max(2.2, 9.5 - level * 0.55) * 10) / 10,
    radius: Math.round(72 + level * 11),
    bolts: level >= 5 ? 6 + level : 0,
    iframes: level >= 7 ? 0.45 : 0,
    effects: {
      nova: true,
      heal: level >= 2,
      dash: level >= 3,
      shield: level >= 4,
    },
  };
}

export function rebuildStack(stack) {
  stack.tier = tierForLevel(stack.level);
  stack.tierName = TIERS[stack.tier].name;
  stack.tierColor = TIERS[stack.tier].color;
  stack.tierRing = TIERS[stack.tier].ring;
  stack.xpNext = xpToNext(stack.level);
  stack.music = makeMusic(stack.slot, stack.seed, stack.level);
  if (stack.slot === 'weapon') stack.stats = weaponStats(stack.level);
  else if (stack.slot === 'armor') stack.stats = armorStats(stack.level);
  else stack.stats = skillStats(stack.level);
  stack.desc = `${SCALE_LABELS[stack.music.scale]} ${stack.slot}`;
  return stack;
}

export function makeStack(seed, slot, level = 1) {
  const meta = STACK_COLORS[slot];
  const stack = {
    slot,
    seed,
    name: makeName(seed, slot),
    level,
    xp: 0,
    color: meta.color,
    ring: meta.ring,
  };
  return rebuildStack(stack);
}

export function createLoadout(seed) {
  return {
    weapon: makeStack((seed ^ 0x1f123bb5) >>> 0, 'weapon'),
    armor: makeStack((seed ^ 0x2c9a71d3) >>> 0, 'armor'),
    skill: makeStack((seed ^ 0x3e5f84a9) >>> 0, 'skill'),
  };
}

// Returns the number of levels gained. Callers rebuild audio / HP afterwards.
export function gainXp(stack, amount) {
  if (!stack || amount <= 0) return 0;
  stack.xp += amount;
  let levels = 0;
  while (stack.xp >= stack.xpNext && stack.level < 99) {
    stack.xp -= stack.xpNext;
    stack.level++;
    levels++;
    rebuildStack(stack);
  }
  return levels;
}
