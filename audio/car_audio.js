// ROFFA car audio — Web Audio API, no dependencies (works with or without three.js).
//
//   import { CarAudio, EngineSim } from './audio/car_audio.js';
//   const audio = new CarAudio();
//   button.onclick = () => audio.unlock();                 // browsers need one click/tap before sound
//   const me = await audio.addCar('Ferrari_F40', { local: true });
//   // every frame:
//   audio.setListener(camPos, camForward, camUp, camVelocity);
//   me.update({ rpm, throttle, speed, slip, position, velocity, occluded }, dt);
//   audio.setEnvironment('street');                        // 'open' | 'street' | 'tunnel'
//
// Engine sound = looped recordings (or synthesised placeholders) at fixed RPMs, crossfaded by RPM and by throttle
// (on load / lift-off), plus exhaust pops, turbo or supercharger whine, blow-off, tyre squeal and wind.
// Remote cars get 3D position, Doppler, occlusion and fewer layers; far cars are muted.

import { PROFILES, VEHICLE_PROFILE, profileFor } from './engine_profiles.js';
export { PROFILES, VEHICLE_PROFILE, profileFor };

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
function rng(seed) { let s = (seed >>> 0) || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
const yieldFrame = () => new Promise(r => setTimeout(r, 0));

/* ------------------------------------------------------------------ synthesis (placeholder sounds) */

// one-pole low-pass run twice round the loop, so the loop has no seam
function lowpassLoop(x, sr, hz) {
  const a = 1 - Math.exp(-TAU * hz / sr); let y = 0;
  for (let p = 0; p < 2; p++) for (let i = 0; i < x.length; i++) { y += a * (x[i] - y); if (p === 1) x[i] = y; }
}
function highpassLoop(x, sr, hz) {
  const a = Math.exp(-TAU * hz / sr); let y = 0, px = x[x.length - 1];
  const out = new Float32Array(x.length);
  for (let p = 0; p < 2; p++) for (let i = 0; i < x.length; i++) { y = a * (y + x[i] - px); px = x[i]; if (p === 1) out[i] = y; }
  x.set(out);
}

/** One seamless engine loop at a fixed rpm. load 1 = on load, 0 = lift-off. */
export function synthEngineLoop(sr, P, rpm, load, seed = 1) {
  const span = P.stroke === 2 ? 360 : 720, cycle = (60 / rpm) * (span / 360);
  const nCyc = Math.max(2, Math.round(P.loopSeconds / cycle));
  const N = Math.round(nCyc * cycle * sr);
  const out = new Float32Array(N), env = new Float32Array(N);
  const R = rng(seed);
  const firing = P.firing, banks = P.banks || firing.map(() => 0);
  const res = P.resonance, on = load > 0.5;
  const tau = P.decay * (on ? 1 : 0.75);
  const len = Math.min(Math.round(sr * tau * 6), N);
  const shapes = [0, 1].map(b => {
    const f = res[b % res.length], s = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      s[i] = (P.click ?? 0.9) * Math.exp(-t / 0.0011) +                                  // sharp firing pulse: harmonics
             Math.exp(-t / tau) * (0.8 * Math.sin(TAU * f * t) + P.second * Math.exp(-t / (tau * 0.4)) * Math.sin(TAU * f * 2.03 * t + 1.1));
    }
    return s;
  });
  const envShape = new Float32Array(len);
  for (let i = 0; i < len; i++) envShape[i] = Math.exp(-i / (sr * tau * 0.5));
  const amp0 = on ? 1 : P.offLevel;
  for (let c = 0; c < nCyc; c++) {
    for (let k = 0; k < firing.length; k++) {
      const t0 = (c + firing[k] / span) * cycle + (R() - 0.5) * P.jitter * cycle / firing.length;
      const start = Math.round(t0 * sr), b = banks[k], sh = shapes[b];
      const a = amp0 * (P.bankGain[b] ?? 1) * (1 + (R() - 0.5) * 2 * P.ampVar) * (on ? 1 : (R() < 0.15 ? 0.3 : 1));
      for (let i = 0; i < len; i++) { const j = (start + i) % N; out[j] += a * sh[i]; env[j] += a * envShape[i]; }
      if (P.clatter > 0) {   // diesel knock: short bright tick at each injection
        for (let i = 0; i < Math.min(len, sr * 0.004); i++) { const j = (start + i) % N; out[j] += P.clatter * a * (R() * 2 - 1) * Math.exp(-i / (sr * 0.0007)); }
      }
    }
  }
  // combustion roar shaped by the firing pulses, plus steady intake hiss
  let emax = 0; for (let i = 0; i < N; i++) emax = Math.max(emax, env[i]);
  for (let i = 0; i < N; i++) env[i] /= emax || 1;
  const noise = new Float32Array(N);
  for (let i = 0; i < N; i++) noise[i] = R() * 2 - 1;
  lowpassLoop(noise, sr, P.noiseColor);
  let pr = 0; for (let i = 0; i < N; i++) pr += out[i] * out[i]; pr = Math.sqrt(pr / N) || 1;
  for (let i = 0; i < N; i++) out[i] += pr * noise[i] * (env[i] * P.noise * (on ? 1.2 : 0.6) + P.hiss * (on ? 1 : 0.6));
  // muffler / tone, then drive
  const frac = clamp((rpm - P.idle) / (P.redline - P.idle), 0, 1);
  lowpassLoop(out, sr, P.tone * (on ? 1 : 0.6) * (0.7 + 0.5 * frac));
  let rms = 0; for (let i = 0; i < N; i++) rms += out[i] * out[i]; rms = Math.sqrt(rms / N) || 1;
  const drive = on ? P.drive : 1.1, pre = 0.28 / rms;
  for (let i = 0; i < N; i++) out[i] = Math.tanh(out[i] * pre * drive) / Math.tanh(drive);
  highpassLoop(out, sr, 28);
  rms = 0; for (let i = 0; i < N; i++) rms += out[i] * out[i]; rms = Math.sqrt(rms / N) || 1;
  const target = (on ? 0.2 : 0.11) * (0.6 + 0.4 * frac);
  for (let i = 0; i < N; i++) out[i] = clamp(out[i] * target / rms, -0.98, 0.98);
  return out;
}

