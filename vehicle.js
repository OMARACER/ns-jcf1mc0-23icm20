// Rigid-body vehicle with raycast suspension, slip-based tyre model (Pacejka-style), engine, auto gearbox,
// brakes, aero drag, and collisions against a signed-distance field + circle obstacles.
// OMA NIGHT SHIFT (24 Dec): per-vehicle spec (vehicles.js), one shared arcade drift system, yaw stabilisation,
// surface top speed and grip, nitro, and walls that slow the car without bouncing it.
// World frame: x east, y up, z south (three.js). Body frame: x right, y up, z forward.

const v3 = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
};
export { v3 };

function qmul(a, b) {
  return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
          a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
}
function qrot(q, v) {
  const [x, y, z, w] = q, [vx, vy, vz] = v;
  const ix = w * vx + y * vz - z * vy, iy = w * vy + z * vx - x * vz, iz = w * vz + x * vy - y * vx, iw = -x * vx - y * vy - z * vz;
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
}
function qconj(q) { return [-q[0], -q[1], -q[2], q[3]]; }
function qnorm(q) { const l = Math.hypot(...q) || 1; return q.map((c) => c / l); }
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const DEG = Math.PI / 180;

// the shared drift system: identical for every vehicle; only driftAssist (0.6–0.8) adds a little character
export const DRIFT = {
  minSpeed: 9,              // m/s to start a drift (about 32 km/h)
  holdDeg: 32, intoDeg: 38, // angle held with neutral steering / steering into the drift
  exitDeg: 7,               // the drift ends once the angle falls under this
  releaseTime: 0.7,         // s: let go of the steering (and Space) and the drift eases back to a straight line over this time
  lossOff: 0.10, lossOn: 0.035, lossBrake: 0.30, lossHandbrake: 0.16,   // share of speed lost per second
  tapWindow: 0.35,          // a brake press shorter than this, while steering, is a "brake tap"
  blendIn: 0.6,             // s for a drift to build up: angle, grip loss and carving all ease in over this time (25 Dec)
  donutYaw: 4.4,            // rad/s a donut spins at: half a turn in about a second (25 Dec)
  donutIn: 0.5,             // s for a donut's spin to build up from nothing (eased, so it rolls in)
  yawAccel: 6.5,             // rad/s² cap on how fast the rotation can change, so entries roll in instead of snapping
  // throttle in a drift (25 Dec): more throttle widens the angle, lifting off or braking tightens the line
  throttleDeg: 4,           // ° added at full throttle, taken off when lifting
  liftTighten: 0.45,        // share tighter line when off the throttle
  brakeTighten: 0.5,        // share tighter line while braking
  // drift linking: counter-steer hard with Space held to flip straight into a drift the other way
  linkSteer: 0.6,           // how hard the counter-steer must be (0..1)
  linkYawAccel: 9,          // rad/s² allowed while flipping across
  // steering and stability (the F10 panel changes all of these live)
  steerInSlow: 6, steerInFast: 1.6,     // how fast the wheel turns in (share of full lock per s) below ~30 and above ~145 km/h
  steerBackSlow: 5, steerBackFast: 2.8, // how fast it returns to centre
  steerFalloff: 11,         // m/s over which the steering lock halves; lower = less lock at speed
  settle: 3,                // hands-off: how fast the rotation dies away (per s)
  catchDeg: 10,             // slides past this angle are gently caught outside a drift
  lowGrip: 0.15,            // extra grip at walking pace, fading out by 70 km/h
  camSwing: 0.55,           // drift camera: how far the chase camera swings to show the drift angle (0 = fixed behind)
};
export const DRIFT_DEFAULTS = { ...DRIFT };

// legacy default (the first game's car) for anything that still asks for CAR
export const CAR = {
  mass: 1380, inertia: [2300, 2500, 650], halfW: 0.9, halfL: 2.25, cgHeight: 0.52, height: 1.3,
  wheels: [{ p: [-0.80, -0.12, 1.35], front: true }, { p: [0.80, -0.12, 1.35], front: true },
    { p: [-0.80, -0.12, -1.32], front: false }, { p: [0.80, -0.12, -1.32], front: false }],
  radius: 0.33, rest: 0.32, maxComp: 0.24, k: 42000, c: 4200, cRebound: 3400, antiRoll: 9000,
  wheelI: 1.6, mu: 1.05, driveSplitRear: 0.6, idle: 850, redline: 7000, gears: [3.4, 2.15, 1.55, 1.2, 0.97, 0.80],
  reverse: 3.2, final: 3.9, drivelineEff: 0.88, brakeFront: 2600, brakeRear: 1500, handbrake: 3200, cdA: 0.72, clA: 0.25,
  rollRes: 0.012, vTop: 70, driftAssist: 0.7, maxSteer: 0.62, peakTorque: 340,
  torqueAt: (rpm) => (rpm > 7000 ? 0 : Math.max(150, 340 * (1 - 0.55 * ((rpm - 4300) / 4300) ** 2))),
};

