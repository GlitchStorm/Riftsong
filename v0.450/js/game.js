// RIFTSONG — a beat-forged side-scroller.
// Your stacks are the score: each level schedules a denser part of the mix.

import { AudioEngine } from './audio.js';
import { createLoadout, gainXp, SLOT_LETTER } from './items.js';
import {
  Player, Enemy, Pickup, Projectile, Particle, FloatText,
  GROUND_Y, WORLD_W, ENEMY_TYPES, aabb, hexA,
} from './entities.js';
import { mulberry32, clamp, lerp, pick, rand } from './rng.js';

// Which skill effect (if any) unlocks between two levels.
function skillUnlockBetween(a, b) {
  const table = [[2, 'HEAL'], [3, 'DASH'], [5, 'SHIELD'], [7, 'BOLTS'], [8, 'IFRAME']];
  for (const [lvl, name] of table) if (a < lvl && b >= lvl) return name;
  return null;
}

// Compact, readable skill effect tags for the HUD + help.
function skillTags(st) {
  const tags = ['NOVA'];
  if (st.effects?.heal) tags.push('HEAL');
  if (st.effects?.dash) tags.push('DASH');
  if (st.effects?.shield) tags.push('SHIELD');
  if (st.bolts > 0) tags.push('BOLTS');
  if (st.iframes > 0) tags.push('IFRAME');
  return `${tags.join(' ')} ${st.cd}s`;
}
import {
  barChord, beatPulse, KEY_LABEL, setProgressionForSector, progressionLabel, progressionInfo, setMusicSeed,
} from './theory.js';

const W = 640;
const H = 360;