function synthPop(sr, seed) {
  const R = rng(seed), N = Math.round(sr * 0.09), x = new Float32Array(N);
  const f = 55 + R() * 40;
  for (let i = 0; i < N; i++) {
    const t = i / sr;
    x[i] = (R() * 2 - 1) * Math.exp(-t / 0.006) * 0.9 + Math.sin(TAU * f * t) * Math.exp(-t / 0.025) * 0.8;
  }
  lowpassLoop(x, sr, 2500 + R() * 2500);
  let m = 0; for (const v of x) m = Math.max(m, Math.abs(v)); for (let i = 0; i < N; i++) x[i] /= m || 1;
  for (let i = 0; i < 64; i++) x[i] *= i / 64;
  return x;
}
function synthBlowoff(sr, seed) {
  const R = rng(seed), N = Math.round(sr * 0.45), x = new Float32Array(N);
  for (let i = 0; i < N; i++) x[i] = (R() * 2 - 1);
  lowpassLoop(x, sr, 6000); highpassLoop(x, sr, 1500);
  for (let i = 0; i < N; i++) { const t = i / sr; x[i] *= Math.min(1, t / 0.01) * Math.exp(-t / 0.12) * 2.2; }
  return x;
}
function synthNoise(sr, seconds, seed) {
  const R = rng(seed), x = new Float32Array(Math.round(sr * seconds));
  for (let i = 0; i < x.length; i++) x[i] = R() * 2 - 1;
  return x;
}
function synthImpulse(sr, seconds, density, seed) {
  const R = rng(seed), N = Math.round(sr * seconds), L = new Float32Array(N), Rr = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const t = i / sr, e = Math.pow(1 - i / N, 2.5) * Math.exp(-t * 3 / seconds);
    L[i] = (R() * 2 - 1) * e; Rr[i] = (R() * 2 - 1) * e;
  }
  for (let k = 0; k < density; k++) {   // early reflections off walls
    const i = Math.round(sr * (0.008 + R() * 0.06)), g = 0.5 * (1 - k / density);
    if (i < N) { L[i] += g * (R() < 0.5 ? 1 : -1); Rr[Math.min(N - 1, i + 7)] += g * (R() < 0.5 ? 1 : -1); }
  }
  lowpassLoop(L, sr, 5000); lowpassLoop(Rr, sr, 5000);
  return [L, Rr];
}

