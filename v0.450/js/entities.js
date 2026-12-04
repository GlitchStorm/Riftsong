// World entities. Kept deliberately simple: one-way platforms, archetype-based
// enemies, and 16-bit-style pixel rendering with shading and pixel-perfect edges.

import { clamp } from './rng.js';
import { STACK_COLORS, SLOT_LETTER } from './items.js';

export const GROUND_Y = 296;
export const WORLD_W = 3400;

const PAL = {
  skin: '#f0d2b4',
  skinShade: '#c99b78',
  cloth: '#3d235f',
  visor: '#5ce1e6',
  outline: '#140722',
};

export class Player {
  constructor(game) {
    this.game = game;
    this.reset();
  }

  reset() {
    this.x = 90;
    this.y = GROUND_Y - 22;
    this.w = 12;
    this.h = 22;
    this.vx = 0;
    this.vy = 0;
    this.onGround = false;
    this.facing = 1;
    this.maxHp = 100;
    this.hp = 100;
    this.invuln = 0;
    this.attackCd = 0;
    this.attackTimer = 0;
    this.skillCd = 0;
    this.shield = 0;
    this.dashTimer = 0;
    this.coyote = 0;
    this.jumpBuffer = 0;
    this.maxAirJumps = 1;
    this.airJumps = this.maxAirJumps;
    this.doubleJumpTimer = 0;
    this.anim = 0;
    this.stacks = { weapon: null, armor: null, skill: null };
  }

  get def() {
    return this.stacks.armor ? this.stacks.armor.stats.def : 0;
  }

  update(dt, game, input) {
    // Chorus: +20% move speed. (No damage bonus; see game.js damagePlayer.)
    const speed = 150 * (game.chorus > 0 ? 1.2 : 1);
    const accel = 1500;
    const friction = 2000;

    if (this.dashTimer > 0) {
      this.dashTimer -= dt;
      this.vx = this.facing * 430;
      this.vy = 0;
    } else {
      if (input.left) this.vx -= accel * dt;
      if (input.right) this.vx += accel * dt;
      if (!input.left && !input.right) {
        const f = Math.min(Math.abs(this.vx), friction * dt);
        this.vx -= Math.sign(this.vx) * f;
      }
      this.vx = clamp(this.vx, -speed, speed);
      this.vy += 1500 * dt;
    }

    if (input.left) this.facing = -1;
    if (input.right) this.facing = 1;

    if (input.jump) this.jumpBuffer = 0.12;
    this.jumpBuffer = Math.max(0, this.jumpBuffer - dt);
    this.coyote = this.onGround ? 0.1 : Math.max(0, this.coyote - dt);

    if (this.jumpBuffer > 0) {
      if (this.onGround || this.coyote > 0) {
        this.vy = -480;
        this.onGround = false;
        this.coyote = 0;
        this.jumpBuffer = 0;
        this.airJumps = this.maxAirJumps;
        game.audio.sfx('jump');
        game.dust(this.x + this.w / 2, this.y + this.h, 6, '#7dd3fc');
      } else if (this.airJumps > 0) {
        this.airJumps--;
        this.vy = -420;
        this.jumpBuffer = 0;
        this.doubleJumpTimer = 0.22;
        game.audio.sfx('jump');
        game.dust(this.x + this.w / 2, this.y + this.h, 10, '#5ce1e6');
      }
    }

    this.x += this.vx * dt;
    this.x = clamp(this.x, 2, WORLD_W - this.w - 2);

    const prevBottom = this.y + this.h;
    this.y += this.vy * dt;
    this.onGround = false;
    for (const p of game.platforms) {
      const overlapX = this.x + this.w > p.x + 1 && this.x < p.x + p.w - 1;
      if (!overlapX) continue;
      if (this.vy >= 0 && prevBottom <= p.y + 2 && this.y + this.h >= p.y) {
        this.y = p.y - this.h;
        this.vy = 0;
        this.onGround = true;
        this.airJumps = this.maxAirJumps;
      }
    }
    if (this.y + this.h > GROUND_Y + 60) {
      this.y = GROUND_Y - this.h;
      this.vy = 0;
      this.onGround = true;
      this.airJumps = this.maxAirJumps;
    }

    this.attackCd = Math.max(0, this.attackCd - dt);
    this.attackTimer = Math.max(0, this.attackTimer - dt);
    // Chorus recovers skill cooldown 2x faster.
    this.skillCd = Math.max(0, this.skillCd - dt * (game.chorus > 0 ? 2 : 1));
    this.invuln = Math.max(0, this.invuln - dt);
    this.shield = Math.max(0, this.shield - dt);
    this.doubleJumpTimer = Math.max(0, this.doubleJumpTimer - dt);
    this.anim += dt * (Math.abs(this.vx) > 8 ? 10 : 3);
  }

