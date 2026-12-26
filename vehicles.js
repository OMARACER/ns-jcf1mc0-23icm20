import { MODELS } from './models.js';

// OMA NIGHT SHIFT: the 26 game-ready vehicles, their tuning (from the proposal doc) and the physics spec built from it.
// Columns: name, type, class, drive, mass kg, peak torque Nm, top speed km/h, grip, drift assist,
//          length m, width m, wheelbase m. Lengths and wheelbases are real-world values; the GLB's own wheel
//          positions replace them once the models are loaded (see vehicles.json in VEHICLES\GAME_READY).
const T = [
  ['VW Beetle 1968', 'Cars', 'Street', 'Rear', 840, 150, 170, 0.95, 0.8, 4.08, 1.54, 2.42],
  ['VW Golf GTI 1976', 'Cars', 'Street', 'Front', 810, 170, 185, 1.00, 0.7, 3.70, 1.61, 2.40],
  ['Mini 1000', 'Cars', 'Street', 'Front', 620, 120, 160, 1.05, 0.7, 3.05, 1.40, 2.04],
  ['DMC DeLorean 1981', 'Cars', 'Street', 'Rear', 1230, 230, 185, 0.95, 0.7, 4.27, 1.99, 2.41],
  ['Alfa Romeo 33 Stradale 1967', 'Cars', 'Sport', 'Rear', 700, 250, 250, 1.10, 0.7, 3.97, 1.71, 2.35],
  ['BMW M3 E30', 'Cars', 'Sport', 'Rear', 1200, 290, 240, 1.05, 0.8, 4.36, 1.68, 2.56],
  ['Porsche 911 930 Turbo 1975', 'Cars', 'Sport', 'Rear', 1200, 380, 255, 1.05, 0.8, 4.29, 1.78, 2.27],
  ['Toyota Supra A80 1993', 'Cars', 'Sport', 'Rear', 1500, 450, 265, 1.05, 0.8, 4.52, 1.81, 2.55],
  ['Nissan Skyline GT-R R34', 'Cars', 'Sport', 'All', 1560, 420, 260, 1.15, 0.7, 4.60, 1.79, 2.67],
  ['Dodge Challenger SRT Demon', 'Cars', 'Sport', 'Rear', 1900, 600, 270, 0.95, 0.8, 5.02, 1.92, 2.95],
  ['Ferrari F40', 'Cars', 'Exotic', 'Rear', 1100, 570, 320, 1.20, 0.7, 4.36, 1.97, 2.45],
  ['Jaguar XJ220 1991', 'Cars', 'Exotic', 'Rear', 1470, 640, 335, 1.15, 0.7, 4.93, 2.22, 2.64],
  ['Lamborghini Countach LPI 800-4', 'Cars', 'Exotic', 'All', 1600, 720, 335, 1.25, 0.7, 4.87, 2.10, 2.70],
  ['McLaren P1', 'Cars', 'Exotic', 'Rear', 1450, 800, 340, 1.30, 0.7, 4.59, 1.95, 2.67],
  ['McLaren MP4-5 F1', 'Cars', 'Exotic', 'Rear', 540, 400, 330, 1.45, 0.6, 4.40, 2.00, 2.90],
  ['Suzuki Carry', 'Trucks', 'Street', 'Rear', 850, 140, 150, 0.90, 0.8, 3.40, 1.48, 1.90],
  ['Chevrolet C10 1963', 'Trucks', 'Street', 'Rear', 1700, 400, 180, 0.90, 0.8, 4.90, 1.90, 2.92],
  ['Iveco Daily 2014', 'Trucks', 'Street', 'Rear', 2800, 430, 165, 0.85, 0.6, 5.50, 2.00, 3.52],
  ['New Bus for London', 'Trucks', 'Street', 'Rear', 12000, 1500, 140, 0.80, 0.6, 11.20, 2.55, 5.90],
  ['Mercedes G-Wagon W463', 'Trucks', 'Sport', 'All', 2500, 700, 230, 1.00, 0.7, 4.82, 1.93, 2.85],
  ['Vespa', 'Bikes', 'Street', 'Rear', 200, 30, 130, 0.95, 0.6, 1.80, 0.70, 1.30],
  ['Tuk Tuk', 'Bikes', 'Street', 'Rear', 450, 60, 120, 0.85, 0.8, 2.70, 1.30, 2.00],
  ['Forklift', 'Bikes', 'Street', 'Front (rear steer)', 2600, 250, 110, 1.00, 0.7, 3.20, 1.20, 1.65],
  ['Chopper', 'Bikes', 'Street', 'Rear', 350, 120, 175, 0.95, 0.7, 2.50, 0.90, 1.80],
  ['Honda Shadow RS 2010', 'Bikes', 'Street', 'Rear', 330, 65, 180, 1.00, 0.6, 2.40, 0.90, 1.60],
  ['Yamaha R6', 'Bikes', 'Sport', 'Rear', 270, 70, 260, 1.10, 0.6, 2.04, 0.70, 1.38],
];