function rollSeed() {
  try {
    const c = globalThis.crypto;
    if (c && typeof c.getRandomValues === 'function') {
      const out = new Uint32Array(1);
      c.getRandomValues(out);
      return out[0] >>> 0;
    }
  } catch {
    // Fall through for restricted browsers / non-secure contexts.
  }
  return (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
}

export class Game {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.ctx.imageSmoothingEnabled = false;
    this.audio = new AudioEngine();
    this.state = 'title';
    this.time = 0;
    this.keys = new Set();
    this.just = new Set();
    this.busy = false;
    this.seed = (Math.random() * 0xffffffff) >>> 0;
    this.musicSeed = this.seed;
    this.rng = mulberry32(this.seed);

    this.camX = 0;
    this.shake = 0;
    this.platforms = [];
    this.enemies = [];
    this.pickups = [];
    this.projectiles = [];
    this.particles = [];
    this.texts = [];
    this.stars = [];
    this.mountainA = [];
    this.mountainB = [];

    this.player = new Player(this);
    this.toastText = '';
    this.toastColor = '#e2e8f0';
    this.toastTime = 0;
    this.bossDead = false;
    this.portal = null;
    this.sector = 1;
    this.bestSector = 1;
    try {
      this.bestSector = Math.max(1, parseInt(localStorage.getItem('riftsong.best') || '1', 10) || 1);
    } catch {
      this.bestSector = 1;
    }
    this.endTimer = 0;
    this.result = null;
    this._autoBeatIndex = -1;

    this.kills = 0;
    this.onBeatHits = 0;
    this.offBeatHits = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.resonance = 0;
    this.chorus = 0;
    this.chorusCount = 0;
    this.wasChorus = false;

    this._bindInput();
    this._layout();
    window.addEventListener('resize', () => this._layout());
    this.buildBackdrop();

    this.last = performance.now();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  _layout() {
    // Leave room for the control hint on normal-sized windows.
    const reserve = window.innerHeight > 560 ? 46 : 10;
    const s = Math.max(0.5, Math.min(window.innerWidth / W, (window.innerHeight - reserve) / H));
    this.canvas.style.width = `${Math.max(320, Math.floor(W * s))}px`;
    this.canvas.style.height = `${Math.max(180, Math.floor(H * s))}px`;
  }

  _bindInput() {
    window.addEventListener('keydown', (e) => {
      const k = e.key.toLowerCase();
      if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown', ' '].includes(k)) e.preventDefault();
      if (!e.repeat) this.just.add(k);
      this.keys.add(k);

      if (k === 'enter' || (k === ' ' && this.state === 'title')) {
        if (this.state === 'title') { this.begin(); return; }
      }
      if (k === 'r' && (this.state === 'gameover' || this.state === 'victory')) { this.begin(); return; }
      if ((k === 'p' || k === 'escape') && (this.state === 'playing' || this.state === 'paused')) {
        this.state = this.state === 'playing' ? 'paused' : 'playing';
        this.audio.sfx('ui');
      }
      if (k === 'm') this.audio.setMuted(!this.audio.muted);
      // Help overlay: controls + skill/HP clarity. H toggles.
      if (k === 'h') { this.showHelp = !this.showHelp; this.audio.sfx('ui'); }
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));

    this.canvas.addEventListener('mousedown', () => {
      if (this.state === 'title' || this.state === 'gameover' || this.state === 'victory') {
        this.begin();
      }
    });
  }

  async begin() {
    if (this.busy) return;
    if (this.state === 'playing' || this.state === 'paused') return;
    this.busy = true;
    try {
      await this.audio.init();
      await this.audio.start();
    } catch (err) {
      // The game is still playable silently if Web Audio is unavailable.
      console.error('audio unavailable', err);
    }
    this.newRun();
    this.busy = false;
  }

  newRun() {
    // Every new game gets independent monster/level and music randomness.
    // Neither is tied to a calendar day or reused from the previous run.
    this.seed = rollSeed();
    this.musicSeed = rollSeed();
    this.rng = mulberry32(this.seed);
    this.player.reset();
    this.enemies = [];
    this.pickups = [];
    this.projectiles = [];
    this.particles = [];
    this.texts = [];
    this.time = 0;
    this.camX = 0;
    this.shake = 0;
    this.kills = 0;
    this.onBeatHits = 0;
    this.offBeatHits = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.resonance = 0;
    this.chorus = 0;
    this.chorusCount = 0;
    this.wasChorus = false;
    this.bossDead = false;
    this.portal = null;
    this.sector = 1;
    this.endTimer = 0;
    this.result = null;
    this.toastText = '';
    this.toastTime = 0;
    // Automatic weapon cadence: exactly one discharge per musical beat.
    this._autoBeatIndex = -1;

    // Three persistent stacks replace discrete loot. Each run rolls a fresh
    // musical identity; levels rewrite the arrangement and the combat kit.
    const p = this.player;
    p.stacks = createLoadout(this.musicSeed);
    p.maxHp = 100 + p.stacks.armor.stats.hp;
    p.hp = p.maxHp;
    for (const slot of ['weapon', 'armor', 'skill']) {
      this.audio.setLayer(slot, p.stacks[slot]);
    }
    this.audio.solo = false;
    this.audio.setEnergy(0);
    this.audio.setStage(1);
    this.audio.setMusicSeed(this.musicSeed);
    setMusicSeed(this.musicSeed);
    setProgressionForSector(1);

    this.buildLevel();
    this.state = 'playing';
    this.just.clear();
    this.toast('Move right. Shards level W / A / S — and rewrite the song.', '#9fb0c9', 3.4);
    this.audio.sfx('ui');
  }

  buildLevel() {
    const r = this.rng;
    const stage = this.sector;
    this.platforms = [{ x: 0, y: GROUND_Y, w: WORLD_W, h: 80 }];

    // Randomized one-way routes for every sector. Heights stay inside the
    // double-jump envelope so every platform is reachable.
    for (let i = 0; i < 9; i++) {
      this.platforms.push({
        x: Math.round(290 + i * 280 + rand(r, -24, 24)),
        y: Math.round(rand(r, 190, 244)),
        w: Math.round(rand(r, 70, 130)),
        h: 8,
      });
    }
    this.buildBackdrop();

    // Survivors-style endless escalation: +50% per sector, no horde-size cap,
    // without changing existing monster archetypes or their combat stats.
    const baseSpawn = 14;
    const spawnGrowth = 1.5;
    const spawnCount = Math.ceil(baseSpawn * Math.pow(spawnGrowth, stage - 1));
    const types = ['crawler', 'crawler', 'flyer'];
    if (stage >= 2) types.push('spitter', 'brute', 'flyer');
    if (stage >= 3) types.push('charger', 'orbiter');
    if (stage >= 4) types.push('brute', 'spitter', 'turret');
    if (stage >= 5) types.push('charger', 'orbiter');
    if (stage >= 6) types.push('brute', 'turret');
    for (let i = 0; i < spawnCount; i++) {
      const x = Math.round(360 + i * ((WORLD_W - 760) / Math.max(1, spawnCount - 1)) + rand(r, -22, 22));
      const type = pick(r, types);
      const airborne = type === 'flyer' || type === 'spitter' || type === 'orbiter';
      const y = airborne ? rand(r, 96, 208) : undefined;
      this.spawnEnemy(type, x, y);
    }
    this.spawnEnemy('boss', 3160, 240);

    // No free ground items: W/A/S shards are created only by killing monsters.
  }

  advanceSector() {
    if (this.state !== 'playing') return;
    this.sector++;
    this.portal = null;
    this.bossDead = false;
    this.enemies = [];
    this.projectiles = [];
    this.pickups = [];
    this.texts = [];
    this.camX = 0;
    this.shake = 10;
    this.combo = 0;
    this.comboTimer = 0;
    this.resonance = 0;
    this.chorus = 0;
    this.audio.solo = false;

    const p = this.player;
    p.x = 90;
    p.y = GROUND_Y - p.h;
    p.vx = 0;
    p.vy = 0;
    p.onGround = true;
    p.invuln = 1.2;
    p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * 0.2));

    this.audio.setStage(this.sector);
    setProgressionForSector(this.sector);
    this.buildLevel();
    this.audio.sfx('chorus');
    this.toast(`SECTOR ${this.sector} — deeper mix, tougher band`, '#5ce1e6', 3.6);
  }

  _ridge(r, horizon, amp, step) {
    const pts = [];
    for (let x = -400; x <= WORLD_W + 400; x += step) {
      pts.push({ x, y: horizon - 20 - r() * amp });
    }
    return pts;
  }

  buildBackdrop() {
    const r = this.rng;
    this.stars = Array.from({ length: 80 }, () => ({
      x: rand(r, 0, WORLD_W),
      y: rand(r, 0, 230),
      s: r() < 0.18 ? 2 : 1,
      p: rand(r, 0, Math.PI * 2),
    }));
    this.mountainA = this._ridge(r, 236, 76, 150);
    this.mountainB = this._ridge(r, 280, 44, 90);
  }

  spawnEnemy(type, x, y) {
    const cfg = ENEMY_TYPES[type];
    const yy = y != null ? y : cfg.ground ? GROUND_Y - cfg.h : 150;
    const stage = Math.max(1, this.sector || 1);
    // Moderate RoR1-style scaling: individual enemies stay killable while
    // horde size supplies pressure. HP grows 16% per sector; damage 16%/cap.
    const hp = Math.pow(1.16, stage - 1);
    const dmg = Math.min(3.2, 1 + (stage - 1) * 0.16);
    const speed = Math.min(1.5, 1 + (stage - 1) * 0.035);
    this.enemies.push(new Enemy(this, type, x, yy, { hp, dmg, speed }));
  }

  readInput() {
    const k = this.keys;
    return {
      left: k.has('a') || k.has('arrowleft'),
      right: k.has('d') || k.has('arrowright'),
      jump: this.just.has('w') || this.just.has('arrowup') || this.just.has(' '),
    };
  }

  _loop(now) {
    const dt = Math.min(0.033, (now - this.last) / 1000 || 0.016);
    this.last = now;
    this.time += dt;

    try {
      // Frame-driven scheduler backup: setInterval can be throttled or GC can
      // stall it, which shows up as crackle followed by a gap.
      if (this.audio.running) this.audio.tick();
      if (this.state === 'playing') this.update(dt);
      else if (this.state === 'gameover' || this.state === 'victory') this.updateEnd(dt);
      this.render(dt);
    } catch (err) {
      console.error('frame error', err);
    } finally {
      this.just.clear();
      requestAnimationFrame(this._loop);
    }
  }

  update(dt) {
    const p = this.player;
    const input = this.readInput();
    p.update(dt, this, input);

    this.camX = lerp(this.camX, clamp(p.x + p.w / 2 - W * 0.42, 0, WORLD_W - W), 1 - Math.pow(0.0001, dt));
    this.shake = Math.max(0, this.shake - dt * 22);

    if (this.portal) {
      this.portal.t += dt;
      const dx = p.x + p.w / 2 - (this.portal.x + 10);
      const dy = p.y + p.h / 2 - (this.portal.y + 10);
      if (dx * dx + dy * dy < 30 * 30) {
        this.advanceSector();
        return;
      }
    }

    // Automatic weapon: one discharge at the start of every musical beat.
    // Fall back to game time when audio is unavailable so silent play keeps
    // the same cadence. No key or pointer input triggers an attack.
    const beatDuration = this.audio.beatDuration || 60 / (this.audio.bpm || 128);
    const beatIndex = this.audio.ctx && this.audio.running
      ? this.audio.beatIndex
      : Math.floor(this.time / beatDuration);
    if (beatIndex !== this._autoBeatIndex) {
      this._autoBeatIndex = beatIndex;
      this.playAttack();
    }
    if (this.just.has('k')) this.useSkill();

    for (const e of this.enemies) if (!e.dead) e.update(dt, this);
    this.enemies = this.enemies.filter((e) => !e.dead);

    this.projectiles = this.projectiles.filter((pr) => {
      if (!pr.update(dt, this)) return false;
      if (pr.x < -40 || pr.x > WORLD_W + 40 || pr.y < -40 || pr.y > H + 50) return false;
      const r = pr.r || 3;
      const box = { x: pr.x - r, y: pr.y - r, w: r * 2, h: r * 2 };
      if (pr.hostile) {
        if (aabb(box, p)) {
          this.damagePlayer(pr.dmg);
          this.dust(pr.x, pr.y, 6, pr.color);
          return false;
        }
      } else {
        for (const e of this.enemies) {
          if (e.dead || pr.hitSet.has(e)) continue;
          if (aabb(box, e)) {
            this.hitEnemy(e, pr.dmg, pr.onBeat, Math.sign(pr.vx) || 1, pr.knock || 80, pr.perfect);
            pr.hitSet.add(e);
            this.dust(pr.x, pr.y, 6, pr.color);
            if (pr.pierce > 0) {
              pr.pierce--;
              this.audio.sfx('hit');
            } else {
              return false;
            }
          }
        }
      }
      return true;
    });

    const pcx = p.x + p.w / 2;
    const pcy = p.y + p.h / 2;
    this.pickups = this.pickups.filter((pk) => {
      pk.update(dt);
      const dx = pcx - (pk.x + 6);
      const dy = pcy - (pk.y + 6);
      const d2 = dx * dx + dy * dy;
      if (d2 < 72 * 72) {
        // Shards magnetise so the player never has to stop the groove to loot.
        const pull = Math.min(1, dt * 14);
        pk.x += dx * pull;
        pk.baseY += dy * pull;
        pk.y += dy * pull;
      }
      if (d2 < 16 * 16) {
        this.collect(pk);
        return false;
      }
      return !pk.dead;
    });

    // High-level armor slowly knits the player back together out of combat.
    const armor = p.stacks.armor;
    if (armor && armor.stats.regen > 0 && p.invuln <= 0 && p.hp > 0 && p.hp < p.maxHp) {
      const before = p.hp;
      p.hp = Math.min(p.maxHp, p.hp + armor.stats.regen * dt);
      // Visible regen feedback: emit a green tick each time ~1 HP is restored.
      this._regenShown = (this._regenShown || 0) + (p.hp - before);
      if (this._regenShown >= 1) {
        const n = Math.floor(this._regenShown);
        this._regenShown -= n;
        this.texts.push(new FloatText(p.x + 6, p.y - 4, `+${n}`, '#34d399', 8));
      }
    }

    this.particles = this.particles.filter((pt) => pt.update(dt));
    this.texts = this.texts.filter((t) => t.update(dt));

    this.comboTimer = Math.max(0, this.comboTimer - dt);
    if (this.comboTimer === 0) this.combo = 0;

    if (this.chorus > 0) {
      this.chorus -= dt;
      if (this.chorus <= 0) {
        this.chorus = 0;
        this.audio.solo = false;
        this.audio.setDrop(false); // bar-quantized breakdown then groove
        this.toast('Chorus fades. Keep the groove.', '#94a3b8', 2);
      }
    }

    if (this.state === 'playing' && this.resonance >= 100 && this.chorus <= 0) {
      this.resonance = 0;
      this.chorus = 9;
      this.chorusCount++;
      this.audio.solo = true;
      this.audio.setDrop(true); // bar-quantized drop
      this.audio.sfx('chorus');
      this.shake = 8;
      this.toast('CHORUS — speed, shield, and skill recovery!', '#fbbf24', 3);
    }

    this.audio.setEnergy(clamp(this.combo / 6 + (this.chorus > 0 ? 0.5 : 0), 0, 1));
    // Resonance build -> bar-quantized drop. As resonance fills, sweep + riser +
    // low-end removal rise; chorus then triggers the drop.
    const buildAmount = this.chorus > 0 ? 0 : clamp((this.resonance - 60) / 40, 0, 1);
    this.audio.setBuild(buildAmount);

    if (this.toastTime > 0) this.toastTime -= dt;
  }

  updateEnd(dt) {
    this.shake = Math.max(0, this.shake - dt * 20);
    this.particles = this.particles.filter((pt) => pt.update(dt));
    this.texts = this.texts.filter((t) => t.update(dt));
    if (this.toastTime > 0) this.toastTime -= dt;
  }

  isOnBeat() {
    const ph = this.audio.beatPhase;
    return ph < 0.16 || ph > 0.84;
  }

  isPerfectBeat() {
    const ph = this.audio.beatPhase;
    return ph < 0.055 || ph > 0.945;
  }

  // Every 4th beat is a downbeat. This is rhythm/visual only; it does NOT
  // multiply damage. Combo and chorus are utility/score, not damage boosts.
  isDownbeat() {
    return (this._autoBeatIndex % 4) === 0;
  }

  playAttack() {
    const p = this.player;
    const w = p.stacks.weapon;
    if (!w) return;
    const st = w.stats;
    // Cadence belongs to the beat, not to a player-triggered cooldown.
    p.attackCd = 0;
    p.attackTimer = 0.16;
    const beat = this.isOnBeat();
    const perfect = this.isDownbeat();
    const color = w.color;
    this.audio.sfx('attack');
    if (beat) this.audio.flourish();

    // BPM is per-run musical identity, but faster songs should not turbo-kill
    // you. One attack per beat is normalized so DPS stays roughly constant.
    const tempoScale = 128 / (this.audio.bpm || 128);
    const damage = Math.round(st.damage * tempoScale);

    // The swing is always a melee arc; stacks add projectiles on top.
    // The arc reaches slightly above the player so jump-swings connect.
    const reach = st.reach;
    const box = {
      x: p.facing > 0 ? p.x + p.w - 2 : p.x - reach + 2,
      y: p.y - 6,
      w: reach,
      h: p.h + 10,
    };
    this.hitBox(box, damage, beat, st.knock, perfect);

    if (st.shots > 0) {
      const shotDmg = Math.round(damage * 0.5);
      const angles = [];
      for (let i = 0; i < st.shots; i++) {
        const off = i - (st.shots - 1) / 2;
        angles.push(off * st.spread);
      }
      // Vertical launch joins the pattern at level 13.
      if (st.vertical) angles.push(-Math.PI / 2, Math.PI / 2);

      // Gentle vertical aim-assist for forward shots (esp. airborne enemies).
      // Keeps single-shot readable before homing unlocks at L9.
      const originX = p.x + p.w / 2 + p.facing * 9;
      const originY = p.y + 10;
      const assist = this.findAimTarget(originX, originY, p.facing);
      const MAX_ASSIST = 0.32; // ~18 degrees
      for (let angle of angles) {
        // Only assist forward (non-vertical) shots.
        if (assist != null && Math.abs(angle) < 0.5) {
          const adjust = Math.max(-MAX_ASSIST, Math.min(MAX_ASSIST, assist - angle));
          angle = angle + adjust;
        }
        const speed = st.speed;
        this.projectiles.push(new Projectile({
          x: originX,
          y: originY,
          vx: p.facing * Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          dmg: shotDmg,
          r: st.r,
          color,
          onBeat: beat,
          perfect,
          hostile: false,
          life: st.homing ? 1.6 : 1.05,
          homing: st.homing,
          pierce: st.pierce,
          knock: st.knock,
        }));
      }
      this.dust(p.x + p.w / 2 + p.facing * 12, p.y + 10, 3 + angles.length, color);
    }

    // Level 7+ blades throw a cutting wave with the swing.
    if (st.wave) {
      this.projectiles.push(new Projectile({
        x: p.x + p.w / 2 + p.facing * 12,
        y: p.y + p.h / 2,
        vx: p.facing * (300 + w.level * 6),
        vy: 0,
        dmg: Math.round(damage * 0.5),
        r: Math.max(6, Math.round(reach * 0.4)),
        color,
        onBeat: beat,
        perfect,
        hostile: false,
        life: 0.65,
        shape: 'wave',
        pierce: 99,
        knock: st.knock,
      }));
    }
    this.dust(p.x + p.w / 2 + p.facing * 10, p.y + 12, 4, color);
  }

  // Find a nearby enemy ahead of `facing` for gentle aim-assist.
  // Returns the target's angle in the local (forward = 0) frame, or null.
  // Airborne enemies are preferred; total cone ~ +/-35 degrees, range ~260px.
  findAimTarget(originX, originY, facing) {
    const CONE = 0.62; // ~35 deg
    const RANGE = 260;
    let best = null;
    let bestScore = Infinity;
    for (const e of this.enemies) {
      if (e.dead) continue;
      const ex = e.x + e.w / 2;
      const ey = e.y + e.h / 2;
      const localX = (ex - originX) * facing;
      const localY = ey - originY;
      if (localX <= 0) continue; // must be in front
      const dist = Math.hypot(localX, localY);
      if (dist > RANGE) continue;
      const angle = Math.atan2(localY, localX);
      if (Math.abs(angle) > CONE) continue;
      const airborne = !e.cfg.ground;
      const score = dist * (airborne ? 0.6 : 1); // prefer airborne
      if (score < bestScore) { bestScore = score; best = angle; }
    }
    return best;
  }

  hitBox(box, dmg, beat, knock, perfect) {
    let any = false;
    for (const e of this.enemies) {
      if (e.dead) continue;
      if (aabb(box, e)) {
        any = true;
        const dir = Math.sign(e.x + e.w / 2 - (this.player.x + this.player.w / 2)) || 1;
        this.hitEnemy(e, dmg, beat, dir, knock, perfect);
      }
    }
    if (any) this.shake = Math.max(this.shake, beat ? 4 : 2);
  }

  hitEnemy(e, base, beat, dir, knock = 80, perfect = false) {
    if (e.dead) return;
    // Rhythm-only: no on-beat, perfect, combo, or chorus DAMAGE multipliers.
    // The beat still drives visuals, combo streak, and resonance. Chorus grants
    // survivability/mobility instead. Nothing explodes purely for being on-beat.
    const dmg = Math.max(1, Math.round(base));
    e.hp -= dmg;
    e.hitFlash = 0.12;
    e.stun = Math.max(e.stun, 0.1);
    e.kb = dir * knock * (beat ? 1.5 : 1);
    e.kbT = 0.16;

    this.texts.push(new FloatText(
      e.x + e.w / 2, e.y - 3,
      String(dmg),
      perfect ? '#7cf5ff' : beat ? '#ffd166' : '#e2e8f0',
      perfect ? 13 : beat ? 11 : 9,
    ));
    if (perfect) {
      this.texts.push(new FloatText(e.x + e.w / 2, e.y - 16, 'DOWNBEAT', '#7cf5ff', 8));
    }
    this.dust(e.x + e.w / 2, e.y + e.h / 2, perfect ? 14 : beat ? 10 : 6, perfect ? '#7cf5ff' : beat ? '#ffd166' : e.cfg.color);
    this.audio.sfx('hit');

    if (beat) {
      this.combo++;
      this.comboTimer = 2.4;
      this.onBeatHits++;
      this.resonance = Math.min(100, this.resonance + (perfect ? 12 : 8));
      if (this.combo >= 3) {
        this.texts.push(new FloatText(this.player.x + 6, this.player.y - 10, `x${this.combo}`, '#ffd166', 10));
      }
    } else {
      this.offBeatHits++;
      this.resonance = Math.min(100, this.resonance + 2);
    }

    if (e.hp <= 0) this.killEnemy(e);
  }

  killEnemy(e) {
    if (e.dead) return;
    e.dead = true;
    this.kills++;
    this.combo++;
    this.comboTimer = 2.2;
    this.resonance = Math.min(100, this.resonance + 6);
    this.dust(e.x + e.w / 2, e.y + e.h / 2, 14, e.cfg.color);
    this.audio.sfx('death');

    if (e.type === 'boss') {
      this.bossDead = true;
      this.shake = 12;
      // Boss surge is guaranteed and grows slowly; ordinary shards are noisy.
      const surge = 12 + Math.floor(this.sector / 2);
      for (const slot of ['weapon', 'armor', 'skill']) this.grantXp(slot, surge, true);
      this.portal = { x: e.x + e.w / 2 - 10, y: GROUND_Y - 46, t: 0 };
      this.toast(`Rift open — all stacks +${surge}. Step through to Sector ${this.sector + 1}`, '#fbbf24', 4);
      this.audio.sfx('chorus');
    } else {
      const tough = e.type === 'brute' || e.type === 'turret' || e.type === 'orbiter';
      // Power-first: higher trash drop rate; tough enemies always drop 3 shards.
      // No per-sector shard-value inflation: horde size scales total XP.
      if (!tough && this.rng() >= 0.75) return;
      const slot = pick(this.rng, ['weapon', 'armor', 'skill']);
      const amount = tough ? 3 : 1;
      this.pickups.push(new Pickup(e.x + e.w / 2 - 6, e.y + e.h / 2 - 6, slot, amount));
    }
  }

  grantXp(slot, amount, quiet = false) {
    const p = this.player;
    const stack = p.stacks[slot];
    if (!stack || amount <= 0) return 0;
    const prevMax = p.maxHp;
    const prevLevel = stack.level;
    const levels = gainXp(stack, amount);
    this.audio.setLayer(slot, stack);

    if (levels > 0) {
      if (slot === 'armor') {
        p.maxHp = 100 + stack.stats.hp;
        p.hp = Math.min(p.maxHp, p.hp + (p.maxHp - prevMax));
      }
      this.shake = Math.max(this.shake, 4 + levels * 2);
      this.dust(p.x + p.w / 2, p.y + p.h / 2, 14 + levels * 4, stack.tierColor);
      this.texts.push(new FloatText(p.x + 6, p.y - 12, `${SLOT_LETTER[slot]} LV ${stack.level}`, stack.tierColor, 12));
      if (!quiet) {
        let extra = '';
        if (slot === 'skill') {
          const unlocked = skillUnlockBetween(prevLevel, stack.level);
          if (unlocked) extra = ` · ${unlocked} unlocked`;
        }
        this.toast(`${SLOT_LETTER[slot]} ${stack.name} — Lv ${stack.level} ${stack.tierName}${extra}`, stack.tierColor, 2.8);
        this.audio.sfx('chorus');
      }
    } else {
      this.texts.push(new FloatText(p.x + 6, p.y - 8, `+${amount} ${SLOT_LETTER[slot]}`, stack.color, 8));
    }
    return levels;
  }

  collect(pk) {
    if (pk.dead) return;
    pk.dead = true;
    const stack = this.player.stacks[pk.slot];
    this.audio.sfx('pickup');
    this.dust(pk.x + 6, pk.y + 6, 8, stack ? stack.color : '#9fb0c9');
    this.grantXp(pk.slot, pk.amount);
  }

  useSkill() {
    const p = this.player;
    const s = p.stacks.skill;
    if (!s || p.skillCd > 0) return;
    const st = s.stats;
    p.skillCd = st.cd;
    this.audio.sfx('pickup');

    const cx = p.x + p.w / 2;
    const cy = p.y + p.h / 2;

    // Nova is the base effect; every skill level makes it wider and harder.
    this.shake = Math.max(this.shake, 5);
    this.dust(cx, cy, 22 + s.level, s.color);
    for (const e of this.enemies) {
      if (e.dead) continue;
      const dx = e.x + e.w / 2 - cx;
      const dy = e.y + e.h / 2 - cy;
      if (dx * dx + dy * dy < st.radius * st.radius) {
        const dir = Math.sign(dx) || 1;
        this.hitEnemy(e, st.power, true, dir, 160);
      }
    }

    if (st.effects.heal) {
      const heal = Math.round(st.power * 0.4);
      p.hp = Math.min(p.maxHp, p.hp + heal);
      this.texts.push(new FloatText(p.x + 6, p.y - 6, `+${heal}`, '#34d399', 10));
      this.dust(p.x + 6, p.y + 10, 14, '#34d399');
    }
    if (st.effects.dash) {
      p.dashTimer = 0.22;
      p.invuln = Math.max(p.invuln, 0.3);
      this.dust(p.x + 6, p.y + 14, 12, s.color);
    }
    if (st.effects.shield) {
      p.shield = 5 + Math.floor(s.level / 3);
      this.dust(p.x + 6, p.y + 10, 16, '#7dd3fc');
    }
    if (st.bolts > 0) {
      const n = st.bolts;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        this.projectiles.push(new Projectile({
          x: cx,
          y: cy,
          vx: Math.cos(a) * (280 + s.level * 6),
          vy: Math.sin(a) * (280 + s.level * 6),
          dmg: Math.round(st.power * 0.5),
          r: 3 + Math.floor(s.level / 5),
          color: s.color,
          onBeat: true,
          perfect: this.isPerfectBeat(),
          hostile: false,
          life: 1.1,
          homing: s.level >= 8 ? 1.4 : 0,
          pierce: s.level >= 9 ? 1 : 0,
          knock: 60,
        }));
      }
      this.dust(cx, cy, 12, s.ring);
    }
    if (st.iframes) p.invuln = Math.max(p.invuln, st.iframes);
  }

  damagePlayer(amount) {
    const p = this.player;
    if (p.invuln > 0 || p.dashTimer > 0 || this.state !== 'playing') return;
    let dmg = Math.max(1, amount - p.def);
    if (p.shield > 0) dmg *= 0.45;
    // Chorus is a survivability window, not a damage boost.
    if (this.chorus > 0) dmg *= 0.8;
    dmg = Math.max(1, Math.round(dmg));
    p.hp -= dmg;
    p.invuln = 0.95;
    this.shake = 6;
    this.combo = 0;
    this.texts.push(new FloatText(p.x + 6, p.y - 4, `-${dmg}`, '#ff6b6b', 10));
    this.audio.sfx('hurt');

    // High-level armor retaliates against whatever is touching you.
    const thorns = p.stacks.armor ? p.stacks.armor.stats.thorns : 0;
    if (thorns > 0) {
      const cx = p.x + p.w / 2;
      const cy = p.y + p.h / 2;
      this.dust(cx, cy, 10, p.stacks.armor.tierColor);
      for (const e of this.enemies) {
        if (e.dead) continue;
        const dx = e.x + e.w / 2 - cx;
        const dy = e.y + e.h / 2 - cy;
        if (dx * dx + dy * dy < 48 * 48) {
          this.hitEnemy(e, thorns, false, Math.sign(dx) || 1, 120);
        }
      }
    }
    if (p.hp <= 0) this.gameOver();
  }

  shootAt(x, y, tx, ty, speed, dmg) {
    const dx = tx - x;
    const dy = ty - y;
    const d = Math.hypot(dx, dy) || 1;
    this.projectiles.push(new Projectile({
      x, y,
      vx: (dx / d) * speed,
      vy: (dy / d) * speed,
      dmg,
      hostile: true,
      color: '#fb7185',
      life: 2.6,
    }));
  }

  dust(x, y, n, color) {
    for (let i = 0; i < n; i++) {
      this.particles.push(new Particle(
        x, y,
        rand(Math.random, -70, 70),
        rand(Math.random, -90, 20),
        rand(Math.random, 0.18, 0.5),
        color,
        Math.random() < 0.3 ? 2 : 1,
        260,
      ));
    }
  }

  toast(text, color, time) {
    this.toastText = text;
    this.toastColor = color || '#e2e8f0';
    this.toastTime = time || 2.4;
  }

  gameOver() {
    if (this.state !== 'playing') return;
    this.state = 'gameover';
    this.audio.solo = false;
    this.audio.stop();
    this.bestSector = Math.max(this.bestSector, this.sector);
    try { localStorage.setItem('riftsong.best', String(this.bestSector)); } catch { /* ignore */ }
    this.computeResult(false);
  }

  victory() {
    if (this.state !== 'playing') return;
    this.state = 'victory';
    this.audio.solo = false;
    this.audio.stop();
    this.computeResult(true);
  }

  computeResult(win) {
    const total = this.onBeatHits + this.offBeatHits;
    const accuracy = total ? this.onBeatHits / total : 0;
    let levels = 0;
    for (const slot of ['weapon', 'armor', 'skill']) {
      if (this.player.stacks[slot]) levels += this.player.stacks[slot].level;
    }
    const score = this.kills * 2
      + Math.round(accuracy * 70)
      + this.chorusCount * 14
      + levels * 8
      + (this.sector - 1) * 30
      + (win ? 45 : 0);
    let grade = 'D';
    if (score >= 360) grade = 'S';
    else if (score >= 260) grade = 'A';
    else if (score >= 170) grade = 'B';
    else if (score >= 100) grade = 'C';
    this.result = {
      win,
      accuracy,
      score,
      grade,
      levels,
      sector: this.sector,
      bestSector: this.bestSector,
    };
  }

  // ---------------------------------------------------------------- render

  render() {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const cam = this.state === 'title' ? (this.time * 18) % (WORLD_W - W) : this.camX;
    this.drawBackground(ctx, cam);

    if (this.state === 'title') {
      this.drawTitle(ctx);
      return;
    }

    const sx = this.shake > 0 ? (Math.random() - 0.5) * this.shake : 0;
    const sy = this.shake > 0 ? (Math.random() - 0.5) * this.shake : 0;
    ctx.save();
    ctx.translate(Math.round(-cam + sx), Math.round(sy));
    this.drawGround(ctx, cam);
    this.drawPlatforms(ctx);
    for (const pk of this.pickups) pk.draw(ctx);
    if (this.portal) this.drawPortal(ctx);
    for (const e of this.enemies) {
      if (!e.dead && e.x > cam - 80 && e.x < cam + W + 80) e.draw(ctx);
    }
    this.player.draw(ctx);
    this.drawMetronome(ctx);
    for (const pr of this.projectiles) pr.draw(ctx);
    for (const pt of this.particles) pt.draw(ctx);
    for (const t of this.texts) t.draw(ctx);
    ctx.restore();

    this.drawHud(ctx);
    if (this.state === 'paused') this.drawPause(ctx);
    if (this.showHelp) this.drawHelp(ctx);
    if (this.state === 'gameover' || this.state === 'victory') this.drawEnd(ctx);
  }

  drawBackground(ctx, cam) {
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#100522');
    sky.addColorStop(0.38, '#2a0b45');
    sky.addColorStop(0.66, '#5a155c');
    sky.addColorStop(0.88, '#b8326f');
    sky.addColorStop(1, '#f26a86');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    for (const s of this.stars) {
      const x = s.x - cam * 0.12;
      if (x < -4 || x > W + 4) continue;
      ctx.globalAlpha = 0.3 + 0.55 * Math.abs(Math.sin(this.time * 1.8 + s.p));
      ctx.fillStyle = s.p > 3.1 ? '#ff9ad8' : '#a9f4ff';
      ctx.fillRect(Math.round(x), Math.round(s.y), s.s, s.s);
    }
    ctx.globalAlpha = 1;

    this.drawSun(ctx);
    this.drawRidge(ctx, this.mountainA, cam * 0.25, '#1d0938', 'rgba(255,94,190,0.22)');
    this.drawRidge(ctx, this.mountainB, cam * 0.5, '#17072d', 'rgba(92,225,230,0.25)');
    this.drawHorizonGrid(ctx, cam);

    ctx.fillStyle = 'rgba(255,122,217,0.2)';
    ctx.fillRect(0, 268, W, 1);
  }

  drawSun(ctx) {
    const cx = W * 0.74;
    const cy = 158;
    const r = 74;

    const glow = ctx.createRadialGradient(cx, cy, 8, cx, cy, r * 1.9);
    glow.addColorStop(0, 'rgba(255,120,190,0.32)');
    glow.addColorStop(0.55, 'rgba(255,110,180,0.12)');
    glow.addColorStop(1, 'rgba(255,110,180,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(cx - r * 2, cy - r * 2, r * 4, r * 4);

    const disc = ctx.createLinearGradient(0, cy - r, 0, cy + r);
    disc.addColorStop(0, '#ffe66d');
    disc.addColorStop(0.42, '#ffb46b');
    disc.addColorStop(0.72, '#ff7a9c');
    disc.addColorStop(1, '#ff4f8f');

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = disc;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    ctx.fillStyle = 'rgba(22,7,38,0.9)';
    for (let i = 0; i < 8; i++) {
      const y = cy + 6 + i * 10;
      ctx.fillRect(cx - r, y, r * 2, 1.5 + i * 1.1);
    }
    ctx.restore();
  }

  drawHorizonGrid(ctx, cam) {
    const horizon = 252;
    const bottom = H;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(92,225,230,0.14)';
    for (let i = 0; i < 8; i++) {
      const t = i / 7;
      const y = horizon + Math.pow(t, 1.7) * (bottom - horizon);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }
    const vpx = W / 2 - (cam * 0.05) % 32;
    for (let i = -14; i <= 14; i++) {
      ctx.beginPath();
      ctx.moveTo(vpx + i * 7, horizon);
      ctx.lineTo(vpx + i * 54, bottom);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255,122,217,0.42)';
    ctx.beginPath();
    ctx.moveTo(0, horizon);
    ctx.lineTo(W, horizon);
    ctx.stroke();
    ctx.restore();
  }

  drawRidge(ctx, pts, offset, color, neon) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(pts[0].x - offset, H);
    for (const p of pts) ctx.lineTo(p.x - offset, p.y);
    ctx.lineTo(pts[pts.length - 1].x - offset, H);
    ctx.closePath();
    ctx.fill();

    if (neon) {
      ctx.strokeStyle = neon;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pts[0].x - offset, pts[0].y);
      for (const p of pts) ctx.lineTo(p.x - offset, p.y);
      ctx.stroke();
    }
  }

  drawGround(ctx, cam) {
    ctx.fillStyle = '#0d0722';
    ctx.fillRect(-20, GROUND_Y, WORLD_W + 40, H - GROUND_Y + 60);
    ctx.fillStyle = '#1b0d37';
    ctx.fillRect(-20, GROUND_Y, WORLD_W + 40, 6);
    ctx.fillStyle = '#2a1745';
    ctx.fillRect(-20, GROUND_Y + 6, WORLD_W + 40, 4);
    ctx.fillStyle = '#ff7ad9';
    ctx.fillRect(-20, GROUND_Y, WORLD_W + 40, 1);
    ctx.fillStyle = '#ffc3eb';
    ctx.fillRect(-20, GROUND_Y, WORLD_W + 40, 1);

    const start = Math.floor(cam / 32) * 32;
    ctx.strokeStyle = 'rgba(92,225,230,0.12)';
    ctx.lineWidth = 1;
    for (let x = start; x < cam + W + 32; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, GROUND_Y + 6);
      ctx.lineTo(x, H);
      ctx.stroke();
    }
    for (let y = GROUND_Y + 14; y < H; y += 14) {
      ctx.beginPath();
      ctx.moveTo(-20, y);
      ctx.lineTo(WORLD_W + 20, y);
      ctx.stroke();
    }
  }

  drawPlatforms(ctx) {
    for (const pf of this.platforms) {
      if (pf.y >= GROUND_Y) continue;
      // 16-bit-style layered terrain: dark outline, lit cap, shaded face, edge rail.
      ctx.fillStyle = '#100820';
      ctx.fillRect(pf.x - 1, pf.y - 1, pf.w + 2, pf.h + 3);
      ctx.fillStyle = '#1a0d33';
      ctx.fillRect(pf.x, pf.y + 1, pf.w, pf.h + 1);
      ctx.fillStyle = '#2a1745';
      ctx.fillRect(pf.x, pf.y + pf.h, pf.w, 2);
      ctx.fillStyle = '#ff7ad9';
      ctx.fillRect(pf.x, pf.y, pf.w, 2);
      ctx.fillStyle = '#ffc3eb';
      ctx.fillRect(pf.x, pf.y, pf.w, 1);
      ctx.fillStyle = 'rgba(92,225,230,0.7)';
      for (let x = pf.x + 3; x < pf.x + pf.w - 2; x += 12) ctx.fillRect(x, pf.y - 1, 3, 1);
      ctx.fillStyle = '#100820';
      for (let x = pf.x + 7; x < pf.x + pf.w - 2; x += 16) ctx.fillRect(x, pf.y + pf.h, 1, 2);
    }
  }

  drawPortal(ctx) {
    const p = this.portal;
    if (!p) return;
    const x = p.x + 10;
    const y = p.y + 10;
    const pulse = 0.55 + 0.45 * Math.sin(p.t * 4.2);
    const glow = ctx.createRadialGradient(x, y, 2, x, y, 32);
    glow.addColorStop(0, `rgba(92,225,230,${0.55 * pulse})`);
    glow.addColorStop(0.55, `rgba(255,122,217,${0.28 * pulse})`);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, 32, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `rgba(92,225,230,${0.5 + 0.5 * pulse})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(x, y, 10 + pulse * 3, 18 + pulse * 4, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = `rgba(255,122,217,${0.35 + 0.4 * pulse})`;
    ctx.beginPath();
    ctx.ellipse(x, y, 5 + pulse * 2, 12 + pulse * 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  drawMetronome(ctx) {
    if (this.state !== 'playing') return;
    const p = this.player;
    const pulse = beatPulse(this.audio.beatPhase);
    const x = p.x + p.w / 2;
    const y = p.y - 12;
    ctx.globalAlpha = 0.35 + 0.55 * pulse;
    ctx.fillStyle = '#5ce1e6';
    ctx.fillRect(Math.round(x) - 2, Math.round(y) - 2 - pulse * 2, 4, 4);
    ctx.globalAlpha = 1;
  }

  drawBar(ctx, x, y, w, h, pct, fill) {
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = fill;
    ctx.fillRect(x + 1, y + 1, Math.max(0, (w - 2) * clamp(pct, 0, 1)), h - 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }

  truncate(str, n) {
    return str.length > n ? `${str.slice(0, n - 1)}…` : str;
  }

  drawHud(ctx) {
    const p = this.player;
    ctx.textBaseline = 'middle';

    // HP
    this.drawBar(ctx, 8, 8, 104, 8, p.hp / p.maxHp, p.hp / p.maxHp < 0.32 ? '#ff4f8f' : '#5ce1e6');
    ctx.font = '7px monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#e6d9ff';
    ctx.fillText(`${Math.max(0, Math.ceil(p.hp))}/${p.maxHp}`, 116, 12.5);

    // Resonance
    this.drawBar(ctx, 8, 19, 104, 5, this.resonance / 100, '#ff7ad9');
    ctx.fillStyle = '#9a7db5';
    ctx.fillText('RES', 116, 22);

    // Combo / chorus
    if (this.combo > 1) {
      ctx.font = 'bold 9px monospace';
      ctx.fillStyle = '#ffd166';
      ctx.fillText(`x${this.combo}`, 8, 33);
      ctx.font = '6px monospace';
      ctx.fillStyle = '#ffb3d9';
      ctx.fillText('STREAK', 26, 33);
      const pct = clamp(this.comboTimer / 2.4, 0, 1);
      ctx.fillStyle = 'rgba(255,209,102,0.5)';
      ctx.fillRect(8, 38, 44 * pct, 2);
    }
    if (this.chorus > 0) {
      const a = 0.55 + 0.3 * beatPulse(this.audio.beatPhase);
      ctx.strokeStyle = `rgba(251,191,36,${a})`;
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, W - 2, H - 2);
      ctx.font = 'bold 8px monospace';
      ctx.fillStyle = '#fbbf24';
      ctx.textAlign = 'right';
      ctx.fillText(`CHORUS ${this.chorus.toFixed(1)}s`, W - 10, 47);
      ctx.textAlign = 'left';
    }

    // Stacks: name, level, XP to next, and the current combat signature.
    const slots = ['weapon', 'armor', 'skill'];
    let y = 8;
    for (const slot of slots) {
      const st = p.stacks[slot];
      if (!st) { y += 17; continue; }

      ctx.fillStyle = st.color;
      ctx.fillRect(W - 196, y, 10, 10);
      ctx.font = 'bold 7px monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#0b1020';
      ctx.fillText(SLOT_LETTER[slot], W - 191, y + 5.5);
      ctx.textAlign = 'left';
      ctx.font = '8px monospace';
      ctx.fillStyle = st.color;
      ctx.fillText(this.truncate(st.name, 15), W - 182, y + 5.5);

      ctx.textAlign = 'right';
      ctx.font = 'bold 7px monospace';
      ctx.fillStyle = st.tierColor;
      ctx.fillText(`L${st.level}`, W - 8, y + 5.5);

      const pct = clamp(st.xp / st.xpNext, 0, 1);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(W - 196, y + 11, 62, 1);
      ctx.fillStyle = st.tierColor;
      ctx.fillRect(W - 196, y + 11, 62 * pct, 1);

      let tag;
      if (slot === 'weapon') {
        const ws = st.stats;
        const bits = [ws.shots > 0 ? `${ws.shots} SHOT` : 'MELEE'];
        if (ws.homing) bits.push('SEEK');
        if (ws.vertical) bits.push('VERT');
        tag = bits.join(' ');
      } else if (slot === 'armor') {
        tag = `${st.stats.hp} HP${st.stats.regen ? ` +${st.stats.regen}/s` : ''}`;
      } else {
        tag = skillTags(st.stats);
      }
      ctx.font = '6px monospace';
      ctx.fillStyle = '#64748b';
      ctx.fillText(tag, W - 8, y + 11);

      if (slot === 'skill') {
        if (p.skillCd > 0) {
          const cdPct = clamp(p.skillCd / st.stats.cd, 0, 1);
          ctx.fillStyle = 'rgba(226,232,240,0.85)';
          ctx.fillRect(W - 196, y + 11, 62 * cdPct, 1);
        } else {
          // Skill ready cue.
          const pulse = 0.55 + 0.45 * Math.abs(Math.sin(this.time * 3));
          ctx.font = 'bold 6px monospace';
          ctx.textAlign = 'left';
          ctx.fillStyle = `rgba(52,211,153,${pulse})`;
          ctx.fillText('K READY', W - 134, y + 11);
        }
      }
      y += 17;
    }

    // Beat dots + chord
    const beat = this.audio.beat;
    const bi = Math.floor(beat) % 4;
    const ph = beat - Math.floor(beat);
    const cx = W / 2 - 27;
    for (let i = 0; i < 4; i++) {
      const on = i === bi;
      const r = on ? 3.6 - ph * 1.8 : 2.4;
      ctx.beginPath();
      ctx.arc(cx + i * 18, 15, Math.max(0.8, r), 0, Math.PI * 2);
      ctx.fillStyle = on ? '#ff7ad9' : '#3b2a55';
      ctx.fill();
    }
    const chord = barChord(Math.floor(Math.max(0, beat) / 4));
    ctx.font = '7px monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#b794f6';
    const info = progressionInfo(Math.floor(Math.max(0, this.audio.beat) / 4));
    ctx.fillText(
      `SECTOR ${this.sector} · ${info.styleLabel} · ${KEY_LABEL} · ${this.audio.bpm} BPM · ${chord.name} · bar ${info.barInForm}/${info.formLength}`,
      W / 2, 28,
    );
    ctx.font = '6px monospace';
    ctx.fillStyle = '#8f6bb3';
    ctx.fillText(progressionLabel(), W / 2, 37);

    // Boss bar
    const boss = this.enemies.find((e) => e.type === 'boss' && !e.dead);
    if (boss && boss.x < this.camX + W) {
      const bw = 260;
      const bx = (W - bw) / 2;
      const by = H - 20;
      this.drawBar(ctx, bx, by, bw, 7, boss.hp / boss.maxHp, '#ff4f8f');
      ctx.font = '7px monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffb3d9';
      ctx.fillText(`THE RIFT WARDEN · SECTOR ${this.sector}`, W / 2, by - 5);
    }

    // Toast
    if (this.toastTime > 0) {
      const a = clamp(this.toastTime, 0, 1);
      ctx.globalAlpha = a;
      ctx.font = 'bold 9px monospace';
      ctx.textAlign = 'center';
      const tw = ctx.measureText(this.toastText).width + 20;
      const ty = H - 44;
      ctx.fillStyle = 'rgba(6,10,20,0.82)';
      ctx.fillRect(W / 2 - tw / 2, ty - 8, tw, 16);
      ctx.strokeStyle = hexA(this.toastColor, 0.5);
      ctx.strokeRect(W / 2 - tw / 2 + 0.5, ty - 7.5, tw - 1, 15);
      ctx.fillStyle = this.toastColor;
      ctx.fillText(this.toastText, W / 2, ty + 0.5);
      ctx.globalAlpha = 1;
    }

    // Quiet control reminder for the in-game view.
    ctx.font = '6px monospace';
    ctx.fillStyle = '#5b3f7a';
    ctx.textAlign = 'left';
    ctx.fillText('SPACE x2 double jump · P pause · M mute · H help', 8, H - 8);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  drawPause(ctx) {
    ctx.fillStyle = 'rgba(4,8,16,0.7)';
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 22px monospace';
    ctx.fillStyle = '#5ce1e6';
    ctx.fillText('PAUSED', W / 2, 150);
    ctx.font = '9px monospace';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('the band plays on', W / 2, 172);
    ctx.fillText('P / ESC to resume · H help', W / 2, 196);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  // In-game help: controls + plain-language explanation of skill & HP recovery.
  drawHelp(ctx) {
    ctx.fillStyle = 'rgba(4,8,16,0.82)';
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 14px monospace';
    ctx.fillStyle = '#5ce1e6';
    ctx.fillText('HELP', W / 2, 34);
    ctx.font = '7px monospace';
    ctx.fillStyle = '#e6d9ff';
    const cx = W / 2;
    let y = 58;
    const line = (t, color) => { ctx.fillStyle = color || '#e6d9ff'; ctx.fillText(t, cx, y); y += 13; };

    line('CONTROLS', '#ffd166');
    line('A / D or arrows  move    W / SPACE  jump    SPACE x2  double-jump', '#9fb0c9');
    line('K  skill    P / ESC  pause    M  mute    H  toggle help', '#9fb0c9');
    y += 4;
    line('ATTACK', '#ffd166');
    line('Strikes are automatic: once every beat. On-beat is visual only — no damage bonus.', '#9fb0c9');
    line('Chorus (100 resonance): +20% speed, 20% damage reduction, 2x skill recovery.', '#9fb0c9');
    y += 4;
    line('SKILL (K)', '#ffd166');
    const s = this.player.stacks.skill;
    if (s) {
      const st = s.stats;
      line(`Nova hits nearby enemies for ${st.power}. Radius ${st.radius}. Cooldown ${st.cd}s.`, '#9fb0c9');
      if (st.effects.heal) line(`Heal: restores ${Math.round(st.power * 0.4)} HP on cast.`, '#9fb0c9');
      if (st.effects.dash) line('Dash: quick forward burst with brief invulnerability.', '#9fb0c9');
      if (st.effects.shield) line(`Shield: next hits reduced (5 + ${Math.floor(s.level / 3)} shield).`, '#9fb0c9');
      if (st.bolts > 0) line(`Bolts: ${st.bolts} radial shots for ${Math.round(st.power * 0.5)}.`, '#9fb0c9');
      if (st.iframes > 0) line(`Invulnerability: ${st.iframes}s after casting.`, '#9fb0c9');
      line('(Unlocks: heal L2, dash L3, shield L5, bolts L7, iframes L8.)', '#64748b');
    }
    y += 4;
    line('HP RECOVERY', '#ffd166');
    const a = this.player.stacks.armor;
    const regen = a && a.stats.regen ? `+${a.stats.regen}/s` : 'not yet (armor L3+)';
    line(`Armor regen: ${regen} out of combat. `, '#9fb0c9');
    line('Skill heal restores HP on cast. New sector: +20% max HP.', '#9fb0c9');
    line('Armor L7+ thorns reflects damage. HUD shows +X/s regen.', '#9fb0c9');
    y += 6;
    line('press H to close', '#64748b');

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  drawTitle(ctx) {
    ctx.fillStyle = 'rgba(12,4,28,0.48)';
    ctx.fillRect(0, 0, W, H);

    const cx = W / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Chrome sunset logotype.
    const chrome = ctx.createLinearGradient(0, 86, 0, 136);
    chrome.addColorStop(0, '#ffffff');
    chrome.addColorStop(0.38, '#a9f4ff');
    chrome.addColorStop(0.56, '#ff9ad8');
    chrome.addColorStop(1, '#7b4dff');
    ctx.font = 'bold 44px monospace';
    ctx.fillStyle = '#2a0b45';
    ctx.fillText('RIFTSONG', cx + 3, 115);
    ctx.save();
    ctx.shadowColor = 'rgba(255,90,190,0.85)';
    ctx.shadowBlur = 18;
    ctx.fillStyle = chrome;
    ctx.fillText('RIFTSONG', cx, 112);
    ctx.restore();
    ctx.globalAlpha = 0.2;
    ctx.fillStyle = '#ff9ad8';
    ctx.fillText('RIFTSONG', cx, 126);
    ctx.globalAlpha = 1;

    ctx.font = '10px monospace';
    ctx.fillStyle = '#8be9fd';
    ctx.fillText('three stacks · one living score', cx, 140);

    ctx.font = '9px monospace';
    ctx.fillStyle = '#e6d9ff';
    ctx.fillText('A / D  move        W / SPACE  jump  ·  double jump in air', cx, 184);
    ctx.fillText('auto strike on every beat · K  skill · P  pause', cx, 199);
    ctx.fillStyle = '#b794f6';
    ctx.fillText('land hits on the beat. collect shards. level W / A / S.', cx, 219);
    ctx.fillStyle = '#ff9ad8';
    ctx.fillText('every level adds shots, defense, skills — and rewrites the song.', cx, 234);

    ctx.font = 'bold 11px monospace';
    ctx.fillStyle = Math.sin(this.time * 4) > 0 ? '#ffe66d' : '#8be9fd';
    ctx.fillText('CLICK  or  PRESS ENTER  to drop in', cx, 262);

    ctx.font = '8px monospace';
    ctx.fillStyle = '#7a5a99';
    ctx.fillText(`F# MINOR · ${this.audio.bpm} BPM · BEST SECTOR ${this.bestSector} · MUSIC SEED ${this.musicSeed.toString(16).toUpperCase().padStart(8, '0')}`, cx, 288);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  drawEnd(ctx) {
    const win = this.state === 'victory';
    const res = this.result || {
      accuracy: 0, score: 0, grade: 'D', levels: 0,
      sector: this.sector, bestSector: this.bestSector,
    };
    ctx.fillStyle = 'rgba(4,8,16,0.8)';
    ctx.fillRect(0, 0, W, H);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 22px monospace';
    ctx.fillStyle = win ? '#ffe66d' : '#ff9ad8';
    ctx.fillText(win ? 'THE FINAL CHORUS' : 'SET ENDED', W / 2, 58);

    ctx.font = '9px monospace';
    ctx.fillStyle = '#b794f6';
    ctx.fillText(
      win ? 'The rift falls silent. Your mix survives.' : 'The rift keeps its next sector. Your mix left a mark.',
      W / 2, 80,
    );

    ctx.font = 'bold 64px monospace';
    ctx.fillStyle = win ? '#ffe66d' : '#e6d9ff';
    ctx.fillText(res.grade, W / 2, 138);
    ctx.font = '8px monospace';
    ctx.fillStyle = '#7a5a99';
    ctx.fillText('GRADE', W / 2, 176);

    ctx.textAlign = 'left';
    ctx.font = '9px monospace';
    const stats = [
      `Enemies dropped   ${this.kills}`,
      `On-beat accuracy  ${Math.round(res.accuracy * 100)}%`,
      `Choruses          ${this.chorusCount}`,
      `Sector reached    ${res.sector}`,
      `Best sector       ${res.bestSector}`,
      `Stack levels      ${res.levels}`,
      `Mix score         ${res.score}`,
    ];
    ctx.fillStyle = '#e6d9ff';
    stats.forEach((line, i) => ctx.fillText(line, 142, 200 + i * 15));

    const slots = ['weapon', 'armor', 'skill'];
    slots.forEach((slot, i) => {
      const st = this.player.stacks[slot];
      if (!st) return;
      ctx.fillStyle = st.tierColor;
      ctx.font = '8px monospace';
      ctx.fillText(`${SLOT_LETTER[slot]}  ${this.truncate(st.name, 10)}  Lv ${st.level}`, 350, 202 + i * 16);
    });

    ctx.textAlign = 'center';
    ctx.font = 'bold 10px monospace';
    ctx.fillStyle = Math.sin(this.time * 4) > 0 ? '#ffe66d' : '#8be9fd';
    ctx.fillText('PRESS R  to run it back', W / 2, 324);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }
}
