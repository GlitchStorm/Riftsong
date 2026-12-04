// Procedural score engine.
//
// A lookahead scheduler steps a 16th-note grid. Each equipped item owns a
// "layer" (weapon = lead motif, armor = bass + pad, skill = arp). Layers are
// generated in items.js and scheduled here, so swapping an item rewrites the
// song live. Rarity shows up as note density, harmonic colour and FX send.

import { barChord, scaleMidi, snapToChord, midiToFreq, currentStyle, KEY_ROOT } from './theory.js';
import { mulberry32, pick } from './rng.js';

const VOICES = {
  saw:    { wave: 'sawtooth', gain: 0.040, attack: 0.020, decay: 0.15, sustain: 0.50, release: 0.15, cutoff: 1400, q: 3, detune: 10, delay: 0.05, reverb: 0.10, vibrato: 0 },
  sub:    { wave: 'triangle', gain: 0.140, attack: 0.005, decay: 0.12, sustain: 0.60, release: 0.08, cutoff: 900,  q: 1, detune: 0,  delay: 0.00, reverb: 0.00, vibrato: 0 },
  arp:    { wave: 'triangle', gain: 0.045, attack: 0.002, decay: 0.09, sustain: 0.10, release: 0.06, cutoff: 4000, q: 2, detune: 2,  delay: 0.22, reverb: 0.20, vibrato: 0 },

  // ---- EDM instrumentation (frequency roles + synthesis) ----
  reese:    { wave: 'sawtooth', gain: 0.050, attack: 0.010, decay: 0.15, sustain: 0.60, release: 0.12, cutoff: 1400, q: 2, detune: 22, oscCount: 3, drive: 0.6, role: 'bass', sub: 0, reverb: 0.04, delay: 0 },
  growl:    { wave: 'sawtooth', gain: 0.050, attack: 0.005, decay: 0.12, sustain: 0.50, release: 0.10, cutoff: 1200, q: 4, detune: 14, oscCount: 2, fm: 1.2, fmRatio: 1.5, wobble: 4, drive: 0.85, sub: 0, role: 'bass', sweep: 0.3, reverb: 0.04, delay: 0 },
  hoover:   { wave: 'sawtooth', gain: 0.050, attack: 0.004, decay: 0.12, sustain: 0.50, release: 0.10, cutoff: 1800, q: 3, detune: 24, oscCount: 3, sweep: 1, fm: 0.5, fmRatio: 1, drive: 0.7, role: 'lead', reverb: 0.14, delay: 0.12 },
  supersaw: { wave: 'sawtooth', gain: 0.038, attack: 0.008, decay: 0.15, sustain: 0.55, release: 0.18, cutoff: 3000, q: 1, detune: 26, oscCount: 7, drive: 0.5, role: 'lead', reverb: 0.22, delay: 0.12 },
  acid:     { wave: 'sawtooth', gain: 0.050, attack: 0.002, decay: 0.12, sustain: 0.30, release: 0.08, cutoff: 1400, q: 12, detune: 4, slide: 0.5, accent: 1.3, drive: 0.8, role: 'bass', sweep: 1, reverb: 0.05, delay: 0 },
  stab:     { wave: 'sawtooth', gain: 0.050, attack: 0.002, decay: 0.08, sustain: 0.02, release: 0.08, cutoff: 2400, q: 2, detune: 12, oscCount: 2, drive: 0.6, role: 'mid', reverb: 0.14, delay: 0.1 },
};

export class AudioEngine {
  constructor() {
    this.ctx = null;
    // Per-run musical identity. setMusicSeed() replaces this temporary default.
    this.musicSeed = 0;
    this.musicStyle = 'gritty';
    this.musicRng = mulberry32(0);
    this.swing = 0.08;
    this.delayDivision = 0.75;
    this.delayAmount = 0.5;
    this.delayFeedback = 0.34;
    this.reverbAmount = 0.5;
    this.driveAmount = 0.5;
    this.bpm = 128;
    this.beatDuration = 60 / this.bpm;
    this.stepDuration = this.beatDuration / 4;
    this.running = false;
    this.step = 0;
    this.nextStepTime = 0;
    this.startTime = 0;
    this.layers = { weapon: null, armor: null, skill: null };
    this.energy = 0;
    this.intensity = 0;
    this.stage = 1;
    this.solo = false;
    this.muted = false;
    // Gameplay-driven arrangement: resonance -> build -> bar-quantized drop.
    this.build = 0;          // 0..1, snare roll + sweep + low-end filter
    this.dropActive = false; // chorus = drop
    this._pendingDrop = null;
    this._breakdownBars = 0;
    this._barPhase = 'groove';
    this._timer = null;
    this._tick = this._tick.bind(this);
  }