export const TYPES = ['Cars', 'Trucks', 'Bikes'];
export const CLASSES = ['Street', 'Sport', 'Exotic'];

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

// the game shows the names from vehicles.json (renamed 22 Dec); the tuning rows keep the doc's names
export const VEHICLES = T.map(([tune, type, cls, drive, mass, torque, top, grip, drift, L, W, wb]) => {
  const M = MODELS[tune];
  return {
    id: slug(M ? M.file : tune), name: M ? M.name : tune, tune, type, cls, drive, mass, torque, top, grip, drift,
    L: M ? M.dims[2] : L, W: M ? M.dims[0] : W, H: M ? M.dims[1] : null, wb: M ? M.wb : wb, model: M || null,
    bike: type === 'Bikes' && !/tuk|forklift/i.test(tune),          // two-wheelers lean; Tuk Tuk and Forklift do not
    threeWheel: /tuk/i.test(tune), rearSteer: /rear steer/i.test(drive),
  };
});

// the three bars in the garage, each rated across all 26 vehicles (0..1)
{
  const driveK = (d) => (d === 'All' ? 1.12 : /Front/.test(d) ? 0.9 : 1.0);
  const acc = VEHICLES.map((v) => v.torque / v.mass * driveK(v.drive));
  const hnd = VEHICLES.map((v) => v.grip * (1.6 - Math.min(0.9, v.mass / 4000)) * (1.25 - Math.min(0.5, v.wb / 12)));
  const lo = (a) => Math.min(...a), hi = (a) => Math.max(...a);
  VEHICLES.forEach((v, i) => {
    v.bars = {
      top: Math.max(0, Math.min(1, (v.top - 110) / (340 - 110))),
      acc: 0.08 + 0.92 * (Math.sqrt(acc[i]) - Math.sqrt(lo(acc))) / (Math.sqrt(hi(acc)) - Math.sqrt(lo(acc))),
      hnd: 0.08 + 0.92 * (hnd[i] - lo(hnd)) / (hi(hnd) - lo(hnd)),
    };
  });
}

// allowed = type ticked AND class ticked. Each tick is independent: Exotic on or off changes no other tick
// (there are no Exotic bikes or trucks, so with only Exotic ticked those types simply have nothing to pick).
export function allowed(v, ticks) { return !!(ticks.types[v.type] && ticks.classes[v.cls]); }
export function tick(ticks, group, key, on) {
  const t = { types: { ...ticks.types }, classes: { ...ticks.classes } };
  t[group][key] = on;
  if (!Object.values(t.types).some(Boolean)) t.types.Cars = true;           // never an empty garage
  if (!TYPES.some((ty) => t.types[ty] && CLASSES.some((c) => t.classes[c] && VEHICLES.some((v) => v.type === ty && v.cls === c)))) t.classes.Street = true;
  return t;
}