export class Vehicle {
  constructor(world, spec = CAR) {
    this.world = world;   // { ground(x,z,yTop) -> {h,n,s}|null, sdf(x,z)->{d,gx,gz}, circles(x,z)->[[cx,cz,cr]], R }
    this.input = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: 0 };
    this.setSpec(spec);
    this.tractionControl = true; this.impact = 0;
    this.reset(0, 2, 0, 0);
  }
  setSpec(S) {
    this.S = S;
    this.wheels = S.wheels.map((w) => ({ ...w, comp: 0, prevComp: 0, omega: 0, spin: 0, steer: 0, contact: false, load: 0, slip: 0, skid: 0, surf: null }));
    this.smooth = { throttle: 0, brake: 0, steer: 0, steerN: 0 };
    this.gear = 1; this.rpm = S.idle; this.shiftTimer = 0; this.reverseHold = 0;
  }
  reset(x, y, z, heading) {
    this.pos = [x, y, z]; this.vel = [0, 0, 0]; this.w = [0, 0, 0];
    this.q = [0, Math.sin(heading / 2), 0, Math.cos(heading / 2)];  // heading: rotation about +y; 0 = facing +z (south)
    for (const wh of this.wheels) { wh.comp = wh.prevComp = 0; wh.omega = 0; }
    this.gear = 1;
    this.drift = { on: false, dir: 0, spd: 0, t: 0, angle: 0 };
    this.donut = { on: false, dir: 1, t: 0, exit: 0 }; this.lastSteerDir = 1;
    this.brakeDownT = -1; this.prevBrake = 0; this.beta = 0;
    this.nitroOn = false; this.launchCut = 0; this.surface = { top: 1, mu: 1, kind: 'road' }; this.onWater = false;
    this.wallAlign = null; this.lean = 0; this.slideK = 0;
  }
  get forward() { return qrot(this.q, [0, 0, 1]); }
  get up() { return qrot(this.q, [0, 1, 0]); }
  get right() { return qrot(this.q, [-1, 0, 0]); }
  get speed() { return v3.dot(this.vel, this.forward); }
  get drifting() { return this.drift.on; }

  invI(v) {
    const I = this.S.inertia, lv = qrot(qconj(this.q), v);
    return qrot(this.q, [lv[0] / I[0], lv[1] / I[1], lv[2] / I[2]]);
  }

  // signed slip angle of the body: + when the nose points left of where the car is going
  bodySlip() {
    const f = this.forward, hs = Math.hypot(this.vel[0], this.vel[2]);
    if (hs < 1) return 0;
    return wrap(Math.atan2(f[0], f[2]) - Math.atan2(this.vel[0], this.vel[2]));
  }

  step(dt) {
    const S = this.S, inp = this.input, sm = this.smooth;
    const ramp = (cur, tgt, up, down) => (tgt > cur ? Math.min(tgt, cur + up * dt) : Math.max(tgt, cur - down * dt));
    sm.throttle = ramp(sm.throttle, inp.throttle, 4, 8); sm.brake = ramp(sm.brake, inp.brake, 6, 10);
    const vlong = this.speed, spd = v3.len(this.vel);
    // steering (25 Dec): less lock at high speed, and the wheel turns in gradually, slower the faster you go, so a
    // short tap on A or D is a small correction; letting go returns it to centre a little quicker than it turned in
    const maxSteer = S.maxSteer / (1 + Math.max(0, Math.abs(vlong) - 3) / DRIFT.steerFalloff);
    const hi = clamp((Math.abs(vlong) - 8) / 32, 0, 1);            // 0 below ~30 km/h, 1 above ~145 km/h
    const tgt = inp.steer, cur = sm.steerN;
    const away = Math.abs(tgt) > Math.abs(cur) && (cur === 0 || Math.sign(tgt) === Math.sign(cur));
    const rate = away ? DRIFT.steerInSlow + (DRIFT.steerInFast - DRIFT.steerInSlow) * hi : DRIFT.steerBackSlow + (DRIFT.steerBackFast - DRIFT.steerBackSlow) * hi;
    sm.steerN = cur + clamp(tgt - cur, -rate * dt, rate * dt);
    sm.steer = sm.steerN * maxSteer;
    this.updateDriftState(dt, spd);

    // gearbox: forward/reverse logic
    let throttle = sm.throttle, brake = sm.brake;
    if (this.launchCut > 0) { this.launchCut -= dt; throttle *= 0.15; }
    if (this.gear > 0 && inp.brake > 0.5 && inp.throttle < 0.1 && Math.abs(vlong) < 0.8) {
      this.reverseHold += dt; if (this.reverseHold > 0.25) { this.gear = -1; }
    } else if (this.gear < 0 && inp.throttle > 0.5 && Math.abs(vlong) < 0.8) { this.gear = 1; this.reverseHold = 0; }
    else if (inp.brake < 0.1) this.reverseHold = 0;
    if (this.gear < 0) { const t = throttle; throttle = brake * (vlong > -7 ? 0.6 : 0); brake = t; }
    if (this.drift.on) brake *= 0.25;   // a brake tap starts the drift, it does not stop the car

    const F = [0, -9.81 * S.mass, 0], T = [0, 0, 0];
    const up = this.up, fwd = this.forward;
    const applyAt = (f, p) => { F[0] += f[0]; F[1] += f[1]; F[2] += f[2]; const t = v3.cross(v3.sub(p, this.pos), f); T[0] += t[0]; T[1] += t[1]; T[2] += t[2]; };

    // engine & driveline
    const ratio = this.gear > 0 ? S.gears[this.gear - 1] * S.final : -S.reverse * S.final;
    const dsr = S.driveSplitRear;
    const drivenOmega = (this.wheels[2].omega + this.wheels[3].omega) * 0.5 * dsr + (this.wheels[0].omega + this.wheels[1].omega) * 0.5 * (1 - dsr);
    const wheelRpm = Math.abs(drivenOmega * ratio) * 60 / (2 * Math.PI);
    this.rpm = Math.max(S.idle + throttle * S.redline * 0.3 * Math.max(0, 1 - wheelRpm / (S.redline * 0.43)), wheelRpm);
    let engT = S.torqueAt(Math.min(this.rpm, S.redline + 1)) * throttle;
    if (this.rpm >= S.redline) engT = 0;
    // soft limiter at the vehicle's top speed times the surface's top-speed factor
    const cap = S.vTop * this.surface.top * (this.nitroOn ? 1.1 : 1);
    if (this.gear > 0 && vlong > cap * 0.97) engT *= clamp((cap - vlong) / (cap * 0.03), 0, 1);
    if (this.tractionControl && !this.drift.on) {
      const slip = Math.max(...this.wheels.map((w) => w.slip));
      if (slip > 0.12) engT *= Math.max(0.25, 1 - (slip - 0.12) * 4);
    }
    const axleT = engT * ratio * S.drivelineEff;
    this.shiftTimer -= dt;
    const roadRpm = Math.abs(vlong) / S.radius * Math.abs(ratio) * 60 / (2 * Math.PI);
    if (this.gear > 0 && this.shiftTimer <= 0) {
      if (roadRpm > S.redline * 0.93 && this.gear < S.gears.length) { this.gear++; this.shiftTimer = 0.3; }
      else if (this.gear > 1 && roadRpm < S.redline * 0.37) { this.gear--; this.shiftTimer = 0.25; }
    }

    const ease = (x) => x * x * (3 - 2 * x);
    this.slideK = this.drift.on ? Math.max(this.slideK * 0.98, ease(Math.min(1, this.drift.t / DRIFT.blendIn)))
      : this.donut.on ? Math.min(1, this.slideK + dt * 2.2) : Math.max(0, this.slideK - dt * (this.donut.exit > 0 ? 6 : 2.2));
    const ar = [this.wheels[0].comp - this.wheels[1].comp, this.wheels[2].comp - this.wheels[3].comp];
    // grip: a bit higher at low speed (forgiving), the shared drift lowers it while sliding so the tyres don't fight the assist
    const lowSpeedGrip = 1 + DRIFT.lowGrip * Math.max(0, 1 - spd / 20);
    let nContact = 0, surfTop = 0, surfMu = 0, water = 0, kinds = {};

    this.wheels.forEach((wh, i) => {
      const mount = v3.add(this.pos, qrot(this.q, wh.p));
      const steers = S.rearSteer ? !wh.front : wh.front;
      wh.steer = steers ? (S.rearSteer ? -sm.steer : sm.steer) : 0;
      const g = this.world.ground(mount[0], mount[2], mount[1] + 0.6);
      wh.contact = false; wh.load = 0; wh.skid = 0; wh.surf = null;
      let len = S.rest;
      if (g) {
        const dist = (mount[1] - g.h) / Math.max(0.3, up[1]);
        len = dist - S.radius;
        if (len < S.rest) wh.contact = true;
      }
      wh.prevComp = wh.comp;
      wh.comp = wh.contact ? Math.min(S.rest - len, S.rest + 0.05) : Math.max(0, wh.comp - dt * 3);
      const wheelCentre = v3.sub(mount, v3.mul(up, Math.max(S.rest - wh.comp, 0)));
      const tDrive = (wh.front ? (1 - dsr) : dsr) * axleT * 0.5;
      const tBrake = brake * (wh.front ? S.brakeFront : S.brakeRear) * 0.5 + (!wh.front ? inp.handbrake * S.handbrake * 0.5 : 0);
      if (!wh.contact) {
        wh.omega += tDrive / S.wheelI * dt;
        const db = tBrake / S.wheelI * dt; wh.omega = Math.abs(wh.omega) <= db ? 0 : wh.omega - Math.sign(wh.omega) * db;
        wh.slip = 0; wh.spin += wh.omega * dt; return;
      }
      const s = g.s || { top: 1, mu: 1, kind: 'road' };
      wh.surf = s; nContact++; surfTop += s.top; surfMu += s.mu; kinds[s.kind] = (kinds[s.kind] || 0) + 1;
      if (s.kind === 'water') water++;
      const n = g.n;
      const compRate = (wh.comp - wh.prevComp) / dt;
      let fs = S.k * wh.comp + (compRate > 0 ? S.c : S.cRebound) * compRate + S.antiRoll * (i % 2 === 0 ? 1 : -1) * ar[i < 2 ? 0 : 1];
      if (wh.comp > S.maxComp) fs += (wh.comp - S.maxComp) * S.k * 10;
      fs = Math.max(0, fs);
      applyAt(v3.mul(up, fs), mount);
      const Fz = fs * Math.max(0, v3.dot(up, n)) + 1;
      wh.load = Fz;
      const cs = Math.cos(wh.steer), sn = Math.sin(wh.steer);
      const wf = v3.add(v3.mul(fwd, cs), v3.mul(this.right, -sn));
      let lf = v3.sub(wf, v3.mul(n, v3.dot(wf, n))); lf = v3.norm(lf);
      const ls = v3.norm(v3.cross(n, lf));
      const cp = v3.sub(wheelCentre, v3.mul(n, S.radius));
      const rel = v3.sub(cp, this.pos);
      const vc = v3.add(this.vel, v3.cross(this.w, rel));
      const vL = v3.dot(vc, lf), vS = v3.dot(vc, ls);
      const mu = S.mu * s.mu * lowSpeedGrip;
      // slideK eases from 0 to 1 as a drift builds up and back to 0 after it, so grip never drops or returns in one step
      const latK = 1 - (1 - (wh.front ? 0.3 : 0.12)) * this.slideK;
      const alpha = Math.atan2(vS, Math.max(Math.abs(vL), 3.0));
      let Fy = -mu * latK * Fz * Math.sin(1.45 * Math.atan(8.5 * alpha));
      const denom = Math.max(Math.abs(vL), 3.0);
      const kappa = (wh.omega * S.radius - vL) / denom;
      const B = 11, C = 1.6, D = mu * Fz * (wh.front ? 1 : 1 - 0.65 * this.slideK);
      const fx0 = D * Math.sin(C * Math.atan(B * kappa));
      const dFdk = D * Math.cos(C * Math.atan(B * kappa)) * C * B / (1 + B * B * kappa * kappa);
      const dFdw = dFdk * S.radius / denom;
      const h = dt / S.wheelI;
      const omegaFree = (wh.omega + h * (tDrive - S.radius * (fx0 - dFdw * wh.omega))) / (1 + h * S.radius * dFdw);
      const db = tBrake * h;
      wh.omega = Math.abs(omegaFree) <= db ? 0 : omegaFree - Math.sign(omegaFree) * db;
      const kap2 = (wh.omega * S.radius - vL) / denom;
      let Fx = D * Math.sin(C * Math.atan(B * kap2)) - Math.sign(vL) * S.rollRes * Fz;
      wh.slip = Math.abs(kap2);
      const ft = Math.hypot(Fx, Fy), fmax = mu * Fz * 1.05;
      if (ft > fmax) { Fx *= fmax / ft; Fy *= fmax / ft; }
      wh.skid = Math.min(1, Math.max(0, Math.abs(alpha) * 4 - 0.6, wh.slip * 3 - 0.45));
      if ((this.drift.on || this.donut.on) && !wh.front) wh.skid = Math.max(wh.skid, this.slideK);
      applyAt(v3.add(v3.mul(lf, Fx), v3.mul(ls, Fy)), cp);
      wh.spin += wh.omega * dt;
    });
    if (nContact) {
      this.surface = { top: surfTop / nContact, mu: surfMu / nContact, kind: Object.entries(kinds).sort((a, b) => b[1] - a[1])[0][0] };
    }
    this.onWater = water >= 2;
    this.contacts = nContact;

    // aero (downforce adds grip at speed, mostly for the Exotic class)
    const drag = v3.mul(this.vel, -0.5 * 1.2 * S.cdA * spd);
    F[0] += drag[0]; F[1] += drag[1]; F[2] += drag[2];
    const down = v3.mul(up, -0.5 * 1.2 * S.clA * spd * spd); F[0] += down[0]; F[1] += down[1]; F[2] += down[2];
    // above the surface's top speed (grass, gravel, ...) the car is slowed down to it
    if (nContact && vlong > S.vTop * this.surface.top * 1.02 && !this.nitroOn) {
      const over = vlong - S.vTop * this.surface.top;
      const f = v3.mul(fwd, -S.mass * Math.min(6, over * 0.8)); F[0] += f[0]; F[2] += f[2];
    }

    // tilt assist (arcade): bikes are held upright (their lean is only visual); every other vehicle is only helped once
    // it tilts more than ~8° from level, so hard corners, drift exits and kerbs never tip it over or onto its nose
    {
      const ax = v3.cross(up, [0, 1, 0]), sinA = v3.len(ax);
      const fz = this.forward, rollRate = v3.dot(this.w, fz);
      if (S.bike) {   // roll held at zero
        const rollErr = v3.dot(up, this.right), kR = S.inertia[2] * 90, cR = S.inertia[2] * 16;
        const tq = v3.mul(fz, -(rollErr * kR + rollRate * cR)); T[0] += tq[0]; T[1] += tq[1]; T[2] += tq[2];
      }
      const thr = S.bike ? 0.05 : 0.14, ang = Math.asin(Math.min(1, sinA)) + (up[1] < 0 ? Math.PI / 2 : 0);
      if (ang > thr && sinA > 1e-4) {
        const n = v3.mul(ax, 1 / sinA), Ib = (S.inertia[0] + S.inertia[2]) / 2;
        const wt = v3.dot(this.w, n);
        const tq = v3.mul(n, Ib * (40 * (ang - thr) - 8 * Math.min(0, wt)));
        T[0] += tq[0]; T[1] += tq[1]; T[2] += tq[2];
      }
    }

    // integrate
    this.vel = v3.add(this.vel, v3.mul(F, dt / S.mass));
    this.w = v3.add(this.w, v3.mul(this.invI(T), dt));
    this.w = v3.mul(this.w, 1 - 0.05 * dt);
    this.arcadeAssist(dt, nContact);
    this.pos = v3.add(this.pos, v3.mul(this.vel, dt));
    const wq = [this.w[0], this.w[1], this.w[2], 0];
    const dq = qmul(wq, this.q);
    this.q = qnorm(this.q.map((c, k) => c + 0.5 * dt * dq[k]));
    this.collide(dt);
    // visual lean for bikes: into the turn, deeper with speed
    const latAcc = this.w[1] * Math.hypot(this.vel[0], this.vel[2]);
    this.lean += (clamp(-latAcc / 9.81, -0.75, 0.75) - this.lean) * Math.min(1, dt * 6);
  }

  // ---------------------------------------------------------------- the shared drift system
  updateDriftState(dt, spd) {
    const inp = this.input, D = this.drift, S = this.S;
    const st = inp.steer;
    // brake tap: press and release within the tap window while steering
    if (inp.brake > 0.5 && this.prevBrake <= 0.5) this.brakeDownT = 0;
    if (this.brakeDownT >= 0) this.brakeDownT += dt;
    let tap = false;
    if (inp.brake <= 0.5 && this.prevBrake > 0.5) { tap = this.brakeDownT >= 0 && this.brakeDownT < DRIFT.tapWindow; this.brakeDownT = -1; }
    this.prevBrake = inp.brake;
    this.beta = this.bodySlip();
    const minSpd = DRIFT.minSpeed * (1.25 - S.driftAssist * 0.35);
    // donut: Space held while standing still or rolling slowly spins the vehicle round on the spot (front stays, rear
    // swings out), steering picks the direction; the countdown and the garage hold the handbrake without making one
    if (Math.abs(st) > 0.2) this.lastSteerDir = Math.sign(st);
    const N = this.donut;
    if (!N.on && !D.on && inp.handbrake > 0.5 && !inp.hold && spd < minSpd && (this.contacts ?? 4) >= 2) { N.on = true; N.t = 0; N.dir = this.lastSteerDir; }
    if (N.on) {
      N.t += dt;
      if (Math.abs(st) > 0.2) N.dir = Math.sign(st);
      if (inp.handbrake <= 0.5 || inp.hold || spd > minSpd * 1.6 || (this.contacts ?? 4) < 2) { N.on = false; N.exit = 0.35; }
      return;
    }
    if (!D.on) {
      const want = (inp.handbrake > 0.5 || tap) && Math.abs(st) > 0.2 && spd > minSpd && this.speed > 0 && (this.contacts ?? 4) >= 2;
      if (want) { D.on = true; D.dir = Math.sign(st); D.spd = Math.hypot(this.vel[0], this.vel[2]); D.t = 0; D.fade = 0; }
      return;
    }
    D.t += dt;
    // drift linking: a hard counter-steer with Space held flips the drift to the other side instead of ending it
    D.flip = Math.max(0, (D.flip || 0) - dt);
    if (inp.handbrake > 0.5 && st * D.dir < -DRIFT.linkSteer && D.t > 0.3 && D.flip <= 0) { D.dir = -D.dir; D.flip = 0.6; D.t = Math.max(D.t, DRIFT.blendIn); }
    const into = st * D.dir;                                     // +1 steering into the drift, -1 counter-steering
    // hands off (25 Dec): with no steering into the drift and Space released, the angle eases back to zero and the
    // car straightens out smoothly; steering into it again (or holding Space) keeps the drift going
    const letGo = into < 0.15 && inp.handbrake <= 0.5;
    D.fade = letGo ? Math.min(1, (D.fade || 0) + dt / DRIFT.releaseTime) : Math.max(0, (D.fade || 0) - dt * 3);
    // throttle: full throttle widens the angle by throttleDeg, lifting off narrows it by the same
    const thrK = clamp((this.smooth.throttle - 0.5) * 2, -1, 1);
    const base = into >= 0 ? DRIFT.holdDeg + (DRIFT.intoDeg - DRIFT.holdDeg) * into : DRIFT.holdDeg * (1 + into * 1.15);
    const fadeK = 1 - D.fade * D.fade * (3 - 2 * D.fade);
    D.angle = Math.max(0, base + (into >= -0.2 ? thrK * DRIFT.throttleDeg : 0)) * DEG * fadeK;
    const endAngle = (D.angle < DRIFT.exitDeg * DEG || D.fade >= 1) && Math.abs(this.beta) < DRIFT.exitDeg * DEG && D.t > 0.25;
    if (endAngle || spd < 6 || this.speed < 0 || this.gear < 0) D.on = false;
  }

  arcadeAssist(dt, nContact) {
    const D = this.drift, S = this.S;
    if (nContact < 2) return;                                    // airborne: no assist
    const hv = [this.vel[0], this.vel[2]], hs = Math.hypot(hv[0], hv[1]);
    const beta = this.bodySlip();
    // letting go of Space ends a donut crisply: the spin stops within about a quarter second, facing where you let go
    if (this.donut.exit > 0) {
      this.donut.exit -= dt; this.w[1] *= 1 - Math.min(1, dt * 10);
      const k = Math.min(1, dt * 6), f = this.forward, fv = this.vel[0] * f[0] + this.vel[2] * f[2];
      this.vel[0] += (f[0] * fv - this.vel[0]) * k; this.vel[2] += (f[2] * fv - this.vel[2]) * k;
    }
    if (this.donut.on) {
      const N = this.donut, f = this.forward;
      const x = Math.min(1, N.t / DRIFT.donutIn), ramp = x * x * (3 - 2 * x);     // eased start
      const want = N.dir * DRIFT.donutYaw * ramp;
      this.w[1] += clamp((want - this.w[1]) * dt * 8, -9 * dt, 9 * dt);
      // the front axle is the pivot: the centre of mass swings round it, plus a little push with the throttle
      const zF = Math.max(...S.wheels.filter((w) => w.front).map((w) => w.p[2])), wy = this.w[1];
      const push = this.input.throttle * 2.5;
      const tx = -zF * wy * f[2] + f[0] * push, tz = zF * wy * f[0] + f[2] * push;
      const k = Math.min(1, dt * 5 * (0.3 + 0.7 * ramp));
      this.vel[0] += (tx - this.vel[0]) * k; this.vel[2] += (tz - this.vel[2]) * k;
      return;
    }
    if (D.on) {
      // the drift builds up over DRIFT.blendIn: the angle it aims for grows smoothly from zero (25 Dec: entries were too sudden)
      const k = this.slideK;
      const target = D.dir * D.angle * k;
      // the velocity carves towards where the nose points: this is what turns the car through the corner
      // lifting off and braking tighten the line (the velocity carves round faster)
      const inp = this.input, thr = this.smooth.throttle;
      const tight = 1 + DRIFT.liftTighten * clamp((0.5 - thr) * 2, 0, 1) + DRIFT.brakeTighten * (inp.brake > 0.3 ? 1 : 0);
      const kc = clamp(1.7 - hs / 60, 0.7, 1.6) * tight;
      const carve = kc * beta;
      // yaw: steer towards the target angle. Setting the yaw rate directly makes every vehicle, light or heavy, rotate
      // at the same rate; drift assist (0.6–0.8) makes the entry a touch quicker
      const entry = 0.85 + (S.driftAssist - 0.6) * 0.75;
      const wantYaw = carve + 3.0 * entry * (target - beta);
      const dw = (wantYaw - this.w[1]) * Math.min(1, dt * 6), cap = (D.flip > 0 ? DRIFT.linkYawAccel : DRIFT.yawAccel) * dt;
      this.w[1] += clamp(dw, -cap, cap);
      // speed: the same share lost for every vehicle, set by the inputs
      const loss = inp.brake > 0.5 ? DRIFT.lossBrake : inp.handbrake > 0.5 ? DRIFT.lossHandbrake : inp.throttle > 0.3 ? DRIFT.lossOn : DRIFT.lossOff;
      D.spd = Math.min(D.spd * (1 - loss * k * dt) + (this.nitroOn ? 7 * dt : 0), S.vTop * this.surface.top * (this.nitroOn ? 1.1 : 1));
      const sp = hs + (D.spd - hs) * Math.min(1, k * dt * 8);
      const ang = Math.atan2(hv[0], hv[1]) + carve * dt;
      this.vel[0] = Math.sin(ang) * sp; this.vel[2] = Math.cos(ang) * sp;
      return;
    }
    // hands off the wheel: the rotation dies away over about half a second, so the vehicle settles and runs straight
    if (hs > 5 && Math.abs(this.smooth.steerN) < 0.05 && this.input.handbrake < 0.5 && !this.wallAlign) this.w[1] *= 1 - Math.min(1, dt * DRIFT.settle);
    // yaw stabilisation outside a drift: a slide past ~10° is gently caught, unless the handbrake is held
    if (hs > 6 && this.input.handbrake < 0.5) {
      const lim = DRIFT.catchDeg * DEG, ex = beta - clamp(beta, -lim, lim);
      if (ex !== 0) this.w[1] -= ex * 6 * dt * 1.0;
      // the car also follows its nose a little more than a real one would
      const ang = Math.atan2(hv[0], hv[1]) + clamp(beta, -0.3, 0.3) * 0.6 * dt;
      this.vel[0] = Math.sin(ang) * hs; this.vel[2] = Math.cos(ang) * hs;
    }
    // after a wall hit, turn the car slightly to follow the wall
    if (this.wallAlign) {
      const W = this.wallAlign; W.t -= dt;
      const h = Math.atan2(this.forward[0], this.forward[2]);
      const err = wrap(W.dir - h);
      if (Math.abs(err) < 1.2) this.w[1] += (err * 3 - this.w[1]) * Math.min(1, dt * 6);
      if (W.t <= 0) this.wallAlign = null;
    }
  }

  // ---------------------------------------------------------------- collisions
  collide(dt) {
    const S = this.S, hw = S.halfW, hl = S.halfL, pts = [];
    const segs = Math.max(4, Math.round(hl * 2 / 1.1));
    const bz = S.boxZ || 0;   // the model's middle relative to the centre of mass
    for (let k = 0; k <= segs; k++) { const z = -hl + 2 * hl * k / segs + bz; pts.push([-hw, 0.05, z], [hw, 0.05, z]); }
    pts.push([0, 0.05, hl + bz], [0, 0.05, -hl + bz]);
    const W = this.world, margin = 0.05, m = S.mass;
    let hit = 0;
    for (const bp of pts) {
      const p = v3.add(this.pos, qrot(this.q, bp));
      const contacts = [];
      const s = W.sdf(p[0], p[2]);
      if (s.d < margin) contacts.push({ pen: margin - s.d, n: [s.gx, 0, s.gz] });
      const rr = Math.hypot(p[0], p[2]);
      if (rr > W.R - margin) contacts.push({ pen: rr - (W.R - margin), n: [-p[0] / rr, 0, -p[2] / rr] });
      for (const c of contacts) {
        const nl = Math.hypot(c.n[0], c.n[2]); if (nl < 1e-6) continue;
        const n = [c.n[0] / nl, 0, c.n[2] / nl];
        const r = v3.sub(p, this.pos);
        const vp = v3.add(this.vel, v3.cross(this.w, r));
        const vn = v3.dot(vp, n);
        this.pos = v3.add(this.pos, v3.mul(n, Math.min(c.pen, 0.5) * 0.6));
        if (vn < 0) {
          // walls slow without bouncing: the speed into the wall goes, most of the speed along it stays
          const vin = -v3.dot(this.vel, n);
          const vt = v3.sub(this.vel, v3.mul(n, -vin)), vtl = v3.len(vt);
          // keeps 60–85% of the speed along the wall: more on a glancing hit, less on a steep one; scraping costs nothing
          const keep = vin > 1 && vtl > 1e-3 ? clamp(0.95 - 0.35 * vin / vtl, 0.6, 0.88) : 1;
          this.vel = v3.mul(vt, keep);
          const rn = v3.cross(r, n);
          const k = 1 / m + v3.dot(n, v3.cross(this.invI(rn), r));
          const dw = this.invI(v3.cross(r, v3.mul(n, -vn / k)));
          this.w = v3.add(this.w, [dw[0] * 0.1, dw[1] * 0.25, dw[2] * 0.1]);
          if (vtl > 3) this.wallAlign = { dir: Math.atan2(vt[0], vt[2]), t: 0.35 };
          if (vin > 9) this.drift.on = false;
          if (this.drift.on) this.drift.spd = Math.min(this.drift.spd, Math.hypot(this.vel[0], this.vel[2]));
          this.impact = Math.max(this.impact, vin);
          hit++;
        }
      }
    }
    // poles, trees, bollards: circle vs. the vehicle's rectangle (seen from above)
    {
      const fw = this.forward;
      const f2 = [fw[0], fw[2]], fl = Math.hypot(f2[0], f2[1]) || 1; f2[0] /= fl; f2[1] /= fl;
      const r2 = [-f2[1], f2[0]];
      for (const c of W.circles(this.pos[0], this.pos[2], hl + 2)) {
        const dx = c[0] - this.pos[0], dz = c[1] - this.pos[2];
        const lz = dx * f2[0] + dz * f2[1], lx = dx * r2[0] + dz * r2[1];
        if (Math.abs(lz) > hl + c[2] + 0.1 || Math.abs(lx) > hw + c[2] + 0.1) continue;
        const cz = Math.max(-hl, Math.min(hl, lz)), cx = Math.max(-hw, Math.min(hw, lx));
        let nx, nz, pen;
        if (cz === lz && cx === lx) {
          const ex = hw - Math.abs(lx), ez = hl - Math.abs(lz);
          if (ex < ez) { nx = -Math.sign(lx) * r2[0]; nz = -Math.sign(lx) * r2[1]; pen = ex + c[2]; }
          else { nx = -Math.sign(lz) * f2[0]; nz = -Math.sign(lz) * f2[1]; pen = ez + c[2]; }
        } else {
          const ddx = lx - cx, ddz = lz - cz, dl = Math.hypot(ddx, ddz);
          if (dl >= c[2]) continue;
          pen = c[2] - dl;
          nx = -(ddx * r2[0] + ddz * f2[0]) / (dl || 1); nz = -(ddx * r2[1] + ddz * f2[1]) / (dl || 1);
        }
        const wp = [this.pos[0] + cx * r2[0] + cz * f2[0], this.pos[1], this.pos[2] + cx * r2[1] + cz * f2[1]];
        this.pos = v3.add(this.pos, [nx * Math.min(pen, 0.5) * 0.8, 0, nz * Math.min(pen, 0.5) * 0.8]);
        const r = v3.sub(wp, this.pos), vp = v3.add(this.vel, v3.cross(this.w, r)), n = [nx, 0, nz], vn = v3.dot(vp, n);
        if (vn < 0) {
          const rn = v3.cross(r, n), k = 1 / m + v3.dot(n, v3.cross(this.invI(rn), r));
          const j = -(1 + (vn < -3 ? 0.15 : 0.03)) * vn / k; const imp = v3.mul(n, j);
          this.vel = v3.add(this.vel, v3.mul(imp, 1 / m));
          const dw = this.invI(v3.cross(r, imp)); this.w = v3.add(this.w, [dw[0] * 0.1, dw[1] * 0.6, dw[2] * 0.1]);
          if (-vn > 9) this.drift.on = false;
          if (this.drift.on) this.drift.spd = Math.min(this.drift.spd, Math.hypot(this.vel[0], this.vel[2]));
          this.impact = Math.max(this.impact, -vn); hit++;
        }
      }
    }
    // chassis against the ground (roofs, bumpers, undertray)
    const top = Math.min(S.height - (S.yCg ?? 0.5) - 0.2, 3.5), lo = -Math.min(0.32, (S.yCg ?? 0.5) - 0.12);
    for (const bp of [[-hw, lo, hl + bz], [hw, lo, hl + bz], [-hw, lo, -hl + bz], [hw, lo, -hl + bz], [-hw * 0.78, top, hl * 0.27 + bz], [hw * 0.78, top, hl * 0.27 + bz], [-hw * 0.78, top, -hl * 0.53 + bz], [hw * 0.78, top, -hl * 0.53 + bz]]) {
      const p = v3.add(this.pos, qrot(this.q, bp));
      const g = W.ground(p[0], p[2], p[1] + 1.2);
      if (!g || p[1] >= g.h) continue;
      const n = g.n, pen = g.h - p[1];
      this.pos = v3.add(this.pos, v3.mul(n, Math.min(pen, 0.4) * 0.8));
      const r = v3.sub(p, this.pos), vp = v3.add(this.vel, v3.cross(this.w, r)), vn = v3.dot(vp, n);
      if (vn < 0) {
        const rn = v3.cross(r, n); const k = 1 / m + v3.dot(n, v3.cross(this.invI(rn), r));
        const j = -1.2 * vn / k; let imp = v3.mul(n, j);
        const vt = v3.sub(vp, v3.mul(n, vn)), vtl = v3.len(vt);
        if (vtl > 1e-3) imp = v3.add(imp, v3.mul(vt, -Math.min(vtl * m, 0.6 * j) / vtl));
        this.vel = v3.add(this.vel, v3.mul(imp, 1 / m));
        this.w = v3.add(this.w, this.invI(v3.cross(r, imp)));
        hit++;
      }
    }
    return hit;
  }
}