/* ------------------------------------------------------------------ engine simulation (simple, for demos) */

/** Very small engine + gearbox model: throttle in, rpm / gear / speed out. Good enough to drive the sound. */
export class EngineSim {
  constructor(profile, opts = {}) {
    const P = typeof profile === 'string' ? profileFor(profile) : profile;
    this.P = P; this.idle = P.idle; this.redline = P.redline;
    this.gears = opts.gears || [3.1, 2.05, 1.5, 1.17, 0.95, 0.8];
    this.final = opts.final || 3.6; this.wheelRadius = opts.wheelRadius || 0.33;
    this.accel = opts.accel || 6.5; this.topSpeed = opts.topSpeed || 80;
    this.rpm = P.idle; this.gear = 0; this.speed = 0; this.cut = 0; this.shiftT = 0; this.limiter = false;
  }
  ratio(g = this.gear) { return this.gears[Math.max(0, g - 1)] * this.final; }
  /** neutral = rev on the spot. Returns { rpm, throttle (after limiter/shift cuts), gear, speed, slip }. */
  update(throttle, dt, neutral = true) {
    const { idle, redline } = this;
    let thr = clamp(throttle, 0, 1), slip = 0;
    if (this.cut > 0) { this.cut -= dt; thr = 0; }
    if (neutral) {
      this.gear = 0; this.speed = Math.max(0, this.speed - 8 * dt);
      const up = redline * 3.2 * thr, down = redline * 0.85 * (1 - thr);
      this.rpm += (up - down) * dt;
      if (this.rpm >= redline) { this.rpm = redline - redline * 0.04; this.cut = 0.06; this.limiter = true; } else this.limiter = false;
      this.rpm = clamp(this.rpm, idle, redline);
    } else {
      if (this.gear === 0) this.gear = 1;
      if (this.shiftT > 0) { this.shiftT -= dt; thr = 0; }
      const gearPull = 1 / Math.pow(this.gear, 0.55);
      const drag = 0.012 * this.speed * this.speed / this.topSpeed + 0.4;
      this.speed = Math.max(0, this.speed + (thr * this.accel * gearPull * (this.rpm > idle * 1.1 ? 1 : 0.8) - drag * (thr > 0 ? 0.6 : 1.4)) * dt);
      const wheelRpm = this.speed / this.wheelRadius * 60 / TAU;
      let target = wheelRpm * this.ratio();
      if (this.gear === 1 && thr > 0.5 && this.speed < 9) { slip = clamp(1 - this.speed / 9, 0, 1) * thr; target = Math.max(target, lerp(idle * 2.2, redline * 0.7, thr)); }
      target = Math.max(target, idle);
      this.rpm = lerp(this.rpm, target, clamp(dt * (this.shiftT > 0 ? 14 : 10), 0, 1));
      if (this.rpm > redline * 0.95 && this.gear < this.gears.length) { this.gear++; this.shiftT = 0.18; }
      else if (this.rpm >= redline) { this.rpm = redline * 0.97; this.cut = 0.05; }
      if (this.rpm < redline * 0.42 && this.gear > 1 && thr < 0.3) { this.gear--; this.shiftT = 0.12; }
    }
    return { rpm: this.rpm, throttle: thr, gear: this.gear, speed: this.speed, slip };
  }
}

/* ------------------------------------------------------------------ audio engine */

