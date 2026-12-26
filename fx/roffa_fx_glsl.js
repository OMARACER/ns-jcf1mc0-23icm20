// ROFFA FX shader code (plain GLSL strings, no imports).
// Shared by roffa_fx.js (three.js) and by any other renderer that wants the same look.

// Default dusk palette, authored in sRGB (what you see on screen before tone mapping).
export const SKY_DEFAULTS = {
  zenith:  '#090b22',   // dark navy overhead
  high:    '#1d1a52',   // indigo
  mid:     '#45307a',   // purple
  low:     '#83508b',   // mauve
  horizon: '#bd7090',   // dusty pink at the horizon
  ground:  '#1a1122',   // haze below the horizon
  sunset:  '#ff9c86',   // warm glow on one side of the horizon
};

// Uniforms: uZenith..uGround, uSunset are sRGB vec3. uSunsetDir is a normalized XZ direction.
export const SKY_GLSL = /* glsl */`
uniform vec3 uZenith, uHigh, uMid, uLow, uHorizon, uGround, uSunset;
uniform vec2 uSunsetDir;
uniform float uSunsetAmount, uStarAmount, uSkyGain, uTime;

float fxHash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2  fxHash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
vec3  fxToLinear(vec3 c){ c = max(c, 0.0); return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }

// One layer of stars on a cube-face grid: each cell holds at most one star near its centre,
// so stars are never clipped by cell edges. Anti-aliased with screen-space derivatives.
vec3 fxStarLayer(vec3 dir, float cells, float density, float radius, float bright, float seed){
  vec3 a = abs(dir); vec2 uv; float face;
  if (a.x >= a.y && a.x >= a.z) { uv = dir.yz / a.x; face = dir.x > 0.0 ? 0.0 : 1.0; }
  else if (a.y >= a.z)          { uv = dir.xz / a.y; face = dir.y > 0.0 ? 2.0 : 3.0; }
  else                          { uv = dir.xy / a.z; face = dir.z > 0.0 ? 4.0 : 5.0; }
  vec2 g = (uv * 0.5 + 0.5) * cells;
  vec2 c = floor(g);
  vec2 key = c + vec2(face * 131.0 + seed, seed * 7.0);
  float h = fxHash12(key);
  if (h > density) return vec3(0.0);
  vec2 r2 = fxHash22(key + 17.0);
  vec2 centre = 0.32 + 0.36 * r2;
  float d = length(g - c - centre);
  float px = clamp(length(fwidth(g)), 1e-4, 0.5);          // one pixel in cell units
  float rad = max(radius * (0.6 + 0.8 * r2.x), px * 0.75);  // never smaller than ~a pixel
  float energy = pow(radius * (0.6 + 0.8 * r2.x) / rad, 2.0); // keep brightness when a star is sub-pixel
  float s = (1.0 - smoothstep(rad - px * 0.5, rad + px, d)) * energy;
  float tw = 0.72 + 0.28 * sin(uTime * (0.9 + 2.6 * r2.y) + h * 61.0);
  vec3 tint = mix(vec3(0.78, 0.84, 1.0), vec3(1.0, 0.88, 0.78), fract(h * 37.0));
  return tint * s * tw * bright * (0.35 + 0.65 * fract(h * 113.0));
}

// Returns the sky colour in linear RGB for a world-space view direction.
vec3 duskSkyLinear(vec3 dir){
  dir = normalize(dir);
  float y = dir.y;
  vec3 c = mix(uGround, uHorizon, smoothstep(-0.07, 0.0, y));
  c = mix(c, uLow,    smoothstep(0.0, 0.10, y));
  c = mix(c, uMid,    smoothstep(0.05, 0.26, y));
  c = mix(c, uHigh,   smoothstep(0.17, 0.52, y));
  c = mix(c, uZenith, smoothstep(0.40, 1.0, y));
  // warm glow on the sunset side, hugging the horizon
  vec2 az = normalize(dir.xz + 1e-5);
  float side = pow(max(dot(az, uSunsetDir), 0.0), 3.0);
  float hug = exp(-max(y, 0.0) * 9.0) * smoothstep(-0.05, 0.0, y);
  c = mix(c, uSunset, side * hug * uSunsetAmount);
  // dither in sRGB space so the gradient never bands on 8-bit screens
  c += (fxHash12(gl_FragCoord.xy + fract(uTime) * 61.0) - 0.5) * (1.5 / 255.0);
  vec3 lin = fxToLinear(c) * uSkyGain;
  // stars: fade out towards the horizon and on the sunset side
  float starMask = smoothstep(0.06, 0.45, y) * (1.0 - 0.8 * side * smoothstep(0.5, 0.0, y)) * uStarAmount;
  if (starMask > 0.001) {
    vec3 st = fxStarLayer(dir, 150.0, 0.07, 0.10, 0.5, 1.0)
            + fxStarLayer(dir, 64.0,  0.05, 0.075, 1.25, 2.0)
            + fxStarLayer(dir, 26.0,  0.03, 0.05, 2.2, 3.0);
    lin += st * starMask;
  }
  return lin;
}
`;

// Underglow: p is the position on the ground plane relative to the glow centre (metres),
// core is the half size of the car footprint, quadHalf the half size of the glow quad.
export const GLOW_GLSL = /* glsl */`
float fxSdRoundRect(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float underglowAlpha(vec2 p, vec2 core, vec2 quadHalf, float spread){
  float r = min(0.38, 0.75 * min(core.x, core.y));
  float d = fxSdRoundRect(p, core, r);                 // < 0 under the car
  // inside: bright ring just under the sills, a little darker towards the centre
  float inside = 0.6 + 0.4 * smoothstep(-0.7, 0.0, d);
  // outside: a gaussian core plus a long soft exponential tail
  float dd = max(d, 0.0);
  float s1 = 0.20 * spread, s2 = 0.55 * spread;
  float outside = 0.62 * exp(-(dd * dd) / (2.0 * s1 * s1)) + 0.38 * exp(-dd / s2);
  float a = d < 0.0 ? inside : outside;
  // fade to exactly zero before the quad edge
  float e = min(quadHalf.x - abs(p.x), quadHalf.y - abs(p.y));
  return a * smoothstep(0.0, 0.45, e);
}
`;