  async init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    this.ctx = ctx;

    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.75;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 24;
    comp.ratio.value = 4;
    comp.attack.value = 0.004;
    comp.release.value = 0.18;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -4;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.1;
    this.master.connect(comp);
    comp.connect(limiter);
    limiter.connect(ctx.destination);

    this.dry = ctx.createGain();
    this.dry.gain.value = 1;
    this.dry.connect(this.master);

    // Clean mono sub bus (20-60 Hz): dry, no filter/drive/delay/reverb.
    this.subOut = ctx.createGain();
    this.subOut.gain.value = 1;
    this.subOut.connect(this.master);

    this.reverb = ctx.createConvolver();
    this.reverb.buffer = this._impulse(1.7, 2.8);
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.5;
    this.reverbSend.connect(this.reverb);
    this.reverb.connect(this.master);

    this.delay = ctx.createDelay(1.5);
    this.delay.delayTime.value = this.beatDuration * 0.75;
    const delayFilter = ctx.createBiquadFilter();
    delayFilter.type = 'lowpass';
    delayFilter.frequency.value = 2400;
    const delayFb = ctx.createGain();
    delayFb.gain.value = 0.34;
    this.delaySend = ctx.createGain();
    this.delaySend.gain.value = 0.5;
    this.delaySend.connect(this.delay);
    this.delay.connect(delayFilter);
    delayFilter.connect(delayFb);
    delayFb.connect(this.delay);
    delayFilter.connect(this.master);

    // One shared saturation bus instead of a waveshaper per note. Voices send
    // a portion of their signal here; the summed bus gets the dirty treatment.
    this.driveSend = ctx.createGain();
    this.driveSend.gain.value = 0.5;
    const drivePre = ctx.createGain();
    drivePre.gain.value = 1.35;
    const driveShaper = ctx.createWaveShaper();
    driveShaper.curve = this._curve(2.8);
    driveShaper.oversample = '2x';
    const drivePost = ctx.createGain();
    drivePost.gain.value = 0.5;
    this.driveSend.connect(drivePre);
    drivePre.connect(driveShaper);
    driveShaper.connect(drivePost);
    drivePost.connect(this.master);

    this.noise = this._noise(2);