// ---------------------------------------------------------------- physics spec for the shared Vehicle class
export function buildSpec(v) {
  const g = 9.81, m = v.mass, vTop = v.top / 3.6;
  const bus = /bus/i.test(v.tune), big = m > 2400;
  const MW = v.model ? v.model.wheels : null;
  const r = MW ? MW.reduce((a, w) => a + w[2], 0) / MW.length
    : bus ? 0.50 : v.type === 'Trucks' ? (m > 2000 ? 0.40 : 0.36) : v.bike ? 0.31 : /forklift/i.test(v.tune) ? 0.30 : v.cls === 'Exotic' ? 0.34 : 0.32;
  // physics track: bikes get a narrow stance and are kept upright by the roll assist; they lean visually
  const halfTrack = v.bike ? 0.30 : Math.max(0.45, v.W / 2 - 0.13);
  const halfW = Math.max(0.35, v.W / 2), halfL = v.L / 2;
  const H = v.H || (bus ? 4.3 : v.type === 'Trucks' ? 2.0 : v.bike ? 1.3 : 1.25);
  const sag = bus ? 0.10 : 0.08, rest = bus ? 0.36 : 0.32;
  // centre of mass: between the axles, at a height that suits the vehicle (model frame: x left, y up from the ground, z forward)
  const hubs = MW ? MW.map((w) => w[1]) : [[halfTrack, r, v.wb / 2], [-halfTrack, r, v.wb / 2], [halfTrack, r, -v.wb / 2], [-halfTrack, r, -v.wb / 2]];
  const fr = hubs.filter((h, i) => (MW ? MW[i][0][0] === 'F' : i < 2)), rr = hubs.filter((h, i) => (MW ? MW[i][0][0] === 'R' : i >= 2));
  const zF = fr.reduce((a, h) => a + h[2], 0) / fr.length, zR = rr.reduce((a, h) => a + h[2], 0) / rr.length;
  const zCg = (zF + zR) / 2 - 0.02 * v.wb;
  const yCg = bus ? 1.25 : v.bike ? 0.55 : v.type === 'Trucks' ? Math.min(0.85, H * 0.36) : Math.min(0.55, H * 0.36);
  const hubY = hubs.reduce((a, h) => a + h[1], 0) / hubs.length;
  const py = (y) => y + rest - sag - yCg;            // suspension mount above each hub, relative to the centre of mass
  // physics wheels: four contact points. Two-wheelers use a narrow pair per axle (kept upright by the tilt assist),
  // the Tuk-Tuk a narrow front pair. `node` names the model's wheel each one drives.
  let wheels;
  if (v.bike || v.threeWheel) {
    const rx = v.threeWheel ? Math.abs(rr[0][0]) : halfTrack, fx = v.threeWheel ? 0.12 : halfTrack;
    wheels = [
      { p: [fx, py(hubY), zF - zCg], front: true, node: 'F' }, { p: [-fx, py(hubY), zF - zCg], front: true, node: 'F' },
      { p: [rx, py(hubY), zR - zCg], front: false, node: v.threeWheel ? 'RL' : 'R' }, { p: [-rx, py(hubY), zR - zCg], front: false, node: v.threeWheel ? 'RR' : 'R' }];
  } else if (MW) {
    wheels = MW.map(([n, c]) => ({ p: [c[0], py(c[1]), c[2] - zCg], front: n[0] === 'F', node: n }));
  } else {
    wheels = hubs.map((c, i) => ({ p: [c[0], py(c[1]), c[2] - zCg], front: i < 2, node: ['FL', 'FR', 'RL', 'RR'][i] }));
  }
  const k = m * g / 4 / sag;
  const c = 0.55 * 2 * Math.sqrt(k * m / 4);
  const redline = bus ? 3000 : v.type === 'Trucks' ? 5200 : /forklift/i.test(v.name) ? 3500 : /R6/.test(v.name) ? 14000 : v.bike ? 9000 : v.cls === 'Exotic' ? 8200 : 7000;
  const idle = Math.max(650, redline * 0.12);
  const gears = [3.4, 2.15, 1.55, 1.2, 0.97, 0.80];
  const final = redline * 0.97 * 2 * Math.PI / 60 * r / (gears[5] * vTop * 1.04);
  const peakAt = redline * 0.6;
  const torqueAt = (rpm) => (rpm > redline ? 0 : Math.max(v.torque * 0.45, v.torque * (1 - 0.55 * ((rpm - peakAt) / peakAt) ** 2)));
  const eff = 0.88;
  const driveSplitRear = v.drive === 'Rear' ? 1 : v.drive === 'All' ? 0.6 : 0;
  // drag sized so the engine just reaches the top speed in 6th; a soft limiter then holds it there
  const rpmTop = vTop / r * gears[5] * final * 60 / (2 * Math.PI);
  const fTop = torqueAt(rpmTop) * gears[5] * final * eff / r;
  const clA = v.cls === 'Exotic' ? 0.5 + (v.grip - 1.15) * 1.5 : 0.12;
  const cdA = Math.max(0.15, 0.7 * 2 * (fTop - 0.012 * m * g) / (1.2 * vTop * vTop));
  const sc = (x) => x * m / 1380 * r / 0.33;
  return {
    id: v.id, name: v.name, type: v.type, cls: v.cls, bike: v.bike, rearSteer: v.rearSteer,
    mass: m, inertia: [m * (v.L ** 2 + H ** 2) / 12, m * (v.L ** 2 + v.W ** 2) / 12 * 0.85, m * (v.W ** 2 + H ** 2) / 12],
    halfW, halfL, cgHeight: yCg, height: H, wheels, yCg, zCg, boxZ: -zCg, sag,
    radius: r, rest, maxComp: 0.24, k, c, cRebound: c * 0.8, antiRoll: k * (v.bike ? 0.9 : 0.21),
    wheelI: Math.max(0.35, 1.6 * (r / 0.33) ** 2 * Math.sqrt(m / 1380)), mu: v.grip, driveSplitRear,
    idle, redline, gears, reverse: 3.2, final, drivelineEff: eff, peakTorque: v.torque, torqueAt,
    brakeFront: sc(2600), brakeRear: sc(1500), handbrake: sc(3200), cdA, clA, rollRes: 0.012,
    vTop, driftAssist: v.drift, maxSteer: v.rearSteer ? 0.7 : bus ? 0.5 : 0.62,
  };
}