  draw(ctx) {
    const x = Math.round(this.x);
    const y = Math.round(this.y);
    const armor = this.stacks.armor;
    const weapon = this.stacks.weapon;
    const body = armor ? armor.color : PAL.cloth;
    const blink = this.invuln > 0 && Math.floor(this.invuln * 24) % 2 === 0;

    if (blink) return;

    // shadow
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(x + 1, GROUND_Y - 2, 10, 2);

    // Armor grows a visible ward as it levels.
    if (armor && armor.level >= 3) {
      const a = 0.14 + 0.1 * Math.sin(this.anim * 0.7);
      ctx.strokeStyle = hexA(armor.tierColor, a);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(x + 6, y + 11, 12 + Math.min(5, armor.level * 0.5), 14 + Math.min(6, armor.level * 0.6), 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // double-jump burst ring
    if (this.doubleJumpTimer > 0) {
      const t = 1 - this.doubleJumpTimer / 0.22;
      ctx.strokeStyle = `rgba(92,225,230,${1 - t})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(x + 6, y + this.h, 7 + t * 8, 2.5 + t * 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // scarf trails behind the facing direction
    const scarfColor = armor ? armor.color : '#f472b6';
    ctx.fillStyle = scarfColor;
    const trail = clamp(Math.abs(this.vx) / 40, 0, 3);
    ctx.fillRect(x - this.facing * (3 + trail), y + 3, 4 + trail, 2);
    ctx.fillRect(x - this.facing * (6 + trail), y + 5, 3 + trail, 2);

    // legs
    const stride = this.onGround && Math.abs(this.vx) > 8 ? Math.sin(this.anim) * 2 : 0;
    ctx.fillStyle = '#180b2e';
    ctx.fillRect(x + 2, y + 16, 3, 6 + stride);
    ctx.fillRect(x + 7, y + 16, 3, 6 - stride);
    ctx.fillStyle = '#30203f';
    ctx.fillRect(x + 2, y + 19 + stride, 3, 3);
    ctx.fillRect(x + 7, y + 19 - stride, 3, 3);

    // torso: flat 16-bit color plus separate highlight / shadow bands
    ctx.fillStyle = body;
    ctx.fillRect(x + 1, y + 7, 10, 9);
    ctx.fillStyle = 'rgba(255,255,255,0.20)';
    ctx.fillRect(x + 1, y + 7, 10, 2);
    ctx.fillStyle = 'rgba(0,0,0,0.24)';
    ctx.fillRect(x + 7, y + 9, 4, 7);
    ctx.fillRect(x + 1, y + 14, 10, 2);
    ctx.fillStyle = PAL.outline;
    ctx.fillRect(x + 4, y + 7, 4, 1);

    // head
    ctx.fillStyle = PAL.skin;
    ctx.fillRect(x + 1, y, 10, 8);
    ctx.fillStyle = PAL.skinShade;
    ctx.fillRect(x + 1, y + 5, 10, 3);
    ctx.fillStyle = '#0b1020';
    ctx.fillRect(x + 2, y - 1, 8, 2);
    // visor
    const visor = weapon ? weapon.color : PAL.visor;
    ctx.fillStyle = visor;
    ctx.fillRect(this.facing > 0 ? x + 5 : x + 1, y + 3, 6, 2);

    // Dark edge keeps the richer sprite readable on every background.
    ctx.strokeStyle = PAL.outline;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 1.5, y + 0.5, 9, 21);

    // shield bubble
    if (this.shield > 0) {
      ctx.strokeStyle = 'rgba(120,220,255,0.75)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(x + 6, y + 11, 15, 0, Math.PI * 2);
      ctx.stroke();
    }

    // melee swing arc
    const w = weapon;
    if (this.attackTimer > 0) {
      const t = clamp(this.attackTimer / 0.16, 0, 1);
      ctx.globalAlpha = 0.25 + t * 0.65;
      ctx.strokeStyle = w ? w.color : '#e2e8f0';
      ctx.lineWidth = 1 + Math.min(2, (w ? w.level : 1) * 0.25);
      ctx.beginPath();
      const start = this.facing > 0 ? -0.9 : Math.PI - 0.9;
      const end = this.facing > 0 ? 0.9 : Math.PI + 0.9;
      ctx.arc(x + 6, y + 11, 12 + Math.min(8, (w ? w.level : 1) * 0.8), start, end);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Orbiting motes show weapon stack growth.
    if (w && w.level >= 3) {
      const n = Math.min(3, Math.floor((w.level - 1) / 2));
      for (let i = 0; i < n; i++) {
        const a = this.anim * 0.55 + (i * Math.PI * 2) / n;
        const mx = x + 6 + Math.cos(a) * 15;
        const my = y + 11 + Math.sin(a) * 10;
        ctx.fillStyle = w.tierColor;
        ctx.fillRect(Math.round(mx), Math.round(my), 2, 2);
      }
    }

    // held weapon
    const wx = this.facing > 0 ? x + 12 : x - 5;
    const swing = this.attackTimer > 0 ? 4 : 1;
    ctx.fillStyle = w ? w.color : '#b794f6';
    ctx.fillRect(wx, y + 8 + swing, 5, 2);
    if (w) {
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      ctx.fillRect(this.facing > 0 ? wx + 3 : wx, y + 8 + swing, 2, 2);
      if (this.attackTimer > 0 && w.stats.shots > 0) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(this.facing > 0 ? wx + 5 : wx - 2, y + 8 + swing, 2, 2);
      }
    }
  }
}

export const ENEMY_TYPES = {
  crawler: { w: 16, h: 10, hp: 26, speed: 46, contact: 8, color: '#ff6b9d', dark: '#7a1b45', ground: true },
  flyer: { w: 14, h: 10, hp: 20, speed: 58, contact: 6, color: '#b388ff', dark: '#3d1a78', ground: false },
  brute: { w: 22, h: 24, hp: 95, speed: 26, contact: 16, color: '#ff9f45', dark: '#7a2b12', ground: true },
  spitter: { w: 16, h: 16, hp: 34, speed: 0, contact: 8, color: '#5cf2c2', dark: '#0f4d3f', ground: false, range: 300 },
  charger: { w: 20, h: 16, hp: 46, speed: 58, contact: 13, color: '#ffe66d', dark: '#7a5c12', ground: true },
  orbiter: { w: 16, h: 16, hp: 38, speed: 80, contact: 8, color: '#ffe66d', dark: '#6b4c12', ground: false, range: 360 },
  turret: { w: 18, h: 18, hp: 56, speed: 0, contact: 10, color: '#7cf5ff', dark: '#0d5b66', ground: true, range: 360 },
  boss: { w: 44, h: 44, hp: 340, speed: 20, contact: 22, color: '#ff4f9a', dark: '#6e0b45', ground: false },
};

export class Enemy {
  constructor(game, type, x, y, opts = {}) {
    const cfg = ENEMY_TYPES[type];
    const hpScale = opts.hp == null ? 1 : opts.hp;
    const dmgScale = opts.dmg == null ? 1 : opts.dmg;
    const speedScale = opts.speed == null ? 1 : opts.speed;
    this.game = game;
    this.type = type;
    this.cfg = cfg;
    this.w = cfg.w;
    this.h = cfg.h;
    this.x = x;
    this.y = y;
    this.baseY = y;
    this.hp = Math.max(1, Math.round(cfg.hp * hpScale));
    this.maxHp = this.hp;
    this.contact = Math.max(1, Math.round(cfg.contact * dmgScale));
    this.speed = cfg.speed * speedScale;
    this.shotSpeed = 140 * Math.min(1.55, speedScale);
    this.sector = Math.max(1, Math.floor(game.sector) || 1);
    this.vx = 0;
    this.vy = 0;
    this.t = Math.random() * 10;
    this.dir = -1;
    this.dead = false;
    this.hitFlash = 0;
    this.stun = 0;
    this.kb = 0;
    this.kbT = 0;
    this.contactCd = 0;
    this.shootCd = 1 + Math.random() * 1.5;
    this.phase = 0;
    this.spawnedAdds = 0;
    this.charge = 0;
    this._fireQueued = false;
    this.mode = 'chase';
    this.modeT = 0;
    this.dashCd = 0.8 + Math.random() * 0.6;
    this.dashDir = 1;
    this.orbit = Math.random() * Math.PI * 2;
    this.orbitDir = Math.random() < 0.5 ? -1 : 1;
  }

  update(dt, game) {
    this.t += dt;
    this.hitFlash = Math.max(0, this.hitFlash - dt);
    this.stun = Math.max(0, this.stun - dt);
    this.contactCd = Math.max(0, this.contactCd - dt);
    const p = game.player;
    const dx = p.x - this.x;
    const dist = Math.abs(dx);

    if (this.kbT > 0) {
      this.kbT -= dt;
      this.x += this.kb * dt;
      this.x = clamp(this.x, 0, WORLD_W - this.w);
    } else if (this.stun <= 0) {
      if (this.type === 'crawler' || this.type === 'brute') {
        if (dist < 460) {
          this.dir = Math.sign(dx) || 1;
          this.x += this.dir * this.speed * dt;
        }
        this.y = GROUND_Y - this.h;
      } else if (this.type === 'flyer') {
        if (dist < 420) {
          this.dir = Math.sign(dx) || 1;
          this.x += this.dir * this.speed * dt;
        }
        // Chase vertically but hold a flat hover near the player's shot line,
        // with only a tiny bob, so ground shots stay connected.
        const targetY = p.y + p.h / 2 - this.h / 2;
        this.baseY += (targetY - this.baseY) * Math.min(1, dt * 3.2);
        // Cap hover so it can't float out of reach above the player.
        this.baseY = clamp(this.baseY, 48, GROUND_Y - this.h - 22);
        this.y = this.baseY + Math.sin(this.t * 3.2) * 2;
      } else if (this.type === 'charger') {
        this.y = GROUND_Y - this.h;
        this.dashCd -= dt;
        if (this.mode === 'dash') {
          this.x += this.dashDir * this.speed * 5.4 * dt;
          this.modeT -= dt;
          if (this.modeT <= 0) {
            this.mode = 'chase';
            this.dashCd = Math.max(0.6, 1.5 - this.sector * 0.05);
          }
        } else if (this.mode === 'windup') {
          this.modeT -= dt;
          if (this.modeT <= 0) {
            this.mode = 'dash';
            this.modeT = 0.4;
          }
        } else {
          if (dist < 430) {
            this.dir = Math.sign(dx) || 1;
            this.x += this.dir * this.speed * dt;
          }
          if (dist < 270 && this.dashCd <= 0) {
            this.mode = 'windup';
            this.modeT = 0.48;
            this.dashDir = this.dir = Math.sign(dx) || 1;
          }
        }
      } else if (this.type === 'orbiter') {
        this.orbit += dt * this.orbitDir * (1.15 + this.sector * 0.04);
        const radius = 118 + Math.sin(this.t * 0.8) * 26;
        const tx = p.x + p.w / 2 + Math.cos(this.orbit) * radius;
        // Smaller vertical swing so shots stay on the player's shot line.
        const ty = p.y + p.h / 2 - 8 + Math.sin(this.orbit) * 44;
        const follow = Math.min(1, dt * 3.4);
        this.x += (tx - this.x) * follow;
        this.y += (ty - this.y) * follow;
        this.dir = Math.sign(p.x - this.x) || 1;
        this.shootCd -= dt;
        // Hold fire while nearly directly overhead; aim down at a readable moment.
        const directlyAbove = Math.abs((this.x + this.w / 2) - (p.x + p.w / 2)) < 16
          && (this.y + this.h / 2) < (p.y + p.h / 2 - 4);
        if (this.shootCd <= 0 && dist < this.cfg.range && !directlyAbove) {
          this.shootCd = Math.max(1.2, 2.6 - this.sector * 0.08);
          game.shootAt(
            this.x + this.w / 2,
            this.y + this.h / 2,
            p.x + p.w / 2,
            p.y + p.h / 2,
            this.shotSpeed * 0.85,
            this.contact,
          );
        }
      } else if (this.type === 'turret') {
        this.y = GROUND_Y - this.h;
        this.dir = Math.sign(dx) || 1;
        this.shootCd -= dt;
        if (this.shootCd <= 0 && dist < this.cfg.range) {
          this.shootCd = Math.max(1.5, 2.8 - this.sector * 0.09);
          const base = Math.atan2(p.y + p.h / 2 - (this.y + this.h / 2), p.x + p.w / 2 - (this.x + this.w / 2));
          for (const spread of [-0.2, 0, 0.2]) {
            const tx = this.x + this.w / 2 + Math.cos(base + spread) * 120;
            const ty = this.y + this.h / 2 + Math.sin(base + spread) * 120;
            game.shootAt(this.x + this.w / 2, this.y + this.h / 2, tx, ty, this.shotSpeed * 0.8, this.contact);
          }
        }
      } else if (this.type === 'spitter') {
        this.y = this.baseY + Math.sin(this.t * 1.6) * 6;
        if (dist < this.cfg.range) {
          this.dir = Math.sign(dx) || 1;
          this.shootCd -= dt;
          if (this.shootCd <= 0) {
            this.shootCd = Math.max(1.1, 2.2 - this.sector * 0.08);
            game.shootAt(this.x + this.w / 2, this.y + this.h / 2, p.x + p.w / 2, p.y + p.h / 2, this.shotSpeed, this.contact);
          }
        }
      } else if (this.type === 'boss') {
        this.dir = Math.sign(dx) || 1;
        // Flatter hover on a stable band tied to the player's standing shot line.
        const targetBase = (p.y + p.h / 2) - this.h / 2;
        this.baseY += (targetBase - this.baseY) * Math.min(1, dt * 2.2);
        this.baseY = clamp(this.baseY, 60, GROUND_Y - this.h - 24);
        this.y = this.baseY + Math.sin(this.t * 1.3) * 2.5;
        const CHARGE = 0.5; // readable aim window
        if (this.charge > 0) {
          // Pause horizontal drift while winding up so alignment is predictable.
          this.charge -= dt;
          if (this.charge <= 0 && this._fireQueued) {
            this.charge = 0;
            this._fireQueued = false;
            const half = Math.min(3, 1 + Math.floor((this.sector - 1) / 3));
            for (let i = -half; i <= half; i++) {
              game.shootAt(
                this.x + this.w / 2,
                this.y + this.h / 2,
                p.x + p.w / 2 + i * 74,
                p.y + p.h / 2,
                this.shotSpeed,
                this.contact,
              );
            }
            game.audio.sfx('boss');
          }
        } else {
          this.x += this.dir * this.speed * dt;
          this.x = clamp(this.x, 2880, WORLD_W - this.w - 20);
          if (dist < 240) {
            this.shootCd -= dt;
            if (this.shootCd <= 0) {
              this.shootCd = Math.max(1.1, 2.4 - this.sector * 0.09);
              this.charge = CHARGE;
              this._fireQueued = true;
            }
          }
        }
        const ratio = this.hp / this.maxHp;
        if ((ratio < 0.66 && this.spawnedAdds < 1) || (ratio < 0.33 && this.spawnedAdds < 2)) {
          this.spawnedAdds++;
          game.spawnEnemy('crawler', this.x - 40, GROUND_Y - 10);
          game.spawnEnemy('crawler', this.x + 40, GROUND_Y - 10);
          if (this.sector >= 3) game.spawnEnemy('flyer', this.x, this.y - 24);
          if (this.sector >= 5) game.spawnEnemy('orbiter', this.x - 60, this.y - 40);
          if (this.sector >= 6) game.spawnEnemy('turret', this.x + 70, GROUND_Y - 18);
        }
      }
    }

    this.x = clamp(this.x, 0, WORLD_W - this.w);
    if (this.type === 'orbiter') this.y = clamp(this.y, 28, GROUND_Y - this.h - 20);

    // Contact damage
    if (
      this.contactCd <= 0 &&
      p.x + p.w > this.x &&
      p.x < this.x + this.w &&
      p.y + p.h > this.y &&
      p.y < this.y + this.h
    ) {
      this.contactCd = 0.8;
      game.damagePlayer(this.contact);
    }
  }

  draw(ctx) {
    const x = Math.round(this.x);
    const y = Math.round(this.y);
    const flash = this.hitFlash > 0;
    const c = flash ? '#ffffff' : this.cfg.color;
    const d = flash ? '#ffffff' : this.cfg.dark;

    if (this.type === 'crawler') {
      ctx.fillStyle = d;
      ctx.fillRect(x + 1, y + 4, 14, 6);
      ctx.fillStyle = c;
      ctx.fillRect(x + 2, y + 2, 12, 6);
      ctx.fillStyle = '#0b1020';
      ctx.fillRect(x + 4, y + 4, 2, 2);
      ctx.fillRect(x + 10, y + 4, 2, 2);
      const leg = Math.sin(this.t * 12) > 0 ? 2 : 0;
      ctx.fillStyle = d;
      ctx.fillRect(x + 1, y + 9, 3, 1 + leg);
      ctx.fillRect(x + 12, y + 9, 3, 1 + (2 - leg));
    } else if (this.type === 'flyer') {
      const flap = Math.sin(this.t * 14) * 3;
      ctx.fillStyle = hexA(c, 0.13);
      ctx.fillRect(x - this.dir * 12, y + 3, 12, 6);
      ctx.fillStyle = d;
      ctx.fillRect(x - 2, y + 3 - flap, 5, 3);
      ctx.fillRect(x + 11, y + 3 - flap, 5, 3);
      ctx.fillStyle = c;
      ctx.fillRect(x + 2, y + 2, 10, 7);
      ctx.fillStyle = '#0b1020';
      ctx.fillRect(x + 4, y + 4, 2, 2);
      ctx.fillRect(x + 8, y + 4, 2, 2);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x + 6, y + 8, 2, 1);
    } else if (this.type === 'charger') {
      const wind = this.mode === 'windup';
      const dash = this.mode === 'dash';
      if (wind) {
        const glow = 0.25 + 0.25 * Math.sin(this.t * 34);
        ctx.strokeStyle = `rgba(255,230,109,${glow})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(x + 10, y + 9, 16, 12, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (dash) {
        ctx.fillStyle = hexA(c, 0.25);
        ctx.fillRect(x - this.dashDir * 18, y + 4, 18, 8);
        ctx.fillStyle = hexA(c, 0.12);
        ctx.fillRect(x - this.dashDir * 28, y + 6, 12, 4);
      }
      ctx.fillStyle = d;
      ctx.fillRect(x + 1, y + 4, 18, 10);
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.moveTo(x + 2, y + 13);
      ctx.lineTo(x + 10, y + 1);
      ctx.lineTo(x + 18, y + 13);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = wind ? '#fff7b0' : '#0b1020';
      ctx.fillRect(x + 8, y + 6, 4, 3);
      if (wind) {
        ctx.fillStyle = '#ffe66d';
        ctx.font = 'bold 9px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('!', x + 10, y - 4);
      }
    } else if (this.type === 'orbiter') {
      const cx = x + 8;
      const cy = y + 8;
      const pulse = 1 + Math.sin(this.t * 6) * 0.6;
      ctx.fillStyle = hexA(c, 0.12);
      ctx.beginPath();
      ctx.arc(cx, cy, 14 + pulse, 0, Math.PI * 2);
      ctx.fill();
      for (let i = 0; i < 3; i++) {
        const a = this.t * 2.6 + (i * Math.PI * 2) / 3;
        ctx.fillStyle = i === 0 ? '#ffffff' : c;
        ctx.fillRect(cx + Math.cos(a) * 11 - 1, cy + Math.sin(a) * 11 - 1, 2, 2);
      }
      ctx.fillStyle = d;
      ctx.beginPath();
      ctx.arc(cx, cy, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.arc(cx, cy, 4 + pulse * 0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(cx - 1, cy - 1, 2, 2);
    } else if (this.type === 'turret') {
      const cx = x + 9;
      const cy = y + 9;
      ctx.fillStyle = d;
      ctx.fillRect(x, y + 5, 18, 13);
      ctx.fillStyle = c;
      ctx.fillRect(x + 3, y + 2, 12, 12);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(this.t * 1.8);
      ctx.strokeStyle = hexA(c, 0.8);
      ctx.lineWidth = 1;
      ctx.strokeRect(-8, -8, 16, 16);
      ctx.restore();
      ctx.fillStyle = '#0b1020';
      ctx.fillRect(cx + this.dir * 3 - 2, cy - 1, 4, 3);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(cx + this.dir * 3, cy, 1, 1);
    } else if (this.type === 'brute') {
      const stomp = Math.sin(this.t * 5) > 0 ? 1 : 0;
      ctx.fillStyle = d;
      ctx.fillRect(x, y + 6, 22, 18);
      ctx.fillStyle = c;
      ctx.fillRect(x + 2, y + 2, 18, 18);
      ctx.fillStyle = d;
      ctx.fillRect(x + 4, y, 14, 4);
      ctx.fillStyle = '#0b1020';
      ctx.fillRect(x + 5, y + 8, 4, 3);
      ctx.fillRect(x + 13, y + 8, 4, 3);
      ctx.fillStyle = '#fde68a';
      ctx.fillRect(x + 6, y + 14, 10, 2);
      ctx.fillStyle = d;
      ctx.fillRect(x + 1, y + 24 + stomp, 6, 2);
      ctx.fillRect(x + 15, y + 24 + (1 - stomp), 6, 2);
    } else if (this.type === 'spitter') {
      const charge = Math.max(0, 1 - this.shootCd);
      ctx.fillStyle = hexA(c, 0.12 + charge * 0.2);
      ctx.beginPath();
      ctx.arc(x + 8, y + 8, 11 + charge * 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = d;
      ctx.fillRect(x + 1, y + 1, 14, 14);
      ctx.fillStyle = c;
      ctx.fillRect(x + 3, y + 3, 10, 10);
      ctx.fillStyle = '#0b1020';
      ctx.fillRect(x + 5, y + 6, 6, 4);
      ctx.fillStyle = '#a7f3d0';
      ctx.fillRect(x + 6, y + 7, 4, 2);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x + 7, y + 5, 2, 1);
    } else if (this.type === 'boss') {
      const pulse = Math.sin(this.t * 3) * 1.5;
      ctx.save();
      ctx.translate(x + 22, y + 22);
      ctx.rotate(this.t * 0.7);
      ctx.strokeStyle = 'rgba(255,122,217,0.35)';
      ctx.lineWidth = 1;
      for (let i = 0; i < 4; i++) {
        ctx.beginPath();
        ctx.arc(0, 0, 27 + i * 4, i * 1.2, i * 1.2 + 1.9);
        ctx.stroke();
      }
      ctx.restore();
      ctx.fillStyle = d;
      ctx.fillRect(x - 2, y - 2, 48, 48);
      ctx.fillStyle = c;
      ctx.fillRect(x + 2, y + 2, 40, 40);
      ctx.fillStyle = '#4a1030';
      ctx.fillRect(x + 8, y + 8, 28, 28);
      ctx.fillStyle = '#ffe4f2';
      ctx.fillRect(x + 14, y + 16, 16, 6 + pulse);
      ctx.fillStyle = '#ff2d78';
      ctx.fillRect(x + 18, y + 18, 8, 2);
      ctx.fillStyle = d;
      ctx.fillRect(x + 4, y + 36, 8, 6);
      ctx.fillRect(x + 32, y + 36, 8, 6);
    }

    // hp pips for tough enemies
    if (this.maxHp > 60 && this.hp < this.maxHp) {
      const w = this.w + 4;
      const pct = clamp(this.hp / this.maxHp, 0, 1);
      ctx.fillStyle = '#0b1020';
      ctx.fillRect(x - 2, y - 6, w, 3);
      ctx.fillStyle = this.type === 'boss' ? '#ff2d78' : '#fbbf24';
      ctx.fillRect(x - 1, y - 5, (w - 2) * pct, 1);
    }
  }
}

export class Pickup {
  constructor(x, y, slot, amount = 1) {
    this.x = x;
    this.y = y;
    this.baseY = y;
    this.slot = slot;
    this.amount = amount;
    const meta = STACK_COLORS[slot] || STACK_COLORS.weapon;
    this.color = meta.color;
    this.ring = meta.ring;
    this.t = Math.random() * 10;
    this.w = 12;
    this.h = 12;
    this.dead = false;
  }

  update(dt) {
    this.t += dt;
    this.y = this.baseY + Math.sin(this.t * 2.2) * 3;
  }

  draw(ctx) {
    const x = Math.round(this.x);
    const y = Math.round(this.y);
    const bob = Math.sin(this.t * 4) * 1;
    const cx = x + 6;
    const cy = y + 6 + bob;
    const pulse = 0.75 + 0.25 * Math.sin(this.t * 5);

    const beam = ctx.createLinearGradient(0, y - 22 + bob, 0, y + 14);
    beam.addColorStop(0, 'rgba(255,255,255,0)');
    beam.addColorStop(1, hexA(this.color, 0.2));
    ctx.fillStyle = beam;
    ctx.fillRect(x - 4, y - 22 + bob, 20, 36);

    // Rotating diamond shard.
    const r = 6 * pulse;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r, cy);
    ctx.lineTo(cx, cy + r);
    ctx.lineTo(cx - r, cy);
    ctx.closePath();
    ctx.fillStyle = hexA(this.ring, 0.35);
    ctx.fill();
    ctx.strokeStyle = this.ring;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.55);
    ctx.lineTo(cx + r * 0.55, cy);
    ctx.lineTo(cx, cy + r * 0.55);
    ctx.lineTo(cx - r * 0.55, cy);
    ctx.closePath();
    ctx.fillStyle = this.color;
    ctx.fill();

    ctx.fillStyle = '#0b1020';
    ctx.font = 'bold 7px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(SLOT_LETTER[this.slot], cx, cy + 0.5);

    if (this.amount > 1) {
      ctx.fillStyle = this.ring;
      ctx.font = '6px monospace';
      ctx.fillText(`+${this.amount}`, cx, cy + 12);
    }
  }
}

export class Projectile {
  constructor(opts) {
    Object.assign(this, {
      x: 0, y: 0, vx: 0, vy: 0, r: 3, dmg: 5, life: 1.2,
      hostile: false, color: '#5ce1e6', onBeat: false,
      homing: 0, pierce: 0, shape: 'bolt', trail: [], knock: 80, perfect: false,
    }, opts);
    this.hitSet = new Set();
  }

  update(dt, game) {
    if (this.homing && game) {
      let best = null;
      let bestD = 320 * 320;
      for (const e of game.enemies) {
        if (e.dead || this.hitSet.has(e)) continue;
        const dx = e.x + e.w / 2 - this.x;
        const dy = e.y + e.h / 2 - this.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD) { bestD = d2; best = e; }
      }
      if (best) {
        const dx = best.x + best.w / 2 - this.x;
        const dy = best.y + best.h / 2 - this.y;
        const d = Math.hypot(dx, dy) || 1;
        const speed = Math.hypot(this.vx, this.vy) || 1;
        const turn = Math.min(1, this.homing * dt);
        this.vx += ((dx / d) * speed - this.vx) * turn;
        this.vy += ((dy / d) * speed - this.vy) * turn;
      }
    }
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.life -= dt;
    this.trail.push({ x: this.x, y: this.y });
    if (this.trail.length > 7) this.trail.shift();
    return this.life > 0;
  }

  draw(ctx) {
    const x = Math.round(this.x);
    const y = Math.round(this.y);
    const r = this.r || 3;

    if (this.trail.length > 1) {
      ctx.lineWidth = Math.max(1, r - 1);
      for (let i = 1; i < this.trail.length; i++) {
        const a = (i / this.trail.length) * 0.6;
        ctx.strokeStyle = hexA(this.color, a);
        ctx.beginPath();
        ctx.moveTo(this.trail[i - 1].x, this.trail[i - 1].y);
        ctx.lineTo(this.trail[i].x, this.trail[i].y);
        ctx.stroke();
      }
    }

    if (this.shape === 'wave') {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(Math.sign(this.vx) || 1, 1);
      ctx.strokeStyle = hexA(this.color, 0.35);
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(0, 0, r, -1.05, 1.05);
      ctx.stroke();
      ctx.strokeStyle = this.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, r, -0.95, 0.95);
      ctx.stroke();
      ctx.restore();
      return;
    }

    ctx.fillStyle = hexA(this.color, 0.22);
    ctx.fillRect(x - r - 3, y - r - 3, (r + 3) * 2, (r + 3) * 2);
    ctx.fillStyle = this.color;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x - 1, y - 1, 2, 2);
    if (this.homing) {
      ctx.strokeStyle = hexA(this.color, 0.65);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(x, y, r + 3 + Math.sin(this.life * 20) * 1.5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}

export class Particle {
  constructor(x, y, vx, vy, life, color, size = 2, gravity = 0) {
    this.x = x; this.y = y; this.vx = vx; this.vy = vy;
    this.life = life; this.maxLife = life; this.color = color;
    this.size = size; this.gravity = gravity;
  }

  update(dt) {
    this.life -= dt;
    this.vy += this.gravity * dt;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    return this.life > 0;
  }

  draw(ctx) {
    ctx.globalAlpha = clamp(this.life / this.maxLife, 0, 1);
    ctx.fillStyle = this.color;
    ctx.fillRect(Math.round(this.x), Math.round(this.y), this.size, this.size);
    ctx.globalAlpha = 1;
  }
}

export class FloatText {
  constructor(x, y, text, color, size = 9) {
    this.x = x; this.y = y; this.text = text;
    this.color = color; this.size = size;
    this.life = 0.8; this.maxLife = 0.8; this.vy = -34;
  }

  update(dt) {
    this.life -= dt;
    this.y += this.vy * dt;
    this.vy *= 0.94;
    return this.life > 0;
  }

  draw(ctx) {
    ctx.globalAlpha = clamp(this.life / this.maxLife, 0, 1);
    ctx.font = `${this.size}px monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#0b1020';
    ctx.fillText(this.text, Math.round(this.x) + 1, Math.round(this.y) + 1);
    ctx.fillStyle = this.color;
    ctx.fillText(this.text, Math.round(this.x), Math.round(this.y));
    ctx.globalAlpha = 1;
  }
}

export function aabb(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function hexA(hex, alpha) {
  if (typeof hex !== 'string') return `rgba(255,255,255,${alpha})`;
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  if (Number.isNaN(n)) return `rgba(255,255,255,${alpha})`;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}
