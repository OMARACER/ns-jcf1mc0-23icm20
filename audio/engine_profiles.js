// ROFFA engine sound profiles. Pure data, no imports.
//
// Each profile describes how one kind of engine is synthesised (placeholder sound) and how it behaves.
// To use real recordings instead, add `samples` to a profile (see README, "Car sound"):
//   samples: { on: { 1000: 'audio/samples/v8/on_1000.ogg', ... }, off: { 1000: '.../off_1000.ogg', ... } }
// The RPM keys become the crossfade points; `on` is accelerating (on load), `off` is lifting off.
//
// Synthesis fields:
//   firing      firing angles in crank degrees over one engine cycle (720 for 4-stroke, 360 for 2-stroke)
//   banks       which exhaust bank each firing belongs to (0/1): uneven banks give the V8 burble
//   resonance   exhaust resonance in Hz per bank; decay = how long each pulse rings (s)
//   second      strength of the second resonance; jitter / ampVar = firing irregularity
//   noise       combustion roar (follows the pulses), noiseColor = its brightness (Hz), hiss = steady intake hiss
//   clatter     diesel injector knock; tone = overall low-pass (Hz); drive = distortion on load
//   offLevel    loudness of the lift-off sound relative to on load
// Behaviour fields: idle, redline (rpm), turbo 0..1, supercharger 0..1, pops = exhaust pops per second on lift-off,
//   volume, points = number of RPM loops.

const even = (n, span = 720) => Array.from({ length: n }, (_, i) => (i * span) / n);
const alt = n => Array.from({ length: n }, (_, i) => i % 2);

const BASE = {
  stroke: 4, banks: null, bankGain: [1, 1], second: 0.4, jitter: 0.02, ampVar: 0.08, noise: 0.35, noiseColor: 4000,
  hiss: 0.02, clatter: 0, tone: 6000, drive: 2, offLevel: 0.4, turbo: 0, supercharger: 0, pops: 8, volume: 1,
  points: 6, loopSeconds: 0.6,
};

export const PROFILES = {
  v8_muscle: { ...BASE, label: 'Cross-plane V8', firing: even(8), banks: [0, 1, 0, 0, 1, 0, 1, 1], bankGain: [1, 0.78],
    resonance: [78, 93], decay: 0.022, second: 0.35, jitter: 0.03, ampVar: 0.12, noise: 0.35, noiseColor: 2500,
    tone: 3600, drive: 2.4, idle: 750, redline: 6500, pops: 10 },
  v8_super: { label: 'Supercharged cross-plane V8', firing: even(8), banks: [0, 1, 0, 0, 1, 0, 1, 1] },   // filled below
  v8_flat_turbo: { ...BASE, label: 'Flat-plane twin-turbo V8', firing: even(8), banks: alt(8), resonance: [138, 150],
    decay: 0.012, second: 0.5, noise: 0.45, noiseColor: 5000, tone: 7000, drive: 2.0, idle: 1000, redline: 8000,
    turbo: 1, pops: 16 },
  v8_flat_na: { ...BASE, label: 'Flat-plane racing V8', firing: even(8), banks: alt(8), resonance: [160, 172],
    decay: 0.010, second: 0.55, noise: 0.4, noiseColor: 6000, tone: 8500, drive: 1.9, idle: 1100, redline: 9500, pops: 12 },
  v12: { ...BASE, label: 'V12', firing: even(12), banks: alt(12), resonance: [210, 226], decay: 0.008, second: 0.6,
    noise: 0.3, noiseColor: 6000, tone: 9000, drive: 1.7, idle: 1000, redline: 8500, pops: 8 },
  v10_f1: { ...BASE, label: 'F1 V10', firing: even(10), banks: alt(10), resonance: [300, 322], decay: 0.005, second: 0.7,
    noise: 0.25, noiseColor: 8000, tone: 12000, drive: 1.6, idle: 4000, redline: 13500, pops: 6, volume: 0.9 },
  i6_turbo: { ...BASE, label: 'Turbo straight-six', firing: even(6), resonance: [150], decay: 0.012, second: 0.45,
    noise: 0.35, noiseColor: 4500, tone: 7000, drive: 1.9, idle: 850, redline: 7500, turbo: 1, pops: 12 },
  v6_turbo: { ...BASE, label: 'Twin-turbo V6', firing: [0, 90, 240, 330, 480, 570], banks: alt(6), resonance: [120, 135],
    decay: 0.014, noise: 0.4, noiseColor: 4500, tone: 6000, drive: 2.1, idle: 900, redline: 7200, turbo: 1, pops: 12 },
  i4: { ...BASE, label: 'Four-cylinder', firing: even(4), resonance: [130], decay: 0.016, second: 0.4, noise: 0.4,
    noiseColor: 4000, tone: 6000, drive: 1.9, idle: 850, redline: 7200, pops: 8 },
  flat6_turbo: { ...BASE, label: 'Turbo flat-six', firing: even(6), banks: alt(6), resonance: [115, 126], decay: 0.016,
    noise: 0.4, noiseColor: 4000, tone: 5500, drive: 2.2, idle: 900, redline: 6800, turbo: 0.8, pops: 10 },
  flat4: { ...BASE, label: 'Air-cooled flat-four', firing: even(4), banks: alt(4), resonance: [95, 106], decay: 0.02,
    second: 0.3, noise: 0.55, noiseColor: 3000, hiss: 0.05, tone: 4000, drive: 2.6, idle: 850, redline: 4600, pops: 4 },
  vtwin: { ...BASE, label: 'V-twin', firing: [0, 315], banks: [0, 1], resonance: [70, 77], decay: 0.03, second: 0.3,
    jitter: 0.05, noise: 0.3, noiseColor: 2000, tone: 3000, drive: 2.8, idle: 900, redline: 5500, pops: 10 },
  i4_bike: { ...BASE, label: 'Sport-bike four', firing: even(4), resonance: [220], decay: 0.007, second: 0.6, noise: 0.3,
    noiseColor: 7000, tone: 10000, drive: 1.7, idle: 1300, redline: 16000, pops: 6 },
  two_stroke: { ...BASE, label: 'Two-stroke single', stroke: 2, firing: [0], resonance: [260], decay: 0.006, second: 0.8,
    noise: 0.7, noiseColor: 7000, hiss: 0.08, tone: 8000, drive: 3.0, idle: 1600, redline: 8500, offLevel: 0.5, pops: 2 },
  two_stroke_tuk: { ...BASE, label: 'Tuk-tuk two-stroke', stroke: 2, firing: [0], resonance: [200], decay: 0.008,
    second: 0.7, noise: 0.7, noiseColor: 5500, hiss: 0.08, tone: 6000, drive: 3.0, idle: 1400, redline: 6200,
    offLevel: 0.5, pops: 2 },
  i3_small: { ...BASE, label: 'Small three-cylinder', firing: [0, 240, 480], resonance: [110], decay: 0.018, noise: 0.45,
    noiseColor: 3500, tone: 4500, drive: 2.0, idle: 900, redline: 6200, pops: 3 },
  industrial: { ...BASE, label: 'Industrial four (LPG)', firing: even(4), resonance: [90], decay: 0.02, noise: 0.5,
    noiseColor: 3000, hiss: 0.04, tone: 3000, drive: 1.6, idle: 800, redline: 3000, pops: 0, offLevel: 0.5 },
  diesel_van: { ...BASE, label: 'Turbo-diesel four', firing: even(4), resonance: [85], decay: 0.02, clatter: 0.35,
    noise: 0.5, noiseColor: 3500, tone: 3000, drive: 2.0, idle: 750, redline: 4200, turbo: 0.5, pops: 0 },
  diesel_bus: { ...BASE, label: 'Bus diesel six', firing: even(6), resonance: [60], decay: 0.03, clatter: 0.3, noise: 0.5,
    noiseColor: 2500, tone: 2200, drive: 1.8, idle: 650, redline: 2600, turbo: 0.6, pops: 0, volume: 1.1 },
};
PROFILES.v8_super = { ...PROFILES.v8_muscle, ...PROFILES.v8_super, supercharger: 1, label: 'Supercharged cross-plane V8' };

