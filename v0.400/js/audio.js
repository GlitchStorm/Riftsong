// Procedural score engine.
//
// A lookahead scheduler steps a 16th-note grid. Each equipped item owns a
// "layer" (weapon = lead motif, armor = bass + pad, skill = arp). Layers are
// generated in items.js and scheduled here, so swapping an item rewrites the
// song live. Rarity shows up as note density, harmonic colour and FX send.

import { barChord, scaleMidi, snapToChord, midiToFreq } from './theory.js';
import { mulberry32, pick } from './rng.js';

const VOICES = {
  pulse:  { wave: 'square',   gain: 0.070, attack: 0.004, decay: 0.10, sustain: 0.45, release: 0.06, cutoff: 2400, q: 5, detune: 8,  delay: 0.10, reverb: 0.10, vibrato: 0 },
  square: { wave: 'square',   gain: 0.060, attack: 0.008, decay: 0.14, sustain: 0.35, release: 0.08, cutoff: 1800, q: 2, detune: 12, delay: 0.14, reverb: 0.16, vibrato: 0 },
  pluck:  { wave: 'triangle', gain: 0.095, attack: 0.003, decay: 0.18, sustain: 0.15, release: 0.10, cutoff: 3200, q: 1, detune: 0,  delay: 0.18, reverb: 0.14, vibrato: 0 },
  bell:   { wave: 'sine',     gain: 0.075, attack: 0.002, decay: 0.34, sustain: 0.05, release: 0.25, cutoff: 6000, q: 1, detune: 0,  delay: 0.30, reverb: 0.30, vibrato: 0, fm: 1.6, fmRatio: 3.01 },
  glass:  { wave: 'sine',     gain: 0.060, attack: 0.010, decay: 0.40, sustain: 0.12, release: 0.30, cutoff: 5000, q: 1, detune: 4,  delay: 0.38, reverb: 0.36, vibrato: 3, fm: 0.8, fmRatio: 4.02 },
  vox:    { wave: 'sawtooth', gain: 0.050, attack: 0.050, decay: 0.20, sustain: 0.55, release: 0.25, cutoff: 1500, q: 6, detune: 16, delay: 0.22, reverb: 0.28, vibrato: 8 },
  saw:    { wave: 'sawtooth', gain: 0.040, attack: 0.020, decay: 0.15, sustain: 0.50, release: 0.15, cutoff: 1400, q: 3, detune: 10, delay: 0.05, reverb: 0.10, vibrato: 0 },
  sub:    { wave: 'triangle', gain: 0.140, attack: 0.005, decay: 0.12, sustain: 0.60, release: 0.08, cutoff: 900,  q: 1, detune: 0,  delay: 0.00, reverb: 0.00, vibrato: 0 },
  arp:    { wave: 'triangle', gain: 0.045, attack: 0.002, decay: 0.09, sustain: 0.10, release: 0.06, cutoff: 4000, q: 2, detune: 2,  delay: 0.22, reverb: 0.20, vibrato: 0 },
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
    this.musicStyle = pick(r, ['gritty', 'glass', 'dub', 'pulse', 'vaporwave']);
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

    this._drums(step, bar, stepTime);

    const armor = this.layers.armor;
    if (armor) {
      this._bass(armor, step, chord, stepTime);
      this._pad(armor, step, chord, stepTime);
    }
    const weapon = this.layers.weapon;
    if (weapon) this._lead(weapon, step, chord, stepTime);
    const skill = this.layers.skill;
    if (skill) this._arp(skill, step, chord, stepTime);
    if (this.intensity > 0.1) this._stabs(step, chord, stepTime);
    if (this.intensity > 0.45) this._counter(step, chord, stepTime);
    if (this.solo) this._shimmer(step, chord, stepTime);
  }

  _drums(step, bar, time) {
    const e = this.energy;
    const n = this.intensity;

    // Four-on-the-floor kick.
    if (step % 4 === 0) this._kick(time, 1);

    // Clap on 2 and 4.
    if (step === 4 || step === 12) this._clap(time, 0.9);

    // Offbeat open hat, closed hats on the grid.
    if (step % 4 === 2) this._hat(time, true);
    else if (step % 2 === 0 || e > 0.5 || n > 0.5) this._hat(time, false);

    // Extra drive once the mix opens up.
    if (n > 0.2 && (step === 6 || step === 14) && bar % 2 === 1) this._kick(time, 0.55);

    // End-of-phrase snare fill.
    if (bar % 8 === 7 && step >= 12 && n > 0.3) {
      this._snare(time, 0.28 + (step - 12) * 0.12);
    }

    // Section-start crash.
    if (bar % 8 === 0 && step === 0 && n > 0.15) this._crash(time);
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
        this._synth(time, midi + 12, dur * 1.4, 'glass', { vel: 0.38 });
      }
    }
  }

  _bass(item, step, chord, time) {
    const m = item.music;
    for (const n of m.bass) {
      if (n.step !== step) continue;
      let midi = chord.root - 12;
      if (n.tone === 'fifth') midi += chord.tones[2];
      else if (n.tone === 'oct') midi += 12;
      const dur = Math.max(0.1, n.len * this.stepDuration);
      this._synth(time, midi, dur, m.bassInstrument, {
        vel: n.vel,
        delay: 0,
        reverb: 0.01,
        drive: 0.7,
        sub: 0.35,
        sweep: 1,
      });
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
      this._synth(time, midi, dur, 'saw', {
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
    this._synth(time, chord.root + 24 + tone, 0.5, 'glass', { vel: 0.34, delay: 0.45, reverb: 0.4 });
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
    const p = { ...(VOICES[name] || VOICES.pulse), ...over };
    const t = Math.max(time, ctx.currentTime + 0.001);
    const f = midiToFreq(midi);
    const vel = p.vel == null ? 1 : p.vel;
    const peak = Math.max(0.0002, (p.gain || 0.06) * vel);
    const oscCount = p.detune ? 2 : 1;
    const per = peak / Math.sqrt(oscCount);

    const amp = ctx.createGain();
    const attack = p.attack == null ? 0.005 : p.attack;
    const decay = p.decay == null ? 0.12 : p.decay;
    const sustain = p.sustain == null ? 0.4 : p.sustain;
    const rel = p.release == null ? 0.1 : p.release;
    const holdAt = t + attack + decay;
    const releaseAt = Math.max(holdAt, t + Math.max(0.06, dur));

    amp.gain.setValueAtTime(0.0001, t);
    amp.gain.exponentialRampToValueAtTime(per, t + attack);
    amp.gain.exponentialRampToValueAtTime(Math.max(0.0002, per * sustain), t + attack + decay);
    amp.gain.setValueAtTime(Math.max(0.0002, per * sustain), releaseAt);
    amp.gain.exponentialRampToValueAtTime(0.0001, releaseAt + rel);

    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    const cut = Math.min(12000, p.cutoff || 2500);
    const sweep = p.sweep == null ? attack < 0.2 : p.sweep;
    if (sweep) {
      // Fast downward filter sweep gives plucks and bass that sharp, gritty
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
      o.type = p.wave || 'square';
      o.frequency.value = f;
      o.detune.value = i === 0 ? -(p.detune || 0) / 2 : (p.detune || 0) / 2;
      o.connect(amp);
      o.start(t);
      o.stop(stopAt);
      oscs.push(o);
    }

    if (p.sub) {
      const so = ctx.createOscillator();
      so.type = 'sine';
      so.frequency.value = Math.max(20, f / 2);
      const sg = ctx.createGain();
      sg.gain.value = p.sub;
      so.connect(sg);
      sg.connect(amp);
      so.start(t);
      so.stop(stopAt);
    }

    if (p.fm) {
      const mod = ctx.createOscillator();
      mod.type = 'sine';
      mod.frequency.value = f * (p.fmRatio || 2);
      const mg = ctx.createGain();
      mg.gain.value = f * p.fm;
      mod.connect(mg);
      for (const o of oscs) mg.connect(o.frequency);
      mod.start(t);
      mod.stop(stopAt);
    }

    if (p.vibrato) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 5.4;
      const lg = ctx.createGain();
      lg.gain.value = (f * p.vibrato) / 100;
      lfo.connect(lg);
      for (const o of oscs) lg.connect(o.frequency);
      lfo.start(t);
      lfo.stop(stopAt);
    }

    // Soft saturation: send a portion of the voice to the shared drive bus.
    // This keeps dirty character without allocating a waveshaper per note.
    let out = filt;
    const defaultDrive = p.wave === 'sawtooth' ? 0.6 : p.wave === 'square' ? 0.42 : 0.12;
    const drive = p.drive == null ? defaultDrive : p.drive;
    if (drive > 0.01) {
      const send = ctx.createGain();
      send.gain.value = drive;
      out.connect(send);
      send.connect(this.driveSend);
    }

    const dryG = ctx.createGain();
    dryG.gain.value = 1 - Math.min(0.55, (p.delay || 0) + (p.reverb || 0));
    out.connect(dryG);
    dryG.connect(this.dry);
    if (p.delay) {
      const d = ctx.createGain();
      d.gain.value = p.delay;
      out.connect(d);
      d.connect(this.delaySend);
    }
    if (p.reverb) {
      const r = ctx.createGain();
      r.gain.value = p.reverb;
      out.connect(r);
      r.connect(this.reverbSend);
    }
  }

  _kick(t, gain) {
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

  // Offbeat chord stabs: the signature EDM pulse that opens up with depth.
  _stabs(step, chord, time) {
    if (step % 4 !== 2) return;
    const dur = this.stepDuration * 0.85;
    for (const tone of chord.tones) {
      this._synth(time, chord.root + 12 + tone, dur, 'saw', {
        vel: 0.32,
        gain: 0.028,
        attack: 0.004,
        decay: 0.09,
        sustain: 0.12,
        release: 0.08,
        cutoff: 2200 + this.intensity * 1600,
        detune: 12,
        delay: 0.1,
        reverb: 0.12,
        drive: 0.75,
        sweep: 1,
      });
    }
  }

  // High counter-line that joins once the mix is deep enough.
  _counter(step, chord, time) {
    if (step % 2 !== 0) return;
    const idx = Math.floor(step / 2) % chord.tones.length;
    const midi = chord.root + 24 + chord.tones[idx];
    this._synth(time, midi, this.stepDuration * 0.7, 'glass', {
      vel: 0.17,
      delay: 0.28,
      reverb: 0.3,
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
    const inst = item && item.music ? item.music.instrument : 'bell';
    const tone = chord.tones[Math.floor(this.musicRng() * chord.tones.length)];
    this._synth(t, chord.root + 24 + tone, 0.45, inst, { vel: 0.5, delay: 0.35, reverb: 0.3 });
    this._synth(t + 0.065, chord.root + 31 + tone, 0.4, 'glass', { vel: 0.3, delay: 0.4, reverb: 0.35 });
  }

  sfx(name) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.005;
    switch (name) {
      case 'jump':
        this._blip(t, 300, 640, 0.11, 'square', 0.045);
        break;
      case 'attack':
        this._noiseSweep(t, 0.1, 0.06);
        break;
      case 'hit':
        this._blip(t, 260, 90, 0.09, 'square', 0.07);
        this._noiseSweep(t, 0.06, 0.045);
        break;
      case 'hurt':
        this._blip(t, 210, 65, 0.24, 'sawtooth', 0.08);
        break;
      case 'pickup':
        [0, 4, 7, 12].forEach((s, i) => this._synth(t + i * 0.055, 76 + s, 0.32, 'bell', { vel: 0.6 }));
        break;
      case 'death':
        [12, 7, 4, 0].forEach((s, i) => this._synth(t + i * 0.07, 60 + s, 0.35, 'square', { vel: 0.5 }));
        break;
      case 'chorus':
        [0, 7, 12, 16, 19].forEach((s, i) => this._synth(t + i * 0.06, 72 + s, 0.5, 'glass', { vel: 0.6 }));
        break;
      case 'boss':
        this._blip(t, 95, 38, 0.8, 'sawtooth', 0.1);
        break;
      case 'ui':
        this._blip(t, 880, 990, 0.05, 'square', 0.03);
        break;
      default:
        break;
    }
  }
}