export class CarAudio {
  /**
   * opts.context: an existing AudioContext or OfflineAudioContext (testing). Without one, a context is made on unlock().
   * opts.cullDistance (m, default 180) mutes far cars; opts.liteDistance (m, default 60) gives them fewer layers.
   */
  constructor(opts = {}) {
    this.opts = { cullDistance: 180, liteDistance: 60, whine: 1, ...opts };   // whine: turbo/supercharger loudness (OMA NIGHT SHIFT uses 0.3)
    this.ctx = opts.context || null; this.cars = new Set(); this.assets = new Map(); this.env = 'open';
    this.listener = { pos: [0, 0, 0], vel: [0, 0, 0] };
    if (this.ctx) this._build();
  }
  /** Call from a click/tap/key handler: browsers only start sound after a user gesture. */
  async unlock() {
    if (!this.ctx) { this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }); this._build(); }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    return this;
  }
  get ready() { return !!this.ctx && this.ctx.state === 'running'; }
  _build() {
    const c = this.ctx;
    this.master = c.createGain(); this.master.gain.value = 0.8;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 8; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2;
    this.master.connect(comp); comp.connect(c.destination);
    this.bus = c.createGain(); this.dry = c.createGain(); this.wet = c.createGain();
    this.bus.connect(this.dry); this.dry.connect(this.master);
    this.reverb = c.createConvolver(); this.bus.connect(this.reverb); this.reverb.connect(this.wet); this.wet.connect(this.master);
    const mk = (sec, dens, seed) => { const [L, R] = synthImpulse(c.sampleRate, sec, dens, seed); const b = c.createBuffer(2, L.length, c.sampleRate); b.copyToChannel(L, 0); b.copyToChannel(R, 1); return b; };
    this.irs = { open: mk(0.6, 4, 11), street: mk(1.3, 14, 12), tunnel: mk(2.6, 24, 13) };
    this.reverb.buffer = this.irs.street;
    this.envLevels = { open: 0.05, street: 0.16, tunnel: 0.38 };
    this.wet.gain.value = this.envLevels.open;
    this.noise = this._buf(synthNoise(c.sampleRate, 2, 7));
    if (c.listener.positionX) { this._l = c.listener; } else this._l = null;
  }
  _buf(x) { const b = this.ctx.createBuffer(1, x.length, this.ctx.sampleRate); b.copyToChannel(x, 0); return b; }
  setVolume(v) { if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05); }
  /** 'open' | 'street' | 'tunnel' — reverb for where the listener is (e.g. from the map's tile or a trigger volume). */
  setEnvironment(name, fade = 0.6) {
    if (!this.ctx || name === this.env || !this.irs[name]) return;
    this.env = name; this.reverb.buffer = this.irs[name];
    this.wet.gain.setTargetAtTime(this.envLevels[name], this.ctx.currentTime, fade / 3);
  }
  /** Listener = the camera. pos/forward/up/vel as [x,y,z] arrays or {x,y,z} objects (three.js Vector3 works). */
  setListener(pos, forward = [0, 0, -1], up = [0, 1, 0], vel = [0, 0, 0]) {
    const a = v => Array.isArray(v) ? v : [v.x, v.y, v.z];
    const p = a(pos), f = a(forward), u = a(up); this.listener.pos = p; this.listener.vel = a(vel);
    if (!this.ctx) return;
    const L = this.ctx.listener, t = this.ctx.currentTime;
    if (L.positionX) {
      L.positionX.setTargetAtTime(p[0], t, 0.02); L.positionY.setTargetAtTime(p[1], t, 0.02); L.positionZ.setTargetAtTime(p[2], t, 0.02);
      L.forwardX.setTargetAtTime(f[0], t, 0.02); L.forwardY.setTargetAtTime(f[1], t, 0.02); L.forwardZ.setTargetAtTime(f[2], t, 0.02);
      L.upX.setTargetAtTime(u[0], t, 0.02); L.upY.setTargetAtTime(u[1], t, 0.02); L.upZ.setTargetAtTime(u[2], t, 0.02);
    } else { L.setPosition(...p); L.setOrientation(...f, ...u); }
  }
  /** Synthesise (or load) one profile's sounds. addCar calls this; call it early to avoid a pause. */
  async preload(vehicleOrProfile) {
    const P = profileFor(vehicleOrProfile), key = P.name;
    if (this.assets.has(key)) return this.assets.get(key);
    const job = (async () => {
      const sr = this.ctx.sampleRate, A = { P, points: [], on: [], off: [], pops: [], blowoff: null };
      if (P.samples) {
        const load = async url => this.ctx.decodeAudioData(await (await fetch(url)).arrayBuffer());
        const rpms = Object.keys(P.samples.on).map(Number).sort((a, b) => a - b);
        A.points = rpms;
        for (const r of rpms) { A.on.push(await load(P.samples.on[r])); A.off.push(P.samples.off?.[r] ? await load(P.samples.off[r]) : null); }
        A.off = A.off.every(Boolean) ? A.off : null;
      } else {
        const n = P.points, lo = P.idle * 0.9, hi = P.redline * 1.02;
        for (let i = 0; i < n; i++) A.points.push(Math.round(lo * Math.pow(hi / lo, i / (n - 1))));
        const seed = hashStr(key);
        for (let i = 0; i < n; i++) {
          A.on.push(this._buf(synthEngineLoop(sr, P, A.points[i], 1, seed + i)));
          A.off.push(this._buf(synthEngineLoop(sr, P, A.points[i], 0, seed + 100 + i)));
          await yieldFrame();
        }
      }
      for (let i = 0; i < 4; i++) A.pops.push(this._buf(synthPop(sr, 50 + i)));
      A.blowoff = this._buf(synthBlowoff(sr, 77));
      return A;
    })();
    this.assets.set(key, job);
    return job;
  }
  /** Add a car. local: true for the player's own car (all layers, no 3D falloff). Returns a CarVoice. */
  async addCar(vehicleOrProfile, opts = {}) {
    if (!this.ctx) throw new Error('CarAudio: call unlock() (or pass a context) before addCar');
    const A = await this.preload(vehicleOrProfile);
    const v = new CarVoice(this, A, opts); this.cars.add(v); return v;
  }
}