    // If the browser interrupts or suspends the context, try to recover
    // without waiting for another user gesture.
    ctx.onstatechange = () => {
      if (this.running && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.running && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    });
  }

  _curve(k) {
    const n = 1024;
    const curve = new Float32Array(n);
    const norm = Math.tanh(k);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = Math.tanh(x * k) / norm;
    }
    return curve;
  }

  _impulse(seconds, decay) {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
  }

  _noise(seconds) {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  async start() {
    if (!this.ctx) await this.init();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.running = true;
    this.step = 0;
    this.nextStepTime = this.ctx.currentTime + 0.1;
    this.startTime = this.nextStepTime;
    this.delay.delayTime.value = this.beatDuration * 0.75;
    clearInterval(this._timer);
    this._timer = setInterval(this._tick, 40);
  }

  stop() {
    clearInterval(this._timer);
    this._timer = null;
    this.running = false;
  }

  // Start a fresh, reproducible musical identity for a new game. The seed is
  // independent of level/monster randomness. Tempo, progression order, synth
  // balance, swing, and production FX are all re-rolled together.
  setMusicSeed(seed) {
    this.musicSeed = seed >>> 0;
    const r = mulberry32(this.musicSeed);
    this.musicRng = r;
    this.musicStyle = pick(r, ['gritty', 'dub', 'dark', 'rave']);
    this.swing = 0.03 + r() * 0.12;
    this.delayDivision = pick(r, [0.5, 0.75, 1]);
    this.delayAmount = 0.35 + r() * 0.25;
    this.delayFeedback = 0.22 + r() * 0.18;
    this.reverbAmount = 0.32 + r() * 0.28;
    this.driveAmount = 0.38 + r() * 0.32;
    this.setBpm(112 + Math.floor(r() * 41)); // integer BPM: 112-152
  }

  setBpm(bpm) {
    const value = Number(bpm);
    this.bpm = Number.isFinite(value) ? Math.max(60, Math.min(200, value)) : 128;
    this.beatDuration = 60 / this.bpm;
    this.stepDuration = this.beatDuration / 4;
    this._applyMusicSends();
    this._resetClock();
  }

  _applyMusicSends() {
    if (!this.ctx) return;
    if (this.delay) this.delay.delayTime.value = this.beatDuration * this.delayDivision;
    if (this.delaySend) this.delaySend.gain.value = this.delayAmount;
    if (this.delayFb) this.delayFb.gain.value = this.delayFeedback;
    if (this.reverbSend) this.reverbSend.gain.value = this.reverbAmount;
    if (this.driveSend) this.driveSend.gain.value = this.driveAmount;
  }

  _resetClock() {
    this.step = 0;
    this.startTime = this.ctx ? this.ctx.currentTime + 0.1 : 0;
    this.nextStepTime = this.startTime;
  }

  setLayer(slot, item) {
    this.layers[slot] = item || null;
  }

  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.value = m ? 0 : 0.75;
  }

  setEnergy(v) {
    this.energy = v;
  }

  // Resonance build-up: 0..1 drives sweep/riser/low-end removal before the drop.
  setBuild(v) {
    this.build = Math.max(0, Math.min(1, v || 0));
  }

  // Queue drop on/off; applied at the next bar boundary (step === 0).
  setDrop(active) {
    this._pendingDrop = !!active;
  }

  setStage(stage) {
    this.stage = Math.max(1, Math.floor(stage) || 1);
    // Music builds slowly and incrementally; full arrangement at sector 13.
    this.intensity = Math.min(1, (this.stage - 1) / 12);
  }

  get beat() {
    if (!this.ctx || !this.running) return 0;
    return Math.max(0, (this.ctx.currentTime - this.startTime) / this.beatDuration);
  }

  get beatPhase() {
    const b = this.beat;
    return b - Math.floor(b);
  }

  get beatIndex() {
    return Math.floor(this.beat);
  }

  _tick() {
    if (!this.running || !this.ctx) return;
    if (this.ctx.state !== 'running') {
      this.ctx.resume().catch(() => {});
      return;
    }
    const now = this.ctx.currentTime;
    if (this.nextStepTime < now - 0.5) {
      // Tab was throttled: resync instead of blasting a backlog.
      this.step = Math.round(((now - this.startTime) / this.stepDuration) + 1);
      this.nextStepTime = now + 0.05;
    }
    let guard = 0;
    // Schedule a comfortable window ahead so a main-thread hiccup does not
    // punch a hole in the audio.
    while (this.nextStepTime < now + 0.2 && guard++ < 128) {
      this._scheduleStep(this.step, this.nextStepTime);
      this.step++;
      this.nextStepTime += this.stepDuration;
    }
  }

  // Called from the game loop as a backup for the interval timer. Safe to
  // call as often as you like; it only schedules what is not already queued.
  tick() {
    this._tick();
  }

  _scheduleStep(absStep, time) {
    const step = ((absStep % 16) + 16) % 16;
    const bar = Math.floor(absStep / 16);
    const chord = barChord(bar);
    // Per-run swing moves offbeat 16ths slightly late without moving beats.
    const stepTime = time + (step % 2 ? this.swing * this.stepDuration : 0);

    // ---- Arrangement phase, quantized to bar starts ----
    if (step === 0) {
      if (this._pendingDrop != null) {
        const wasDrop = this.dropActive;
        this.dropActive = this._pendingDrop;
        this._pendingDrop = null;
        if (wasDrop && !this.dropActive) this._breakdownBars = 2; // breakdown after drop
      }
      this._barPhase = this._phaseForBar();
    }
    const phase = this._barPhase || 'groove';
    const style = currentStyle();

    this._drums(step, bar, stepTime, phase, style);

    const armor = this.layers.armor;
    const reduced = phase === 'build' || phase === 'breakdown'; // low-end filtered
    if (armor) {
      if (phase !== 'breakdown') this._bass(armor, step, chord, stepTime, phase, style);
      this._pad(armor, step, chord, stepTime);
    }
    const weapon = this.layers.weapon;
    if (weapon) this._lead(weapon, step, chord, stepTime);
    const skill = this.layers.skill;
    if (skill) this._arp(skill, step, chord, stepTime);
    if (this.intensity > 0.1 || phase === 'drop') this._stabs(step, chord, stepTime, phase, style);
    if (this.intensity > 0.45 || phase === 'drop') this._counter(step, chord, stepTime);
    if (this.solo || phase === 'drop') this._shimmer(step, chord, stepTime);
    if (phase === 'drop') this._callResponse(bar, step, chord, stepTime, style);
    if (reduced) { /* placeholder: mixing handled inside _bass/_drums */ }
  }

  _phaseForBar() {
    if (this.dropActive) return 'drop';
    if (this._breakdownBars > 0) {
      this._breakdownBars--;
      return 'breakdown';
    }
    if (this.build > 0.01) return 'build';
    return 'groove';
  }

  _drums(step, bar, time, phase = 'groove', style = 'rave') {
    const e = this.energy;
    const n = this.intensity;

    // Per-style kit + 808/909 flavor.
    this._kickStyle = style === 'dubstep' ? '808' : '909';

    // Breakdown: drums out, pads/lead breathe.
    if (phase === 'breakdown') {
      if (step === 0) this._hat(time, true); // tiny hat
      return;
    }

    // Build: low-end dropped out, hats thinned, snare roll + riser.
    if (phase === 'build') {
      const kick = step % 4 === 0 && bar % 4 !== 3; // kick drops out last bar
      if (kick) this._kick(time, 0.7);
      if (step % 4 === 2) this._hat(time, true);   // sparse offbeat hats
      // accelerating snare roll in the last bar of the build
      if (bar % 4 === 3 && step >= 8) this._snareRoll(time, step);
      if (step === 15 && bar % 4 === 3) this._riser(time); // riser into drop
      return;
    }

    const halfTime = style === 'dubstep' || phase === 'drop' && style === 'dubstep';

    if (halfTime) {
      // Dubstep half-time: kick on 1, snare on beat 3, sparse hats, space.
      if (step === 0) this._kick(time, 1);
      if (step === 8) this._snareDubstep(time, 0.95); // heavy 200 Hz snare on 3
      // hats nudged off the grid; leave empty space around the snare
      if ((step === 2 || step === 6 || step === 10 || step === 14) && phase !== 'drop') this._hat(time, false);
      else if (phase === 'drop' && (step % 2 === 1)) this._hat(time, false); // double-time in drop
      if (phase === 'drop' && step === 0) this._kick(time, 1); // hold kick
      // call/response space: no hats just before/after snare (steps 7,9)
      return;
    }

    // Four-on-the-floor (rave / trance), and rave/dubstep... drop heightening.
    if (step % 4 === 0) this._kick(time, phase === 'drop' ? 1.1 : 1);

    // Clap on 2 and 4.
    if (step === 4 || step === 12) this._clap(time, 0.9);

    // Offbeat open hat, closed hats on the grid.
    if (step % 4 === 2) this._hat(time, true);
    else if (step % 2 === 0 || e > 0.5 || n > 0.5 || phase === 'drop') this._hat(time, false);

    // Trance rolling feel a touch denser.
    if (style === 'trance' && phase === 'drop' && step % 2 === 1) this._hat(time, false);

    // Extra drive once the mix opens up.
    if (n > 0.2 && (step === 6 || step === 14) && bar % 2 === 1) this._kick(time, 0.55);

    // End-of-phrase snare fill.
    if (bar % 8 === 7 && step >= 12 && n > 0.3) {
      this._snare(time, 0.28 + (step - 12) * 0.12);
    }

    // Section-start crash (16-bar form aware).
    if (bar % 16 === 0 && step === 0 && n > 0.15) this._crash(time);
  }

  // Accelerating snare roll for builds.
  _snareRoll(time, step) {
    const sub = 3; // divisions
    for (let i = 0; i < sub; i++) this._snare(time + (i / sub) * this.stepDuration, 0.18 + (step - 8) * 0.02);
  }

  // Rising noise sweep into the drop.
  _riser(time) {
    if (!this.ctx) return;
    const t = time;
    const dur = this.stepDuration * 4;
    const src = this.ctx.createBufferSource();
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (i / len); // rising
    src.buffer = buf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = 400; f.Q.value = 1.2;
    f.frequency.setValueAtTime(400, t);
    f.frequency.exponentialRampToValueAtTime(6000, t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25, t + dur * 0.9);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t); src.stop(t + dur + 0.02);
  }

  _lead(item, step, chord, time) {
    const m = item.music;
    for (const n of m.motif) {
      if (n.step !== step) continue;
      let midi = scaleMidi(m.scale, n.deg, n.oct || 0);
      if (step % 4 === 0) midi = snapToChord(midi, chord);
      const dur = Math.max(0.08, n.len * this.stepDuration * 0.9);
      this._synth(time, midi, dur, m.instrument, { vel: n.vel, drive: 0.5, ...this._fx(m.voice) });
      if (this.solo && step % 2 === 0) {
        this._synth(time, midi + 12, dur * 1.4, 'stab', {
          vel: 0.34, cutoff: 5200, delay: 0.22, reverb: 0.2,
        });
      }
    }
  }

  _bass(item, step, chord, time, phase = 'groove', style = 'rave') {
    const m = item.music;
    const phase2 = phase === 'drop';
    // low-end filtered out during build; reduced in breakdown
    const velScale = phase === 'build' ? 0.35 : phase === 'breakdown' ? 0.4 : 1;
    const drop = phase2 || style === 'dubstep';
    for (const n of m.bass) {
      if (n.step !== step) continue;
      let midi;
      if (drop) {
        // Pedal-tone drop anchored to tonic sub (D1-F#1, ~35-46 Hz).
        midi = KEY_ROOT - 24;
      } else {
        midi = chord.root - 12;
        if (n.tone === 'fifth') midi += chord.tones[2];
        else if (n.tone === 'oct') midi += 12;
      }
      const dur = Math.max(0.1, n.len * this.stepDuration * (drop ? 1.1 : 1));
      if (drop) {
        // FREQUENCY ROLES: clean dry mono 20-60 Hz sub + separate mid-bass.
        const v = n.vel * velScale;
        // 1) clean pure sub (no filter/drive/FX, mono, dry)
        this._sub(time, midi, dur);
        // 2) mid-bass octave above (60-250 Hz): Reese for dark rave, FM/wavetable
        //    growl for dubstep; distinct role so it doesn't fight the sub.
        const midInst = style === 'dubstep' ? 'growl' : 'reese';
        this._synth(time, midi + 12, dur, midInst, {
          vel: v * (style === 'dubstep' ? 1.1 : 0.95),
          role: 'bass', sub: 0, reverb: 0.03, delay: 0,
          drive: style === 'dubstep' ? 0.9 : 0.7,
        });
      } else {
        this._synth(time, midi, dur, m.bassInstrument, {
          vel: n.vel * velScale, delay: 0, reverb: 0.01, drive: 0.7, sub: 0.35, sweep: 1, role: 'bass',
        });
      }
    }
  }

  _pad(item, step, chord, time) {
    if (step !== 0) return;
    const m = item.music;
    const notes = chord.tones.map((t) => chord.root + t);
    if (m.pad.seventh) notes.push(chord.root + chord.seventh);
    if (m.pad.ninth) notes.push(chord.root + 14);
    const dur = this.beatDuration * 4.1;
    for (const midi of notes) {
      this._synth(time, midi, dur, currentStyle() === 'trance' ? 'supersaw' : 'saw', {
        vel: 0.32,
        attack: 0.35,
        release: 1.1,
        cutoff: m.pad.cutoff,
        detune: m.pad.detune,
        gain: 0.022,
        delay: 0.05,
        reverb: 0.24,
        drive: 0.22,
        sweep: 0,
      });
    }
  }

  _arp(item, step, chord, time) {
    const m = item.music;
    for (const n of m.arp) {
      if (n.step !== step) continue;
      const tone = chord.tones[n.tone % chord.tones.length];
      const midi = chord.root + 12 + tone + 12 * (n.oct || 0);
      const dur = Math.max(0.07, n.len * this.stepDuration * 0.8);
      this._synth(time, midi, dur, m.arpInstrument, { vel: n.vel, delay: 0.2, reverb: 0.18, drive: 0.38 });
    }
  }

  _shimmer(step, chord, time) {
    if (step % 4 !== 0) return;
    const tone = chord.tones[(step / 4) % chord.tones.length];
    this._synth(time, chord.root + 24 + tone, 0.36, 'stab', {
      vel: 0.28, gain: 0.042, cutoff: 5600, delay: 0.35, reverb: 0.28, sweep: 0,
    });
  }

  _fx(voice) {
    return {
      delay: voice.delay,
      reverb: voice.reverb,
      cutoff: voice.cutoff,
      detune: voice.detune,
      vibrato: voice.vibrato,
    };
  }

  _synth(time, midi, dur, name, over = {}) {
    const ctx = this.ctx;
    if (!ctx) return;
    const p = { ...(VOICES[name] || VOICES.saw), ...over };
    const t = Math.max(time, ctx.currentTime + 0.001);
    const f = midiToFreq(midi);
    const vel = p.vel == null ? 1 : p.vel;
    // accent (acid/303-style) boosts peak for accented notes.
    const accent = p.accent == null ? 1 : p.accent;
    const peak = Math.max(0.0002, (p.gain || 0.06) * vel * accent);

    // supersaw / reese / hoover support: N oscillators, symmetric spread.
    const oscCount = Math.max(1, Math.floor(p.oscCount || (p.detune ? 2 : 1)));
    const per = peak / Math.sqrt(oscCount);
    const spread = p.detune || 0;

    const amp = ctx.createGain();
    const attack = p.attack == null ? 0.005 : p.attack;
    const decay = p.decay == null ? 0.12 : p.decay;
    const sustain = p.sustain == null ? 0.4 : p.sustain;
    const rel = p.release == null ? 0.1 : p.release;
    const holdAt = t + attack + decay;
    const releaseAt = Math.max(holdAt, t + Math.max(0.06, dur));

    const env = (g, peakG, susG) => {
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peakG, t + attack);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, susG), t + attack + decay);
      g.gain.setValueAtTime(Math.max(0.0002, susG), releaseAt);
      g.gain.exponentialRampToValueAtTime(0.0001, releaseAt + rel);
    };
    env(amp, per, per * sustain);

    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    const cut = Math.min(12000, p.cutoff || 2500);
    const sweep = p.sweep == null ? attack < 0.2 : p.sweep;
    if (sweep) {
      // Fast downward filter sweep gives bass and stabs that sharp, gritty
      // transient instead of a static tone.
      filt.frequency.setValueAtTime(Math.min(14000, cut * 1.9), t);
      filt.frequency.exponentialRampToValueAtTime(
        Math.max(140, cut * 0.42),
        t + Math.max(0.06, Math.min(0.42, attack + decay)),
      );
    } else {
      filt.frequency.setValueAtTime(cut, t);
    }
    filt.Q.value = p.q || 1;
    amp.connect(filt);

    const oscs = [];
    const stopAt = releaseAt + rel + 0.25;
    for (let i = 0; i < oscCount; i++) {
      const o = ctx.createOscillator();
      o.type = p.wave || 'sawtooth';
      // slide (303 glissando): start at f*(1+slide) ramp to f
      const startF = p.slide ? f * (1 + p.slide) : f;
      o.frequency.setValueAtTime(startF, t);
      if (p.slide) o.frequency.exponentialRampToValueAtTime(f, t + Math.min(0.12, Math.max(0.02, dur * 0.4)));
      const d = oscCount === 1 ? 0 : (i / (oscCount - 1)) * spread - spread / 2;
      o.detune.value = d;
      o.connect(amp);
      o.start(t);
      o.stop(stopAt);
      oscs.push(o);
    }

    // wobble: LFO automating filter cutoff (dubstep growl).
    if (p.wobble) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = p.wobble; // Hz
      const lg = ctx.createGain();
      lg.gain.value = Math.max(200, cut * 0.45); // depth
      lfo.connect(lg); lg.connect(filt.frequency);
      lfo.start(t); lfo.stop(stopAt);
    }

    // sub
    if (p.sub) {
      const so = ctx.createOscillator();
      so.type = p.subType || 'sine';
      so.frequency.value = p.subFreq != null ? p.subFreq : Math.max(20, f / 2);
      const sg = ctx.createGain();
      sg.gain.value = p.sub;
      so.connect(sg);
      if (p.subDry && this.subOut) {
        // clean dry mono sub bus, own envelope, bypass filter/drive/FX
        const subAmp = ctx.createGain();
        env(subAmp, p.sub, p.sub * sustain);
        sg.connect(subAmp); subAmp.connect(this.subOut);
      } else {
        sg.connect(amp);
      }
      so.start(t); so.stop(stopAt);
    }

    if (p.fm) {
      const mod = ctx.createOscillator();
      mod.type = 'sine';
      mod.frequency.value = f * (p.fmRatio || 2);
      const mg = ctx.createGain();
      mg.gain.value = f * p.fm;
      mod.connect(mg);
      for (const o of oscs) mg.connect(o.frequency);
      mod.start(t); mod.stop(stopAt);
    }

    if (p.vibrato) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 5.4;
      const lg = ctx.createGain();
      lg.gain.value = (f * p.vibrato) / 100;
      lfo.connect(lg);
      for (const o of oscs) lg.connect(o.frequency);
      lfo.start(t); lfo.stop(stopAt);
    }

    // Soft saturation: send a portion of the voice to the shared drive bus.
    let out = filt;
    const defaultDrive = p.wave === 'sawtooth' ? 0.6 : 0.12;
    const drive = p.drive == null ? defaultDrive : p.drive;
    if (drive > 0.01) {
      const send = ctx.createGain();
      send.gain.value = drive;
      out.connect(send);
      send.connect(this.driveSend);
    }

    // Frequency-role hygiene: `role:'sub'` and `bus` reduce FX; `role` sets defaults.
    const role = p.role || 'mid';
    const fxScale = role === 'sub' ? 0 : role === 'bass' ? 0.5 : 1;
    const dryG = ctx.createGain();
    dryG.gain.value = 1 - Math.min(0.55, ((p.delay || 0) + (p.reverb || 0)) * fxScale);
    out.connect(dryG);
    dryG.connect(this.dry);
    if (p.delay && fxScale > 0) {
      const d = ctx.createGain(); d.gain.value = p.delay * fxScale; out.connect(d); d.connect(this.delaySend);
    }
    if (p.reverb && fxScale > 0) {
      const r = ctx.createGain(); r.gain.value = p.reverb * fxScale; out.connect(r); r.connect(this.reverbSend);
    }
  }

  // Clean mono dry sub (20-60 Hz): sine/triangle, own envelope, no FX bus.
  _sub(t, midi, dur) {
    const ctx = this.ctx; if (!ctx || !this.subOut) return;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = Math.max(20, midiToFreq(midi));
    const g = ctx.createGain();
    const t0 = Math.max(t, ctx.currentTime + 0.001);
    const stop = t0 + Math.max(0.06, dur) + 0.08;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.9, t0 + 0.008);
    g.gain.setValueAtTime(0.9, t0 + Math.max(0.06, dur));
    g.gain.exponentialRampToValueAtTime(0.0001, stop);
    o.connect(g); g.connect(this.subOut);
    o.start(t0); o.stop(stop + 0.02);
  }

  _kick(t, gain) {
    if (this._kickStyle === '808') return this._kick808(t, gain);
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(40, t + 0.12);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.55 * gain, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);

    // Drive the body through the same tanh stage as the synths for weight.
    const pre = ctx.createGain();
    pre.gain.value = 2.2;
    const shaper = ctx.createWaveShaper();
    shaper.curve = this._curve(2.6);
    shaper.oversample = '2x';
    const post = ctx.createGain();
    post.gain.value = 0.55;
    o.connect(g);
    g.connect(pre);
    pre.connect(shaper);
    shaper.connect(post);
    post.connect(this.dry);

    // Click transient.
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 2600;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.0001, t);
    ng.gain.exponentialRampToValueAtTime(0.05 * gain, t + 0.002);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.028);
    src.connect(hp);
    hp.connect(ng);
    ng.connect(this.dry);

    o.start(t);
    o.stop(t + 0.32);
    src.start(t, Math.random() * 1.5);
    src.stop(t + 0.04);
  }

  // TR-808 kick: booming sub kick, longer tail, soft click.
  _kick808(t, gain) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.setValueAtTime(120, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.18);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.6 * gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
    const pre = ctx.createGain(); pre.gain.value = 1.6;
    const shaper = ctx.createWaveShaper(); shaper.curve = this._curve(2.2); shaper.oversample = '2x';
    const post = ctx.createGain(); post.gain.value = 0.6;
    o.connect(g); g.connect(pre); pre.connect(shaper); shaper.connect(post); post.connect(this.dry);
    const src = ctx.createBufferSource(); src.buffer = this.noise;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2000;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.0001, t); ng.gain.exponentialRampToValueAtTime(0.03 * gain, t + 0.002); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.02);
    src.connect(hp); hp.connect(ng); ng.connect(this.dry);
    o.start(t); o.stop(t + 0.55); src.start(t, Math.random() * 1.5); src.stop(t + 0.04);
  }

  // TR-909 snare (crisp) + pitch-dropped tom body for dubstep layering.
  _snare909(t, gain) { this._snare(t, gain); }

  _snareDubstep(t, gain) {
    const ctx = this.ctx;
    // heavy 200 Hz body (pitch-dropped tom transient)
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(240, t); o.frequency.exponentialRampToValueAtTime(160, t + 0.06);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, t); og.gain.exponentialRampToValueAtTime(0.10 * gain, t + 0.004); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    o.connect(og); og.connect(this.dry); o.start(t); o.stop(t + 0.14);
    // massive compressed white-noise burst ~200 Hz
    const src = ctx.createBufferSource(); src.buffer = this.noise;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 220; bp.Q.value = 0.8;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 150;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.14 * gain, t + 0.003); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    src.connect(bp); bp.connect(hp); hp.connect(g); g.connect(this.dry); src.start(t, Math.random() * 1.5); src.stop(t + 0.2);
  }

  // 808 cowbell.
  _cowbell(t, gain) {
    const ctx = this.ctx;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.05 * gain, t + 0.003); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    for (const freq of [587, 845]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = freq; o.connect(g); o.start(t); o.stop(t + 0.14);
    }
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 700; g.connect(bp); bp.connect(this.dry);
  }

  _snare(t, gain) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1800;
    bp.Q.value = 0.9;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.09 * gain, t + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.dry);
    src.start(t, Math.random() * 1.5);
    src.stop(t + 0.16);

    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(190, t);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, t);
    og.gain.exponentialRampToValueAtTime(0.06 * gain, t + 0.004);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
    o.connect(og);
    og.connect(this.dry);
    o.start(t);
    o.stop(t + 0.1);
  }

  _hat(t, open) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7200;
    const g = ctx.createGain();
    const dur = open ? 0.14 : 0.035;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(open ? 0.04 : 0.03, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.dry);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.02);
  }

  _clap(t, gain) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1500;
    bp.Q.value = 1.1;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.1 * gain, t + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.dry);
    src.start(t, Math.random() * 1.5);
    src.stop(t + 0.2);
  }

  _crash(t) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 5200;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.05, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.3);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.dry);
    src.start(t, Math.random() * 1.2);
    src.stop(t + 1.35);
  }

  // Offbeat chord stabs: the signature EDM push that opens up with depth.
  // Parallel "rave" stab: a fixed minor shape pitch-shifted; detuned octave.
  _stabs(step, chord, time, phase = 'groove', style = 'rave') {
    if (step % 4 !== 2) return;
    const dur = this.stepDuration * 0.85;
    const drop = phase === 'drop';
    const vel = drop ? 0.42 : 0.32;
    // Parallel minor stab (don't rely on voice leading): root + minor third + fifth.
    const shape = [0, 3, 7];
    for (const tone of shape) {
      this._synth(time, chord.root + 12 + tone, dur, style === 'trance' ? 'supersaw' : style === 'rave' ? 'hoover' : 'stab', {
        vel,
        gain: 0.028,
        attack: 0.004,
        decay: 0.09,
        sustain: 0.12,
        release: 0.08,
        cutoff: 2200 + this.intensity * 1600 + (drop ? 1200 : 0),
        detune: drop ? 18 : 12,
        delay: 0.1,
        reverb: 0.12,
        drive: drop ? 0.9 : 0.75,
        sweep: 1,
      });
    }
  }

  // Call & response in the drop: a gritty "call" then a high "answer".
  _callResponse(bar, step, chord, time, style) {
    // call on even bars (beat 1 area), response on odd bars (beat 4 area)
    const phaseBar = bar % 2;
    // bass growl on beat 1 (step 0) answered by laser on beat 4 (step 12)
    if (phaseBar === 0 && step === 0) {
      this._synth(time, KEY_ROOT - 24, this.stepDuration * 3.5, 'growl', {
        vel: 0.5, drive: 0.9, sub: 0, sweep: 0.3, cutoff: 900, detune: 10, reverb: 0.05, delay: 0,
      });
    } else if (phaseBar === 1 && step === 12) {
      const tone = chord.tones[(chord.tones.length - 1)] || 7;
      this._synth(time, chord.root + 24 + tone, this.stepDuration * 1.5, 'stab', {
        vel: 0.4, gain: 0.045, cutoff: 7000, reverb: 0.18, delay: 0.12, sweep: 0,
      });
    }
  }

  // High counter-line that joins once the mix is deep enough.
  _counter(step, chord, time) {
    if (step % 2 !== 0) return;
    const idx = Math.floor(step / 2) % chord.tones.length;
    const midi = chord.root + 24 + chord.tones[idx];
    this._synth(time, midi, this.stepDuration * 0.7, 'stab', {
      vel: 0.20,
      gain: 0.038,
      cutoff: 5000,
      delay: 0.26,
      reverb: 0.24,
      sweep: 0,
    });
  }

  _blip(t, f0, f1, dur, wave, gain) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = wave;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(this.dry);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  _noiseSweep(t, dur, gain = 0.08) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(3200, t);
    bp.frequency.exponentialRampToValueAtTime(500, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.dry);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.02);
  }

  // A musical reward for landing a hit on the beat.
  flourish() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.01;
    const chord = barChord(Math.floor(this.beat / 4));
    const item = this.layers.weapon;
    const inst = item && item.music ? item.music.instrument : 'stab';
    const tone = chord.tones[Math.floor(this.musicRng() * chord.tones.length)];
    this._synth(t, chord.root + 24 + tone, 0.45, inst, {
      vel: 0.5, gain: 0.045, cutoff: 4600, delay: 0.35, reverb: 0.3,
    });
    this._synth(t + 0.065, chord.root + 31 + tone, 0.4, 'stab', {
      vel: 0.3, gain: 0.04, cutoff: 6000, delay: 0.4, reverb: 0.35, sweep: 0,
    });
  }

  sfx(name) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.005;
    switch (name) {
      case 'jump':
        this._blip(t, 300, 640, 0.11, 'sawtooth', 0.045);
        break;
      case 'attack':
        this._noiseSweep(t, 0.1, 0.06);
        break;
      case 'hit':
        this._blip(t, 260, 90, 0.09, 'sawtooth', 0.07);
        this._noiseSweep(t, 0.06, 0.045);
        break;
      case 'hurt':
        this._blip(t, 210, 65, 0.24, 'sawtooth', 0.08);
        break;
      case 'pickup':
        [0, 4, 7, 12].forEach((s, i) => this._synth(t + i * 0.055, 76 + s, 0.32, 'stab', {
          vel: 0.55, gain: 0.045, cutoff: 5200, delay: 0.12, reverb: 0.2, sweep: 0,
        }));
        break;
      case 'death':
        [12, 7, 4, 0].forEach((s, i) => this._synth(t + i * 0.07, 60 + s, 0.35, 'stab', {
          vel: 0.5, gain: 0.05, cutoff: 1800, delay: 0.08, reverb: 0.16,
        }));
        break;
      case 'chorus':
        [0, 7, 12, 16, 19].forEach((s, i) => this._synth(t + i * 0.06, 72 + s, 0.42, 'supersaw', {
          vel: 0.45, gain: 0.04, cutoff: 5000, delay: 0.2, reverb: 0.25, sweep: 0,
        }));
        break;
      case 'boss':
        this._blip(t, 95, 38, 0.8, 'sawtooth', 0.1);
        break;
      case 'ui':
        this._blip(t, 880, 990, 0.05, 'sawtooth', 0.03);
        break;
      default:
        break;
    }
  }
}