// Vehicle file name (as in vehicles.json) -> profile, with optional per-vehicle overrides.
export const VEHICLE_PROFILE = {
  Black_Widow: ['vtwin'],
  Honda_Shadow_RS: ['vtwin', { redline: 6000, resonance: [76, 82] }],
  Dockyard_Forklift: ['industrial'],
  'Tuk-Tuk': ['two_stroke_tuk'],
  Turbo_Vespa: ['two_stroke'],
  Yamaha_R6: ['i4_bike'],
  Alfa_Romeo_Stradale: ['v8_flat_na'],
  BMW_M3_E30: ['i4', { redline: 7300, resonance: [140], tone: 7000 }],
  DMC_DeLorean: ['v6_turbo', { turbo: 0, redline: 6000, resonance: [105, 118], label: 'V6' }],
  Dodge_Challenger: ['v8_super'],
  Mini_1000: ['i4', { redline: 6000, resonance: [118], tone: 5000 }],
  'Nissan_Skyline_GT-R': ['i6_turbo', { resonance: [160] }],
  Porsche_911: ['flat6_turbo'],
  Toyota_Supra: ['i6_turbo'],
  Volkswagen_Beetle: ['flat4'],
  Volkswagen_Golf_GTI: ['i4', { redline: 6500 }],
  Ferrari_F40: ['v8_flat_turbo'],
  Jaguar_XJ220: ['v6_turbo'],
  Lamborghini_Countach: ['v12'],
  McLaren_Formula_1: ['v10_f1'],
  McLaren_P1: ['v8_flat_turbo', { resonance: [130, 142], tone: 6500 }],
  Chevrolet_C10: ['v8_muscle', { redline: 5500, resonance: [72, 86] }],
  Foster_City_Bus: ['diesel_bus'],
  'Mercedes_G-Wagon': ['v8_muscle', { turbo: 0.7, resonance: [84, 98] }],
  OMA_Van: ['diesel_van'],
  Suzuki_Carry: ['i3_small'],
};

/** Profile object for a vehicle file name (or a profile name). Unknown names get the four-cylinder. */
export function profileFor(name) {
  if (PROFILES[name]) return { name, ...PROFILES[name] };
  const [base, over] = VEHICLE_PROFILE[name] || ['i4'];
  return { name: over ? `${name}` : base, ...PROFILES[base], ...(over || {}) };
}