export class CarVoice {
  constructor(audio, A, opts) {
    this.audio = audio; this.A = A; this.P = A.P; this.local = !!opts.local;
    const c = audio.ctx, P = this.P;
    this.state = { rpm: P.idle, throttle: 0, speed: 0, slip: 0, occluded: 0 };
    this.prevThrottle = 0; this.load = 0; this.boost = 0; this.popT = 0; this.dop = 1; this.muted = false; this.lite = false;
    this.R = rng(hashStr(P.name) + (opts.seed || 0));
    this.out = c.createGain(); this.out.gain.value = 0;
    this.tone = c.createBiquadFilter(); this.tone.type = 'lowpass'; this.tone.frequency.value = 18000; this.tone.Q.value = 0.5;
    this.tone.connect(this.out);
    if (opts.spatial === false) this.out.connect(audio.bus);
    else {
      this.panner = new PannerNode(c, { panningModel: this.local ? 'equalpower' : 'HRTF', distanceModel: 'inverse',
        refDistance: this.local ? 6 : 5, maxDistance: 1000, rolloffFactor: this.local ? 0.6 : 1.1 });
      this.out.connect(this.panner); this.panner.connect(audio.bus);
    }
    // engine loops: one source per rpm point and load; all run, gains crossfade
    const mkLoop = (buf, dest) => {
      const s = c.createBufferSource(); s.buffer = buf; s.loop = true;
      const g = c.createGain(); g.gain.value = 0; s.connect(g); g.connect(dest);
      s.start(c.currentTime + 0.01, (this.R() * buf.duration) % buf.duration);
      return { s, g };
    };
    this.eng = c.createGain(); this.eng.gain.value = P.volume; this.eng.connect(this.tone);
    this.on = A.on.map(b => mkLoop(b, this.eng));
    this.off = A.off ? A.off.map(b => mkLoop(b, this.eng)) : null;
    // forced induction
    if (P.turbo > 0 || P.supercharger > 0) {
      this.whine = c.createOscillator(); this.whine.type = P.supercharger > 0 ? 'sawtooth' : 'sine';
      this.whineG = c.createGain(); this.whineG.gain.value = 0;
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 6; this.whineBp = bp;
      this.whine.connect(bp); bp.connect(this.whineG); this.whineG.connect(this.tone); this.whine.start();
    }
    // tyres and wind
    const noiseLoop = () => { const s = c.createBufferSource(); s.buffer = audio.noise; s.loop = true; s.start(c.currentTime, this.R() * 1.9); return s; };
    this.squealF = c.createBiquadFilter(); this.squealF.type = 'bandpass'; this.squealF.Q.value = 9;
    this.squealF2 = c.createBiquadFilter(); this.squealF2.type = 'bandpass'; this.squealF2.Q.value = 12;
    this.squealG = c.createGain(); this.squealG.gain.value = 0;
    const sq = noiseLoop(); sq.connect(this.squealF); sq.connect(this.squealF2); this.squealF.connect(this.squealG); this.squealF2.connect(this.squealG);
    this.squealG.connect(this.out); this.noiseSrc = [sq];
    if (this.local) {
      this.windF = c.createBiquadFilter(); this.windF.type = 'lowpass'; this.windG = c.createGain(); this.windG.gain.value = 0;
      const w = noiseLoop(); w.connect(this.windF); this.windF.connect(this.windG); this.windG.connect(this.out); this.noiseSrc.push(w);
    }
    this.out.gain.setTargetAtTime(1, c.currentTime + 0.02, 0.1);
  }
  _set(param, v, tc = 0.03) { param.setTargetAtTime(v, this.audio.ctx.currentTime, tc); }
  _oneShot(buf, gain, rate = 1, dest = this.out) {
    const c = this.audio.ctx, s = c.createBufferSource(), g = c.createGain();
    s.buffer = buf; s.playbackRate.value = rate; g.gain.value = gain; s.connect(g); g.connect(dest); s.start();
    s.onended = () => { s.disconnect(); g.disconnect(); };
  }
  /**
   * s: { rpm, throttle 0..1, speed m/s, slip 0..1 (tyre slide), position [x,y,z], velocity [x,y,z], occluded 0..1 }
   * Missing fields keep their last value. dt in seconds.
   */
  update(s, dt = 1 / 60) {
    Object.assign(this.state, s);
    const st = this.state, P = this.P, A = this.A, au = this.audio;
    // 3D position, distance LOD and Doppler
    let dist = 0;
    if (this.panner && st.position) {
      const p = Array.isArray(st.position) ? st.position : [st.position.x, st.position.y, st.position.z];
      const t = au.ctx.currentTime;
      if (this.panner.positionX) { this._set(this.panner.positionX, p[0], 0.02); this._set(this.panner.positionY, p[1], 0.02); this._set(this.panner.positionZ, p[2], 0.02); }
      else this.panner.setPosition(...p);
      const L = au.listener.pos, d = [p[0] - L[0], p[1] - L[1], p[2] - L[2]];
      dist = Math.hypot(...d) || 1e-6;
      const muted = !this.local && dist > au.opts.cullDistance;
      if (muted !== this.muted) { this.muted = muted; this._set(this.out.gain, muted ? 0 : 1, 0.15); }
      if (muted) return;
      this.lite = !this.local && dist > au.opts.liteDistance;
      if (!this.local && st.velocity) {
        const v = Array.isArray(st.velocity) ? st.velocity : [st.velocity.x, st.velocity.y, st.velocity.z];
        const n = d.map(x => x / dist), lv = au.listener.vel;
        const vs = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];          // source moving away: +
        const vl = lv[0] * n[0] + lv[1] * n[1] + lv[2] * n[2];       // listener moving towards source: +
        const target = clamp((343 + vl) / (343 + vs), 0.6, 1.6);
        this.dop = lerp(this.dop, target, clamp(dt * 12, 0, 1));
      }
    }
    const rpm = clamp(st.rpm, A.points[0] * 0.5, A.points[A.points.length - 1] * 1.08);
    const thr = clamp(st.throttle, 0, 1);
    const idleLoad = 0.45 * clamp(1 - (st.rpm - P.idle) / (P.idle * 0.8), 0, 1);   // an idling engine still works a little
    this.load = lerp(this.load, Math.max(thr, idleLoad), clamp(dt / (thr > this.load ? 0.05 : 0.09), 0, 1));
    const onW = Math.sin(this.load * Math.PI / 2), offW = this.off ? Math.cos(this.load * Math.PI / 2) : 0;
    // crossfade between the two rpm loops around the current rpm (equal power)
    const pts = A.points; let i = 0;
    while (i < pts.length - 2 && rpm > pts[i + 1]) i++;
    const x = clamp((rpm - pts[i]) / (pts[i + 1] - pts[i]), 0, 1);
    const wA = Math.cos(x * Math.PI / 2), wB = Math.sin(x * Math.PI / 2);
    const frac = clamp((rpm - P.idle) / (P.redline - P.idle), 0, 1);
    const level = (0.55 + 0.45 * frac) * (this.lite ? 0.9 : 1);
    const offScale = this.lite ? 0 : 1, onScale = this.lite ? Math.max(onW, 0.6) : onW;
    for (let k = 0; k < pts.length; k++) {
      const w = k === i ? wA : k === i + 1 ? wB : 0, rate = (rpm / pts[k]) * this.dop;
      this._set(this.on[k].g.gain, w * onScale * level, 0.02);
      if (w > 0 || this.on[k].s.playbackRate.value !== rate) this._set(this.on[k].s.playbackRate, clamp(rate, 0.25, 4), 0.015);
      if (this.off) {
        this._set(this.off[k].g.gain, w * offW * offScale * level * 1.15, 0.02);
        this._set(this.off[k].s.playbackRate, clamp(rate, 0.25, 4), 0.015);
      }
    }
    // muffling by load, occlusion behind buildings
    const occ = clamp(st.occluded || 0, 0, 1);
    this._set(this.tone.frequency, lerp(18000, 1400, occ) * (0.75 + 0.25 * this.load), 0.05);
    // exhaust pops on lift-off at high rpm
    if (P.pops > 0 && !this.lite) {
      if (this.prevThrottle > 0.55 && thr < 0.15 && frac > 0.45) this.popT = 0.35 + this.R() * 0.6;
      if (this.popT > 0) {
        this.popT -= dt;
        if (this.R() < P.pops * dt) this._oneShot(A.pops[(this.R() * A.pops.length) | 0], (0.25 + this.R() * 0.45) * P.volume, (0.85 + this.R() * 0.3) * this.dop);
      }
    }
    // turbo / supercharger
    if (this.whine) {
      const want = thr * clamp((rpm - P.redline * 0.3) / (P.redline * 0.4), 0, 1);
      if (P.turbo > 0 && this.boost > 0.45 && this.prevThrottle > 0.5 && thr < 0.15 && !this.lite) {
        this._oneShot(A.blowoff, 0.32 * P.turbo * this.boost, (0.9 + this.R() * 0.2) * this.dop); this.boost *= 0.2;
      }
      const spool = clamp((want - this.boost) * 5, 0, 1);   // the whine is loudest while boost builds, soft once it holds
      this.boost = lerp(this.boost, want, clamp(dt / (want > this.boost ? 0.55 : 0.2), 0, 1));
      const W = au.opts.whine ?? 1;
      let f, g;
      if (P.supercharger > 0) { f = rpm / 60 * 7 * this.dop; g = 0.028 * P.supercharger * (0.25 + 0.75 * this.load) * frac * W; }
      else { f = (1100 + 3000 * this.boost) * this.dop; g = 0.022 * P.turbo * this.boost * this.boost * (0.3 + 0.7 * spool) * W; }
      this._set(this.whine.frequency, f, 0.03); this._set(this.whineBp.frequency, f, 0.03); this._set(this.whineG.gain, g, 0.05);
    }
    // tyres
    const slip = clamp(st.slip || 0, 0, 1), spd = Math.abs(st.speed || 0);
    const sq = Math.pow(slip, 1.5) * clamp(spd / 4, 0.3, 1) * 0.22;
    const wob = Math.sin(au.ctx.currentTime * 9.3) * 60;
    this._set(this.squealF.frequency, 780 + 260 * slip + wob, 0.04); this._set(this.squealF2.frequency, 1350 + 300 * slip - wob, 0.04);
    this._set(this.squealG.gain, sq, 0.05);
    // wind (own car only)
    if (this.windG) {
      this._set(this.windF.frequency, 250 + spd * 28, 0.1);
      this._set(this.windG.gain, Math.min(0.3, Math.pow(spd / 70, 2) * 0.3), 0.1);
    }
    this.prevThrottle = thr;
  }
  /** Short mechanical clunk, e.g. on a gear change. */
  shift() { if (this.A.pops[0]) this._oneShot(this.A.pops[0], 0.08, 0.5 * this.dop); }
  dispose() {
    const t = this.audio.ctx.currentTime;
    this.out.gain.setTargetAtTime(0, t, 0.05);
    setTimeout(() => {
      [...this.on, ...(this.off || [])].forEach(({ s, g }) => { try { s.stop(); } catch (e) {} s.disconnect(); g.disconnect(); });
      this.noiseSrc.forEach(s => { try { s.stop(); } catch (e) {} s.disconnect(); });
      if (this.whine) { try { this.whine.stop(); } catch (e) {} this.whine.disconnect(); }
      this.out.disconnect(); this.panner?.disconnect();
    }, 300);
    this.audio.cars.delete(this);
  }
}
