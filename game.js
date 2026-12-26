import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { createNitroFX } from './fx_nitro.js';
import { Vehicle, DRIFT, DRIFT_DEFAULTS } from './vehicle.js';
import { VEHICLES, TYPES, CLASSES, buildSpec, allowed, tick } from './vehicles.js';
import { createDuskSky, createNightEnvironment } from './fx/roffa_fx.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CarAudio } from './audio/car_audio.js';
import { createMP } from './mp.js';
import { createCine } from './cine.js';
import { ROOM_RE } from './net.js';
import { SPLIT } from './config.js';

const $ = (id) => document.getElementById(id);
let READY = false;
const status = (t) => { $('status').textContent = t; };

// ------------------------------------------------------------ loading helpers (same data transport as the first game)
let loadedBytes = 0;
const totalBytes = 43.8e6;
async function fetchBytes(url) {
  if (SPLIT[url]) {   // big files can be stored in parts (GitHub's browser upload takes at most 25 MB per file)
    const parts = []; for (let k = 0; k < SPLIT[url]; k++) parts.push(await fetchBytes(url + '.part' + k));
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(url + ' ' + res.status);
  const reader = res.body.getReader(); const parts = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    parts.push(value); n += value.length; loadedBytes += value.length;
    $('bar').style.width = Math.min(100, loadedBytes / totalBytes * 100).toFixed(1) + '%';
  }
  const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
async function fetchData(name) { return fetchPacked('data_' + name.replace(/\./g, '_') + '.png'); }
async function fetchPacked(url) {   // binary payloads travel inside lossless PNG images
  const png = await fetchBytes(url);
  const bmp = await createImageBitmap(new Blob([png], { type: 'image/png' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height;
  const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(bmp, 0, 0);
  const px = cx.getImageData(0, 0, bmp.width, bmp.height).data;
  const n = bmp.width * bmp.height, raw = new Uint8Array(n * 3);
  for (let i = 0, j = 0; i < n; i++, j += 4) { raw[i * 3] = px[j]; raw[i * 3 + 1] = px[j + 1]; raw[i * 3 + 2] = px[j + 2]; }
  const dv = new DataView(raw.buffer); const len = dv.getUint32(0, true), crc = dv.getUint32(4, true);
  const out = raw.slice(8, 8 + len);
  if (crc32(out) !== crc) throw new Error('data check failed for ' + name + ' (a privacy setting may be altering canvas pixels)');
  return out;
}
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
async function gunzip(bytes) {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes.buffer;
  const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return await new Response(ds).arrayBuffer();
}
async function loadBin(url) {    // quantised chunks: uint16 positions (origin + step), uint16 uvs (1/128), uint16/32 indices
  const buf = await gunzip(await fetchData(url));
  const dv = new DataView(buf); const hl = dv.getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl)));
  const base = 4 + hl + ((4 - ((4 + hl) % 4)) % 4);
  for (const c of header.chunks) {
    const q = new Uint16Array(buf, base + c.p, c.nv * 3), P = new Float32Array(c.nv * 3);
    for (let k = 0; k < c.nv * 3; k += 3) { P[k] = c.o[0] + q[k] * c.ps; P[k + 1] = c.o[1] + q[k + 1] * c.ps; P[k + 2] = c.o[2] + q[k + 2] * c.ps; }
    c.P = P;
    if (c.uvf) c.UV = new Float32Array(buf.slice(base + c.uv, base + c.uv + c.nv * 8));
    else { const u = new Uint16Array(buf, base + c.uv, c.nv * 2), UV = new Float32Array(c.nv * 2); for (let k = 0; k < c.nv * 2; k += 2) { UV[k] = u[k] / 128 + c.uo[0]; UV[k + 1] = u[k + 1] / 128 + c.uo[1]; } c.UV = UV; }
    c.I = c.i32 ? new Uint32Array(buf, base + c.i, c.ni) : new Uint16Array(buf, base + c.i, c.ni);
  }
  return header.chunks;
}

// ------------------------------------------------------------ renderer & scene (night)
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.25));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.15;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x070b16);
scene.fog = new THREE.FogExp2(0x0b1222, 0.0011);
const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 6000);
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth / 2, innerHeight / 2), 0.42, 0.4, 0.88);
composer.addPass(bloom);
// nitro (25 Dec): flames, tail-light trails and a slight motion blur towards the screen edges while it burns
const NFX = createNitroFX(THREE, scene);
const edgeBlur = new ShaderPass(NFX.EdgeBlurShader); edgeBlur.enabled = false; composer.addPass(edgeBlur);
composer.addPass(new OutputPass());
renderer.debug.checkShaderErrors = false;
let bloomOn = true;
function resize() { const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); composer.setSize(w, h); bloom.resolution.set(w / 2, h / 2); camera.aspect = w / h; camera.updateProjectionMatrix(); }
addEventListener('resize', resize); resize();
const hemi = new THREE.HemisphereLight(0x8090c0, 0x3a2c22, 1.6); scene.add(hemi);
const moon = new THREE.DirectionalLight(0x9fb4ff, 0.6); moon.position.set(-300, 500, 200); scene.add(moon);
// the garage's dusk sky: pink at the horizon to navy overhead, with twinkling stars; the fog takes the horizon colour
// (darkened for the night city) so far buildings melt into it
const sky = createDuskSky(); scene.add(sky); scene.userData.sky = sky;
scene.background = null;
scene.fog.color.copy(sky.horizonColor(0.35)).multiplyScalar(0.42);

// ------------------------------------------------------------ materials from the texture pack
const META = await (await fetch('meta.json')).json();
status('Loading textures');
const texBytes = await fetchData('tex.pack');
const texBlobs = {};
{ const dv = new DataView(texBytes.buffer); let o = 0;
  while (o < texBytes.length) {
    const nl = dv.getUint32(o, true), dl = dv.getUint32(o + 4, true); o += 8;
    const name = new TextDecoder().decode(texBytes.subarray(o, o + nl)); o += nl;
    texBlobs[name] = new Blob([texBytes.subarray(o, o + dl)], { type: name.endsWith('.png') ? 'image/png' : 'image/jpeg' }); o += dl;
  } }
const maxAniso = renderer.capabilities.getMaxAnisotropy();
async function makeTex(name, srgb) {
  const b = texBlobs[name]; if (!b) return null;
  const bmp = await createImageBitmap(b, { imageOrientation: 'flipY' });
  const t = new THREE.Texture(bmp); t.flipY = false; t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = Math.min(8, maxAniso); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; return t;
}
const MATS = {};
await Promise.all(Object.entries(META.mats).map(async ([k, m]) => {
  const map = m.f ? await makeTex(m.f, true) : null;
  const emap = m.em ? await makeTex(m.em, true) : null;
  const wet = k.includes('Wet') || k.includes('Asphalt');
  const mat = new THREE.MeshStandardMaterial({
    map, color: map ? 0xffffff : new THREE.Color(m.c[0] / 255, m.c[1] / 255, m.c[2] / 255).convertSRGBToLinear(),
    roughness: wet ? Math.min(m.r, 0.35) : m.r, metalness: Math.min(0.8, m.metal || (m.refl > 0.3 ? 0.35 : 0)),
    side: THREE.DoubleSide, alphaTest: m.a ? 0.5 : 0, transparent: m.tr > 0, opacity: m.tr ? 1 - m.tr : 1, depthWrite: !(m.tr > 0),
  });
  if (m.e) {
    mat.emissive = new THREE.Color(m.e[0] / 255, m.e[1] / 255, m.e[2] / 255).convertSRGBToLinear();
    mat.emissiveIntensity = Math.min(2.0, (m.es || 1) * (emap ? 0.5 : 0.6));
    if (emap) mat.emissiveMap = emap;
  }
  MATS[k] = mat;
}));

function safeNormals(g) {
  g.computeVertexNormals();
  const n = g.attributes.normal.array;
  for (let k = 0; k < n.length; k += 3) {
    const l = Math.hypot(n[k], n[k + 1], n[k + 2]);
    if (!(l > 1e-6)) { n[k] = 0; n[k + 1] = 1; n[k + 2] = 0; } else { n[k] /= l; n[k + 1] /= l; n[k + 2] /= l; }
  }
  g.attributes.normal.needsUpdate = true;
}

// ------------------------------------------------------------ surfaces: the map's ground materials name the surface
// top = share of the vehicle's top speed allowed on it, mu = grip factor (doc: Surface speeds)
const SURFACES = {
  road: { top: 1.0, mu: 1.0, kind: 'road' }, bikelane: { top: 1.0, mu: 1.0, kind: 'road' },
  pavers: { top: 0.9, mu: 0.92, kind: 'pavers' }, wood: { top: 0.95, mu: 1.0, kind: 'wood' },
  loose: { top: 0.65, mu: 0.7, kind: 'loose' }, grass: { top: 0.6, mu: 0.65, kind: 'grass' }, water: { top: 0.3, mu: 0.3, kind: 'water' },
};
const SURF_OF = {
  M_Asphalt_Wet: 'road', M_Asphalt_Dark_Wet: 'road', M_Asphalt_Red_Wet: 'bikelane',
  M_RoadBricks_Wet: 'pavers', M_BrickPavers_Wet: 'pavers', M_SquarePavers_Wet: 'pavers', M_ConcretePavers_Wet: 'pavers', M_Sidewalk_Wet: 'pavers', M_Concrete_Wet: 'pavers',
  M_WoodDeck: 'wood', M_Gravel: 'loose', M_Sand: 'loose', M_Dirt: 'loose', M_Ballast: 'loose',
  M_Grass: 'grass', M_Shrubs: 'grass', M_Water_River: 'water',
};
const surfOf = (m) => SURFACES[SURF_OF[m] || 'road'];

// ------------------------------------------------------------ city geometry
// Runtime tiling (25 Dec): big map pieces are cut into 400 m tiles that share one vertex buffer (each tile only has its
// own list of triangles), so the GPU skips tiles that are off screen. No draw-distance cut: every tile in view is drawn,
// so long roads and the skyline are always complete (a cut showed as gaps against the bright horizon).
const physTris = [], TILES = []; const TILE = 400;
function sphereOf(P, idx) {
  let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
  for (let k = 0; k < idx.length; k++) {
    const v = idx[k] * 3, x = P[v], y = P[v + 1], z = P[v + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  const c = new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return new THREE.Sphere(c, Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2);
}
function splitTiles(g, I) {
  const P = g.attributes.position.array;
  if (!g.boundingSphere) g.computeBoundingSphere();
  if (g.boundingSphere.radius < TILE * 0.75 || I.length < 3000) { g.boundingSphere = sphereOf(P, I); return [g]; }
  const groups = new Map();
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const cx = (P[a] + P[b] + P[c]) / 3, cz = (P[a + 2] + P[b + 2] + P[c + 2]) / 3;
    const key = Math.floor(cx / TILE) * 100000 + Math.floor(cz / TILE);
    let arr = groups.get(key); if (!arr) groups.set(key, arr = []); arr.push(I[t], I[t + 1], I[t + 2]);
  }
  if (groups.size < 2) { g.boundingSphere = sphereOf(P, I); return [g]; }
  const out = [];
  for (const arr of groups.values()) {
    const idx = I instanceof Uint32Array ? new Uint32Array(arr) : new Uint16Array(arr);
    const tg = new THREE.BufferGeometry();
    for (const k of Object.keys(g.attributes)) tg.setAttribute(k, g.attributes[k]);   // shared: uploaded once
    tg.setIndex(new THREE.BufferAttribute(idx, 1)); tg.boundingSphere = sphereOf(P, idx);
    out.push(tg);
  }
  return out;
}
async function addCity(url, label) {
  status('Loading ' + label);
  const chunks = await loadBin(url);
  for (const c of chunks) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(c.P, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(c.UV, 2));
    g.setIndex(new THREE.BufferAttribute(c.I, 1));
    safeNormals(g); g.computeBoundingSphere();
    const mat = MATS[c.m] || new THREE.MeshStandardMaterial({ color: 0x777777 });
    if (c.g !== 'physonly') for (const tg of splitTiles(g, c.I)) {
      const mesh = new THREE.Mesh(tg, mat); mesh.matrixAutoUpdate = false; scene.add(mesh);
      TILES.push({ mesh, x: tg.boundingSphere.center.x, z: tg.boundingSphere.center.z, r: tg.boundingSphere.radius });
    }
    if (c.phys) physTris.push({ P: c.P, I: c.I, s: surfOf(c.m) });
  }
}
await addCity('ground.bin.gz', 'streets');
await addCity('buildings.bin.gz', 'buildings and landmarks');
await addCity('infra.bin.gz', 'bridges, tunnel and lights');

// trees, lamp posts, neon chevrons, bollards as batched instances
status('Placing trees, lamps and barriers');
const CHEV = [];   // { bm, id, x, y, z, r, k }
{
  const objs = JSON.parse(new TextDecoder().decode(await gunzip(await fetchData('objects.json.gz'))));
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), scl = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
  const byMat = {};
  for (const [b, parts] of Object.entries(objs.blocks)) {
    const inst = objs.inst[b]; if (!inst || b === 'BP_Grid_Slot_hidden') continue;
    const stride = b === 'BP_Neon_Chevron' ? 8 : 7;
    for (const p of parts) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p.p, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(p.uv, 2));
      g.setIndex(p.i); safeNormals(g);
      (byMat[p.m] = byMat[p.m] || []).push({ g, inst, stride, b });
    }
  }
  for (const [m, list] of Object.entries(byMat)) {
    let nI = 0, nV = 0, nX = 0;
    for (const { g, inst, stride } of list) { nI += inst.length / stride; nV += g.attributes.position.count; nX += g.index.count; }
    const bm = new THREE.BatchedMesh(nI, nV, nX, MATS[m] || new THREE.MeshStandardMaterial({ color: 0x777777 }));
    bm.perObjectFrustumCulled = true; bm.sortObjects = false;
    for (const { g, inst, stride, b } of list) {
      const gid = bm.addGeometry(g);
      for (let k = 0; k < inst.length; k += stride) {
        const [x, y, z, r, sx, sy, sz] = inst.slice(k, k + 7);
        pos.set(x, z, -y); q.setFromAxisAngle(Y, r); scl.set(sx, sz, sy);
        const id = bm.addInstance(gid); bm.setMatrixAt(id, m4.compose(pos, q, scl));
        if (b === 'BP_Neon_Chevron') CHEV.push({ bm, id, x, y, z, r, k: inst[k + 7] });
      }
    }
    scene.add(bm);
  }
}
const ANIM = META.track.chevron_animation;
function animateChevrons(t) {   // slow wave along each row, in the direction the chevrons point
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), Y = new THREE.Vector3(0, 1, 0);
  const touched = new Set();
  for (const c of CHEV) {
    const off = ANIM.amplitude_m * Math.sin(2 * Math.PI * t / ANIM.period_s - c.k * ANIM.phase_step_rad);
    pos.set(c.x + Math.cos(c.r) * off, c.z, -(c.y + Math.sin(c.r) * off)); q.setFromAxisAngle(Y, c.r);
    c.bm.setMatrixAt(c.id, m4.compose(pos, q, one)); touched.add(c.bm);
  }
}

// street lighting (22 Dec). Every lamp along the race shows, whatever the light budget:
//  - a soft pool of light on the road under it (one instanced draw for all lamps),
//  - plus a small pool of real lights on the lamps just ahead of the car, which fade in and out slowly and only change
//    lamp once theirs is far behind, so the car and the buildings are lit without popping.
const LAMPS = META.lamps; const LAMP_I = 95;
const LCOL = [new THREE.Color(0xfff0dc), new THREE.Color(0xffa45a), new THREE.Color(0xfff6e8)];
function radialTex(n = 128, hard = 0.0) {
  const c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d');
  const gr = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25 + hard, 'rgba(255,255,255,0.55)'); gr.addColorStop(0.6, 'rgba(255,255,255,0.15)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, n, n); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const POOLTEX = radialTex(128);
{ // light pools on the ground
  const geo = new THREE.PlaneGeometry(1, 1); geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({ map: POOLTEX, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, toneMapped: false });
  const im = new THREE.InstancedMesh(geo, mat, LAMPS.length); const M4 = new THREE.Matrix4();
  LAMPS.forEach((l, i) => {
    const r = l[3] === 1 ? 19 : l[3] === 2 ? 13 : 16;
    M4.makeScale(r, 1, r); M4.setPosition(l[0], (l[4] ?? (l[2] - 8)) + 0.07, -l[1]); im.setMatrixAt(i, M4);
    im.setColorAt(i, LCOL[l[3]].clone().multiplyScalar(l[3] === 1 ? 0.9 : 0.75));
  });
  im.frustumCulled = false; im.renderOrder = 2; scene.add(im);
}
// wet-road reflections, take 2 (25 Dec): each lamp leaves a narrow streak on the wet road, the way lights reflect on a
// wet street: a thin line on the road from the foot of the lamp toward the camera, brightest where the mirror image of
// the lamp head sits, a constant 0.7 m wide (so it never grows into a wedge near the camera), and only on lamps at
// least some 10 m beyond the reflection point. One instanced draw for all lamps; switch in the help panel.
const WET = (() => {
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0], 3));
  geo.setIndex([0, 1, 2, 2, 1, 3]);
  const lp = new Float32Array(LAMPS.length * 4), lc = new Float32Array(LAMPS.length * 3);
  LAMPS.forEach((l, i) => {
    const gy = l[4] ?? (l[2] - 8);
    lp.set([l[0], gy, -l[1], Math.max(3, l[2] - gy)], i * 4);
    const c = LCOL[l[3]]; lc.set([c.r, c.g, c.b], i * 3);
  });
  geo.setAttribute('lp', new THREE.InstancedBufferAttribute(lp, 4)); geo.setAttribute('lc', new THREE.InstancedBufferAttribute(lc, 3));
  geo.instanceCount = LAMPS.length;
  const mat = new THREE.ShaderMaterial({
    uniforms: { k: { value: 0.32 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    vertexShader: `attribute vec4 lp; attribute vec3 lc; varying float vX, vS; varying vec3 vC; varying float vF;
      void main() {
        vec3 b = vec3(lp.x, lp.y + 0.05, lp.z);
        vec2 d = cameraPosition.xz - b.xz; float D = max(length(d), 0.01); vec2 dir = d / D;
        float H = max(cameraPosition.y - lp.y, 0.3);
        float rp = D * lp.w / (lp.w + H);                    // the mirror image of the lamp head sits here on the road
        float len = min(rp * 1.12, D - 4.0);
        vF = smoothstep(260.0, 140.0, D) * smoothstep(8.0, 22.0, D - rp) * step(1.0, len);
        float s = position.y * max(len, 0.0);
        vec4 c = projectionMatrix * viewMatrix * vec4(b.x + dir.x * s, b.y, b.z + dir.y * s, 1.0);
        c.x += position.x * 0.35 * projectionMatrix[0][0];   // half width 0.35 m at that depth (clip x scales with w)
        vX = position.x; vS = s / max(rp, 0.01); vC = lc;
        gl_Position = vF > 0.0 ? c : vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: `uniform float k; varying float vX, vS; varying vec3 vC; varying float vF;
      void main() {
        float across = exp(-vX * vX * 5.0);
        float along = smoothstep(0.55, 0.97, vS) * (1.0 - smoothstep(1.0, 1.12, vS));
        float ripple = 0.75 + 0.25 * sin(vS * 40.0 + vX * 3.0);
        gl_FragColor = vec4(vC * across * along * ripple * vF * k, 1.0);
      }`,
  });
  const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; m.renderOrder = 3; m.visible = false; scene.add(m); return m;
})();
let reflOn = true; try { reflOn = localStorage.getItem('ons_refl') !== '0'; } catch (e) { /* default on */ }
function applyRefl() { WET.visible = reflOn && quality !== 'low'; if ($('refl')) $('refl').checked = reflOn; }
$('refl').addEventListener('change', (e) => { reflOn = e.target.checked; try { localStorage.setItem('ons_refl', reflOn ? '1' : '0'); } catch (er) { /* not kept */ } applyRefl(); e.target.blur(); });
for (const k of ['M_Lamp_Sodium', 'M_Lamp_LED']) if (MATS[k]) MATS[k].emissiveIntensity = 1.3;  // the lamp heads themselves glow (no sprites, 22 Dec)
// real-light budget per quality preset (doc: performance plan): Low 4 lamps + 1 floodlight, Medium 6 + 2, High 8 + 3.
// Unused lights are switched off (not just dimmed), so the shaders only pay for the ones in use.
const LIGHTS = { low: [4, 1], medium: [6, 2], high: [8, 3] };
const POOL_ALL = []; let POOL = [];
for (let k = 0; k < 8; k++) { const L = new THREE.PointLight(0xffb070, 0, 36, 2); scene.add(L); POOL_ALL.push({ L, lamp: -1, cur: 0, want: 0 }); }
let lastCar = null;
function updateLamps(p) {      // every 0.25 s: the lamps nearest to a point 18 m ahead of the car
  const v = lastCar ? [p[0] - lastCar[0], p[2] - lastCar[2]] : [0, 0]; lastCar = p.slice();
  const vl = Math.hypot(v[0], v[1]) || 1; const ax = p[0] + v[0] / vl * 18 * Math.min(1, vl * 4), az = p[2] + v[1] / vl * 18 * Math.min(1, vl * 4);
  const d = [];
  for (let i = 0; i < LAMPS.length; i++) { const l = LAMPS[i]; const q = (l[0] - ax) ** 2 + (-l[1] - az) ** 2; if (q < 4900) d.push([q, i]); }
  d.sort((a, b) => a[0] - b[0]);
  const near = d.slice(0, POOL.length).map((x) => x[1]), keep = new Set(d.slice(0, POOL.length + 8).map((x) => x[1]));
  for (const s of POOL) s.want = (s.lamp >= 0 && keep.has(s.lamp)) ? 1 : 0;
  const lit = new Set(POOL.filter((s) => s.want).map((s) => s.lamp));
  for (const i of near) {
    if (lit.has(i)) continue;
    const s = POOL.filter((s) => !s.want).sort((a, b) => a.cur - b.cur)[0]; if (!s || s.cur > 0.05) break;
    const l = LAMPS[i]; s.lamp = i; s.want = 1; s.L.position.set(l[0], l[2] - 0.3, -l[1]); s.L.color.copy(LCOL[l[3]]); lit.add(i);
  }
}
function fadeLamps(dt) {
  for (const s of POOL) { s.cur += Math.max(-dt * 1.3, Math.min(dt * 1.3, s.want - s.cur)); s.L.intensity = LAMP_I * s.cur * (LAMPS[s.lamp]?.[3] === 2 ? 0.7 : 1); }
  for (const s of FPOOL) { s.cur += Math.max(-dt, Math.min(dt, s.want - s.cur)); s.L.intensity = s.I * s.cur; }
}
// landmark floodlights (De Rotterdam, Timmerhuis, Stadhuis, ...): a few real lights on the ones nearest the car
const FLOODS = META.floods || []; const FPOOL_ALL = []; let FPOOL = [];
for (let k = 0; k < 3; k++) { const L = new THREE.PointLight(0xffffff, 0, 110, 1.6); scene.add(L); FPOOL_ALL.push({ L, f: -1, cur: 0, want: 0, I: 0 }); }
function setLightBudget(q) {
  const [nl, nf] = LIGHTS[q] || LIGHTS.medium;
  POOL_ALL.forEach((s, k) => { s.L.visible = k < nl; if (k >= nl) { s.want = s.cur = 0; s.lamp = -1; s.L.intensity = 0; } });
  FPOOL_ALL.forEach((s, k) => { s.L.visible = k < nf; if (k >= nf) { s.want = s.cur = 0; s.f = -1; s.L.intensity = 0; } });
  POOL = POOL_ALL.slice(0, nl); FPOOL = FPOOL_ALL.slice(0, nf);
}
function updateFloods(p) {
  const d = FLOODS.map((f, i) => [(f[0] - p[0]) ** 2 + (-f[1] - p[2]) ** 2, i]).filter((x) => x[0] < 250 * 250).sort((a, b) => a[0] - b[0]);
  const near = new Set(d.slice(0, FPOOL.length).map((x) => x[1]));
  for (const s of FPOOL) s.want = (s.f >= 0 && near.has(s.f)) ? 1 : 0;
  const lit = new Set(FPOOL.filter((s) => s.want).map((s) => s.f));
  for (const i of near) {
    if (lit.has(i)) continue;
    const s = FPOOL.find((s) => !s.want && s.cur < 0.05); if (!s) break;
    const f = FLOODS[i]; s.f = i; s.want = 1; s.L.position.set(f[0], f[2], -f[1]); s.L.color.setRGB(f[3] / 255, f[4] / 255, f[5] / 255, THREE.SRGBColorSpace); s.I = f[6] / 90; lit.add(i);
  }
}

// breakable doors (Timmerhuis passage): they burst open when the car drives through them
const BRK = (META.breakables || []).map((b) => {
  const g = new THREE.BufferGeometry();
  const P = new Float32Array(b.v.length); for (let i = 0; i < b.v.length; i += 3) { P[i] = b.v[i]; P[i + 1] = b.v[i + 2]; P[i + 2] = -b.v[i + 1]; }
  g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setIndex(b.f); g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, (MATS[b.m] || new THREE.MeshStandardMaterial({ color: 0x555a60 })).clone());
  mesh.position.set(b.c[0], b.c[2], -b.c[1]); scene.add(mesh);
  return { mesh, home: mesh.position.clone(), q0: mesh.quaternion.clone(), v: new THREE.Vector3(), w: new THREE.Vector3(), t: -1 };
});
function updateBreakables(dt, cp, cv) {
  for (const b of BRK) {
    if (b.t < 0) {
      const dx = cp[0] - b.home.x, dy = cp[1] - b.home.y, dz = cp[2] - b.home.z;
      if (dx * dx + dz * dz < 3.2 * 3.2 && Math.abs(dy) < 3.5 && Math.hypot(cv[0], cv[2]) > 1.5 && RACE.state !== 'spectate') {
        burstDoor(BRK.indexOf(b), cv); flash('Crash!'); if (HOOKS.onDoor) HOOKS.onDoor(BRK.indexOf(b));
      }
      continue;
    }
    if (b.t > 3) continue;
    b.t += dt; b.v.y -= 9.81 * dt;
    b.mesh.position.addScaledVector(b.v, dt);
    const fl = b.home.y - 2.0; if (b.mesh.position.y < fl) { b.mesh.position.y = fl; b.v.y *= -0.3; b.v.x *= 0.6; b.v.z *= 0.6; b.w.multiplyScalar(0.6); }
    b.mesh.rotation.x += b.w.x * dt; b.mesh.rotation.y += b.w.y * dt; b.mesh.rotation.z += b.w.z * dt;
    b.mesh.material.opacity = Math.max(0, 1 - Math.max(0, b.t - 2) / 1); b.mesh.visible = b.mesh.material.opacity > 0.01;
  }
}
function burstDoor(i, cv = [0, 0, 12]) {   // also used when another player breaks a door
  const b = BRK[i]; if (!b || b.t >= 0) return;
  b.t = 0; b.v.set(cv[0] * 0.9 + (Math.random() - 0.5) * 2, 2.5 + Math.random() * 2, cv[2] * 0.9 + (Math.random() - 0.5) * 2);
  b.w.set((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 8);
  b.mesh.material.transparent = true;
}
function resetBreakables() { for (const b of BRK) { b.t = -1; b.mesh.position.copy(b.home); b.mesh.quaternion.copy(b.q0); b.mesh.material.opacity = 1; b.mesh.material.transparent = false; b.mesh.visible = true; } }

// power-ups placed in Rhino (block BP_Powerup): spinning diamond over a glowing ring
const PU_COL = { nitro: 0x28e6ff };
const PUPS = (META.track.powerups || []).map((p) => {
  const col = PU_COL[p.type] || PU_COL.nitro;
  const mat = new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 2.2, roughness: 0.3 });
  const grp = new THREE.Group(); grp.position.set(p.x, p.z, -p.y);
  const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.45, 0), mat); gem.scale.set(0.75, 1, 0.75); gem.position.y = 1.4;
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.0, 1.25, 40), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.85, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.05;
  grp.add(gem, ring); scene.add(grp);
  return { ...p, grp, gem, away: 0 };
});
const PU_R = (META.track.powerup_rules || {}).radius_m || 2.5;
const PU_RESPAWN = (META.track.powerup_rules || {}).respawn_s || 5;   // 5 s (doc)
// nitro bar: a full bar lasts 3.5 s on Shift; power-ups fill it, drifting refills it slowly at the same rate for everyone
const NITRO = { bar: 0, burn: 3.5, driftFill: 0.06, accel: 7 };
function updatePowerups(dt, t) {
  for (const p of PUPS) {
    if (p.away > 0) { p.away -= dt; p.grp.visible = p.away <= 0; continue; }
    p.gem.rotation.y = t * 2.2; p.gem.position.y = 1.4 + Math.sin(t * 2.5 + p.id) * 0.15;
    const dx = car.pos[0] - p.x, dz = car.pos[2] + p.y, dy = car.pos[1] - p.z;
    if (dx * dx + dz * dz < PU_R * PU_R && Math.abs(dy) < 3 && RACE.state === 'race') {
      p.away = PU_RESPAWN; p.grp.visible = false;
      NITRO.bar = 1; flash('Nitro full'); if (HOOKS.onPickup) HOOKS.onPickup(p.id);
    }
  }
}
function applyNitro(dt) {     // Shift: a steady extra push along the nose while the bar lasts (same push for every vehicle)
  car.nitroOn = RACE.state === 'race' && nitroKey() && NITRO.bar > 0 && car.input.throttle > 0.1 && car.gear > 0;
  if (!car.nitroOn) return;
  NITRO.bar = Math.max(0, NITRO.bar - dt / NITRO.burn);
  const f = car.forward; const a = NITRO.accel * dt; car.vel[0] += f[0] * a; car.vel[1] += f[1] * a * 0.2; car.vel[2] += f[2] * a;
}

// ------------------------------------------------------------ physics world
status('Building physics');
const CELL = 8;
let BX0 = 1e9, BZ0 = 1e9, BX1 = -1e9, BZ1 = -1e9;
for (const { P } of physTris) for (let k = 0; k < P.length; k += 3) { const x = P[k], z = P[k + 2]; if (x < BX0) BX0 = x; if (x > BX1) BX1 = x; if (z < BZ0) BZ0 = z; if (z > BZ1) BZ1 = z; }
const NCX = Math.ceil((BX1 - BX0) / CELL) + 1, NCZ = Math.ceil((BZ1 - BZ0) / CELL) + 1;
const physIndex = (() => {
  const counts = new Uint32Array(NCX * NCZ);
  const forEachTri = (cb) => { for (let ci = 0; ci < physTris.length; ci++) { const { P, I } = physTris[ci]; for (let t = 0; t < I.length; t += 3) cb(ci, t, P, I); } };
  const cellRange = (P, I, t) => {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const x0 = Math.min(P[a], P[b], P[c]), x1 = Math.max(P[a], P[b], P[c]), z0 = Math.min(P[a + 2], P[b + 2], P[c + 2]), z1 = Math.max(P[a + 2], P[b + 2], P[c + 2]);
    return [Math.floor((x0 - BX0) / CELL), Math.floor((x1 - BX0) / CELL), Math.floor((z0 - BZ0) / CELL), Math.floor((z1 - BZ0) / CELL)];
  };
  forEachTri((ci, t, P, I) => { const [i0, i1, j0, j1] = cellRange(P, I, t); for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) counts[j * NCX + i]++; });
  const start = new Uint32Array(NCX * NCZ + 1); for (let k = 0; k < NCX * NCZ; k++) start[k + 1] = start[k] + counts[k];
  const fill = new Uint32Array(NCX * NCZ); const refs = new Uint32Array(start[NCX * NCZ] * 2);
  forEachTri((ci, t, P, I) => { const [i0, i1, j0, j1] = cellRange(P, I, t); for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = j * NCX + i, o = (start[k] + fill[k]++) * 2; refs[o] = ci; refs[o + 1] = t; } });
  return { start, refs };
})();
function ground(x, z, yTop) {
  const i = Math.floor((x - BX0) / CELL), j = Math.floor((z - BZ0) / CELL);
  if (i < 0 || j < 0 || i >= NCX || j >= NCZ) return null;
  const k = j * NCX + i; let best = null, bh = -1e9;
  for (let r = physIndex.start[k]; r < physIndex.start[k + 1]; r++) {
    const { P, I, s } = physTris[physIndex.refs[r * 2]]; const t = physIndex.refs[r * 2 + 1];
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ax = P[a], az = P[a + 2], bx = P[b], bz = P[b + 2], cx = P[c], cz = P[c + 2];
    const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz); if (Math.abs(d) < 1e-9) continue;
    const w0 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d, w1 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d, w2 = 1 - w0 - w1;
    if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
    const h = w0 * P[a + 1] + w1 * P[b + 1] + w2 * P[c + 1];
    if (h <= yTop && h > bh) {
      const ux = bx - ax, uy = P[b + 1] - P[a + 1], uz = bz - az, vx = cx - ax, vy = P[c + 1] - P[a + 1], vz = cz - az;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const l = Math.hypot(nx, ny, nz) || 1; if (ny / l < 0.5) continue;     // walls are not ground
      bh = h; best = { h, n: [nx / l, ny / l, nz / l], s };
    }
  }
  return best;
}
// collision: the hidden side boundaries of the race corridor (signed distance field)
const SDF = new Int8Array(await gunzip(await fetchData('collide.bin.gz')));
const S = META.sdf;
const sAt = (i, j) => (i < 0 || j < 0 || i >= S.rows || j >= S.cols) ? -127 : SDF[i * S.cols + j];
function sdf(x, z) {   // three coords: col = (x - x0)/res, row = (y1 + z)/res
  const fj = (x - S.x0) / S.res - 0.5, fi = (S.y1 + z) / S.res - 0.5;
  const j = Math.floor(fj), i = Math.floor(fi), tx = fj - j, tz = fi - i;
  const a = sAt(i, j), b = sAt(i, j + 1), c = sAt(i + 1, j), d = sAt(i + 1, j + 1);
  const v = ((a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz) * S.q;
  const gx = ((b - a) * (1 - tz) + (d - c) * tz), gz = ((c - a) * (1 - tx) + (d - b) * tx);
  return { d: v, gx, gz };
}
const CIRC = new Float32Array(await gunzip(await fetchData('circles.bin.gz')));
const chash = new Map();
for (let k = 0; k < CIRC.length; k += 3) { const x = CIRC[k], z = -CIRC[k + 1]; const key = Math.floor(x / 10) * 100000 + Math.floor(z / 10); if (!chash.has(key)) chash.set(key, []); chash.get(key).push([x, z, CIRC[k + 2]]); }
function circles(x, z) { const out = []; const ci = Math.floor(x / 10), cj = Math.floor(z / 10);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const l = chash.get((ci + a) * 100000 + cj + b); if (l) out.push(...l); } return out; }
const world = { ground, sdf, circles, R: 1e9 };

// ------------------------------------------------------------ player and vehicle (OMA NIGHT SHIFT, 24 Dec)
// The 26 game-ready vehicles with their own handling (vehicles.js). Until the GLB models from VEHICLES\GAME_READY are
// added, each vehicle is drawn as a placeholder body sized to the real vehicle, in the player's paint colour.
const COLOURS = ['#d4202a', '#ff7a00', '#ffd23f', '#3ddc84', '#18d0ff', '#2f5bff', '#b04dff', '#ff4fa3', '#f4f1ea', '#202328'];
const DEFAULT_TICKS = { types: { Cars: true, Trucks: true, Bikes: true }, classes: { Street: true, Sport: true, Exotic: false } };
const PLAYER = (() => {
  let p = null; try { p = JSON.parse(localStorage.getItem('ons_player') || 'null'); } catch (e) { p = null; }
  p = p || {};
  return { name: (p.name || 'Player').slice(0, 20), color: p.color || COLOURS[0], neon: p.neon || '#18d0ff', vehicle: p.vehicle || 'bmw_m3_e30', ticks: p.ticks || DEFAULT_TICKS };
})();
const savePlayer = () => { try { localStorage.setItem('ons_player', JSON.stringify(PLAYER)); } catch (e) { /* storage unavailable */ } };
const vehicleById = (id) => VEHICLES.find((v) => v.id === id) || VEHICLES.find((v) => v.id === 'bmw_m3_e30');

const car = new Vehicle(world, buildSpec(vehicleById(PLAYER.vehicle)));
const carObj = new THREE.Group(); scene.add(carObj);
const MAT = {
  paint: new THREE.MeshPhysicalMaterial({ color: PLAYER.color, metalness: 0.6, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.08 }),
  glass: new THREE.MeshPhysicalMaterial({ color: 0x0c1218, metalness: 0.2, roughness: 0.05 }),
  black: new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.6 }),
  chrome: new THREE.MeshStandardMaterial({ color: 0xdddddd, metalness: 1, roughness: 0.2 }),
  lamp: new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff4dd, emissiveIntensity: 1.2 }),
  tail: new THREE.MeshStandardMaterial({ color: 0x550000, emissive: 0xff1a10, emissiveIntensity: 1.2 }),
  rider: new THREE.MeshStandardMaterial({ color: 0x0b0b0d, roughness: 0.5 }),
  under: new THREE.MeshBasicMaterial({ color: 0x18d0ff, transparent: true, opacity: 0.18, depthWrite: false }),
  win: new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xffd9a0, emissiveIntensity: 0.6 }),
};
const headL = new THREE.SpotLight(0xfff2dd, 70, 80, 0.45, 0.5, 1.3); headL.target.position.set(0, -1.5, 20);
const ugl = new THREE.PointLight(0x18d0ff, 0, 4, 2);   // not added to the scene any more: it made a bright spot on the wet road
function box(w, h, l, m, x = 0, y = 0, z = 0) { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), m); b.position.set(x, y, z); return b; }
let playerGlow = null;   // the player's neon glow on the road (see placeGlow)
function buildBody(v, S) {
  carObj.clear(); carObj.userData = {};
  if (playerGlow) { scene.remove(playerGlow); playerGlow = null; }
  const body = new THREE.Group(); carObj.add(body); carObj.userData.body = body;
  const L = v.L, W = v.W, H = S.height, yb = S.wheels[0].p[1] - S.rest * 0.6;   // body floor just above the axles
  const prof = (pts) => { const s = new THREE.Shape(); s.moveTo(pts[0][0], pts[0][1]); pts.slice(1).forEach((p) => s.lineTo(p[0], p[1])); return s; };
  const ext = (shape, w, bev) => { const g = new THREE.ExtrudeGeometry(shape, { depth: w, bevelEnabled: true, bevelSize: bev, bevelThickness: bev, bevelSegments: 3, curveSegments: 6 }); g.translate(0, 0, -w / 2); g.rotateY(-Math.PI / 2); return g; };
  if (v.type === 'Cars') {          // the first game's car body, stretched to the vehicle's size
    const g = new THREE.Group();
    const lowK = v.cls === 'Exotic' ? 0.8 : 1;
    g.add(new THREE.Mesh(ext(prof([[-2.2, -0.36], [2.15, -0.36], [2.25, -0.12], [2.2, 0.06], [1.2, 0.16], [-1.9, 0.2], [-2.22, 0.08], [-2.28, -0.18]]), 1.66, 0.07), MAT.paint));
    if (!/F1/.test(v.name)) {
      g.add(new THREE.Mesh(ext(prof([[-1.75, 0.16], [0.95, 0.18], [0.25, 0.62 * lowK], [-1.25, 0.64 * lowK], [-1.85, 0.2]]), 1.42, 0.05), MAT.glass));
      g.add(new THREE.Mesh(ext(prof([[-1.2, 0.6 * lowK], [0.2, 0.6 * lowK], [0.16, 0.67 * lowK], [-1.15, 0.67 * lowK]]), 1.36, 0.03), MAT.paint));
    } else { g.add(box(0.5, 0.35, 0.7, MAT.rider, 0, 0.3, -0.2)); g.add(box(1.9, 0.05, 0.5, MAT.paint, 0, 0.55, -2.1)); }
    g.add(box(1.1, 0.16, 0.05, MAT.black, 0, -0.18, 2.27), box(1.8, 0.12, 4.3, MAT.black, 0, -0.36, 0));
    [-0.6, 0.6].forEach((x) => g.add(box(0.42, 0.1, 0.05, MAT.lamp, x, -0.04, 2.24), box(0.4, 0.09, 0.05, MAT.tail, x, 0, -2.3)));
    g.scale.set(W / 1.86, (H / 1.3) * 1.0, L / 4.56); g.position.y = yb + 0.36 * H / 1.3;
    body.add(g);
  } else if (/bus/i.test(v.name)) {   // double-decker
    const h = H - 0.4, y0 = yb + 0.15;
    body.add(box(W, h, L, MAT.paint, 0, y0 + h / 2, 0));
    body.add(box(W + 0.02, 0.7, L * 0.86, MAT.win, 0, y0 + 1.4, -0.2), box(W + 0.02, 0.7, L * 0.9, MAT.win, 0, y0 + 3.0, -0.1));
    body.add(box(W * 0.9, 0.9, 0.04, MAT.glass, 0, y0 + 1.5, L / 2 + 0.01));
    [-0.9, 0.9].forEach((x) => body.add(box(0.3, 0.15, 0.04, MAT.lamp, x, y0 + 0.45, L / 2 + 0.02), box(0.25, 0.2, 0.04, MAT.tail, x, y0 + 0.5, -L / 2 - 0.02)));
  } else if (v.type === 'Trucks') {  // cab + body or bed
    const cabL = Math.min(2.0, L * 0.38), y0 = yb + 0.1, hc = H - 0.45;
    const van = /daily|carry|g-wagon/i.test(v.name);
    body.add(box(W, hc, van ? L : cabL, MAT.paint, 0, y0 + hc / 2, van ? 0 : L / 2 - cabL / 2));
    body.add(box(W * 0.92, hc * 0.35, 0.05, MAT.glass, 0, y0 + hc * 0.7, L / 2 - (van ? 0.35 : 0.02) + 0.03));
    if (!van) body.add(box(W, 0.55, L - cabL, MAT.paint, 0, y0 + 0.28, -cabL / 2));
    [-W / 2 + 0.25, W / 2 - 0.25].forEach((x) => body.add(box(0.3, 0.14, 0.04, MAT.lamp, x, y0 + 0.4, L / 2 + 0.02), box(0.2, 0.25, 0.04, MAT.tail, x, y0 + 0.5, -L / 2 - 0.02)));
  } else if (v.bike) {                // frame, tank, seat and a rider in a black suit
    const y0 = yb + 0.1;
    body.add(box(0.28, 0.35, L * 0.55, MAT.paint, 0, y0 + 0.45, 0.05));
    body.add(box(0.3, 0.12, L * 0.3, MAT.black, 0, y0 + 0.68, -0.25));
    body.add(box(0.36, 0.55, 0.28, MAT.rider, 0, y0 + 1.0, -0.2), box(0.26, 0.26, 0.26, MAT.rider, 0, y0 + 1.42, -0.1));
    body.add(box(0.14, 0.1, 0.05, MAT.lamp, 0, y0 + 0.62, L / 2 - 0.15), box(0.14, 0.08, 0.05, MAT.tail, 0, y0 + 0.6, -L / 2 + 0.1));
  } else {                            // Tuk Tuk, Forklift
    const y0 = yb + 0.1;
    body.add(box(W, 0.45, L, MAT.paint, 0, y0 + 0.25, 0));
    if (/fork/i.test(v.name)) { body.add(box(0.12, 2.4, 0.12, MAT.black, -0.4, y0 + 1.4, L / 2), box(0.12, 2.4, 0.12, MAT.black, 0.4, y0 + 1.4, L / 2), box(0.9, 0.05, 1.1, MAT.chrome, 0, y0 + 0.2, L / 2 + 0.55)); body.add(box(W * 0.9, 0.06, 1.4, MAT.black, 0, y0 + 2.1, -0.2)); }
    else { body.add(box(W * 0.95, 0.06, L * 0.85, MAT.paint, 0, y0 + 1.75, -0.1)); body.add(box(0.06, 1.3, 0.06, MAT.black, -W / 2 + 0.05, y0 + 1.1, -L / 2 + 0.2), box(0.06, 1.3, 0.06, MAT.black, W / 2 - 0.05, y0 + 1.1, -L / 2 + 0.2)); }
    body.add(box(0.2, 0.12, 0.05, MAT.lamp, 0, y0 + 0.5, L / 2 + 0.02));
  }
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(W + 0.3, L + 0.3), MAT.under); glow.rotation.x = -Math.PI / 2; glow.position.y = yb - 0.25;   // underglow
  body.add(glow);
  headL.position.set(0, 0.7 - S.yCg, L / 2 - S.zCg - 0.2); headL.target.position.set(0, -1.5, 20); ugl.position.set(0, 0.15 - S.yCg, -S.zCg);
  carObj.add(headL, headL.target);
  // wheels: bikes show one centred wheel per axle
  const r = S.radius, tw = v.bike ? 0.14 : Math.min(0.42, 0.18 + S.mass / 20000);
  carObj.userData.wheels = S.wheels.map((w, i) => {
    const g = new THREE.Group(); const spin = new THREE.Group(); g.add(spin);
    const hide = v.bike && i % 2 === 1;
    const tyre = new THREE.Mesh(new THREE.CylinderGeometry(r, r, tw, 28), MAT.black); tyre.rotation.z = Math.PI / 2;
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.66, r * 0.66, tw + 0.01, 10), MAT.chrome); rim.rotation.z = Math.PI / 2;
    spin.add(tyre, rim);
    for (let k = 0; k < 5; k++) { const s = new THREE.Mesh(new THREE.BoxGeometry(tw + 0.02, 0.05, r * 1.2), MAT.black); s.rotation.x = k * Math.PI / 5; spin.add(s); }
    g.visible = !hide; carObj.add(g);
    return { g, spin, x: v.bike ? 0 : (v.threeWheel && w.front ? 0 : w.p[0]) };
  });
  carObj.userData.wheels.forEach((wv, i) => { if (v.threeWheel && S.wheels[i].front && i === 1) wv.g.visible = false; });
  carObj.userData.v = v;
  addCarFx(S);
}
// the game-ready model (GLB, carried inside a PNG like the map data), loaded when a vehicle is picked and cached
const gltfLoader = new GLTFLoader(); const MODEL_CACHE = new Map(); let modelToken = 0;
function loadModel(v) {
  if (!MODEL_CACHE.has(v.id)) {
    MODEL_CACHE.set(v.id, fetchPacked('veh/' + v.model.file + '_glb.png').then((bytes) => gltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')));
    MODEL_CACHE.get(v.id).catch(() => MODEL_CACHE.delete(v.id));
  }
  return MODEL_CACHE.get(v.id);
}
// one drawable copy of a game-ready model: paint and neon materials of its own, the wheel rig, and a lean group placed
// so the vehicle's centre of mass sits at the group's origin. Used for your car and for other players' cars.
// neon underglow (25 Dec): the model's glow plane gets a soft texture that fades out smoothly toward every edge
// (no visible rectangle), slightly larger and dimmer, so it reads as light spilling on the road
const NEON_TEX = (() => {
  const n = 128, c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d'), im = g.createImageData(n, n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = Math.abs((x + 0.5) / n * 2 - 1), v = Math.abs((y + 0.5) / n * 2 - 1);
    const d = Math.pow(Math.pow(u, 3) + Math.pow(v, 3), 1 / 3);                 // rounded rectangle
    const t = Math.min(1, Math.max(0, (d - 0.15) / 0.85)), a = Math.pow(1 - t * t * (3 - 2 * t), 1.6);
    const k = (y * n + x) * 4; im.data[k] = im.data[k + 1] = im.data[k + 2] = 255; im.data[k + 3] = Math.round(a * 255);
  }
  g.putImageData(im, 0, 0); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
})();
function softNeon(o, grow = true) {
  o.material = o.material.clone(); o.material.map = NEON_TEX; o.material.alphaMap = null; o.material.transparent = true;
  o.material.opacity = 0.55; o.material.blending = THREE.AdditiveBlending; o.material.depthWrite = false; o.material.needsUpdate = true;
  o.material.polygonOffset = true; o.material.polygonOffsetFactor = -4; o.material.polygonOffsetUnits = -4;
  if (grow) { o.scale.x *= 1.2; o.scale.z *= 1.15; }
}
// In the race the glow is not part of the car body (which pitches and rolls and dips into the road): it lies on the road
// itself, fitted each frame to the ground under the car, lifted a few cm, and fades out when the car is in the air.
function makeGlow(o, S) {
  const bb = new THREE.Box3().setFromObject(o); o.removeFromParent();
  const w = (bb.max.x - bb.min.x) * 1.2, l = (bb.max.z - bb.min.z) * 1.15;
  const g = new THREE.PlaneGeometry(w, l); g.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(g, o.material); m.matrixAutoUpdate = false; m.frustumCulled = false; m.renderOrder = 2;
  m.userData = { cx: (bb.min.x + bb.max.x) / 2, cz: (bb.min.z + bb.max.z) / 2 - S.zCg, w, l, yCg: S.yCg };
  return m;
}
const _gX = new THREE.Vector3(), _gY = new THREE.Vector3(), _gZ = new THREE.Vector3();
function placeGlow(gm, src) {
  if (!gm) return;
  src.updateMatrixWorld(); const e = src.matrixWorld.elements, u = gm.userData;
  let rx = e[0], rz = e[2], L = Math.hypot(rx, rz) || 1; rx /= L; rz /= L;          // car right and forward, flattened
  let fx = e[8], fz = e[10]; L = Math.hypot(fx, fz) || 1; fx /= L; fz /= L;
  const py = e[13], cx = e[12] + rx * u.cx + fx * u.cz, cz = e[14] + rz * u.cx + fz * u.cz;
  const hw = u.w * 0.4, hl = u.l * 0.4;
  const H = (a, b) => { const g = ground(cx + rx * a + fx * b, cz + rz * a + fz * b, py + 1); return g ? g.h : null; };
  const hc = H(0, 0), hf = H(0, hl), hb = H(0, -hl), hr = H(hw, 0), hL = H(-hw, 0);
  if (hc === null) { gm.visible = false; return; }
  const f = hf ?? hc, b = hb ?? hc, r = hr ?? hc, l = hL ?? hc;
  const y0 = Math.max(hc, (f + b + r + l) / 4);
  _gX.set(rx, (r - l) / (2 * hw), rz).normalize(); _gZ.set(fx, (f - b) / (2 * hl), fz).normalize(); _gY.crossVectors(_gZ, _gX).normalize();
  gm.matrix.makeBasis(_gX, _gY, _gZ).setPosition(cx, y0 + 0.06, cz); gm.matrixWorldNeedsUpdate = true;
  const air = py - y0 - u.yCg;                                                          // height of the car above its normal ride
  const k = Math.min(1, Math.max(0, 1 - (air - 0.25) / 1.2));
  gm.visible = k > 0.01 && src.visible; gm.material.opacity = 0.55 * k;
}
function makeModelInstance(gl, S, paint, neon) {
  const root = gl.scene.clone(true);
  const paints = [], neons = []; let neonMesh = null;
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = false;
    const n = o.material && o.material.name;
    if (n === 'M_Paint') { o.material = o.material.clone(); o.material.color.set(paint); paints.push(o.material); }
    else if (n === 'M_Neon') { softNeon(o, false); o.material.color.set(neon); neons.push(o.material); neonMesh = o; }
    else if (n === 'M_Lights') { o.material = o.material.clone(); o.material.emissiveIntensity = (o.material.emissiveIntensity || 1) * 2; }
  });
  root.updateMatrixWorld(true); const glow = neonMesh ? makeGlow(neonMesh, S) : null;
  const find = (name) => root.getObjectByName(name);
  const lean = new THREE.Group(); lean.position.set(0, -S.yCg, -S.zCg); lean.add(root);
  const qq = (o) => (o ? o.quaternion.clone() : null);
  const rig = S.wheels.map((w) => {
    const steer = find('Steer_' + w.node), wheel = find('Wheel_' + w.node), mover = steer || wheel;
    return { steer, wheel, mover, y0: mover ? mover.position.y : 0, qs: qq(steer), qw: qq(wheel) };
  });
  return { lean, root, rig, paints, neons, glow };
}
async function attachModel(v, S) {
  if (!v.model) return;
  const tok = ++modelToken;
  let gl; try { gl = await loadModel(v); } catch (e) { console.warn('model', v.model.file, e); flash('Model could not load: placeholder shown'); return; }
  if (tok !== modelToken) return;                       // another vehicle was picked meanwhile
  const M = makeModelInstance(gl, S, PLAYER.color, PLAYER.neon);
  carObj.clear(); carObj.add(M.lean, headL, headL.target);
  if (playerGlow) scene.remove(playerGlow); playerGlow = M.glow; if (playerGlow) scene.add(playerGlow);
  carObj.userData = { glb: M, wheels: [], v, body: M.lean };
  addCarFx(S);
  setPaint(PLAYER.color); setNeon(PLAYER.neon);
}
const _qa = new THREE.Quaternion(), AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0);
function updateVehicleVisual() {
  const S = car.S, G = carObj.userData.glb;
  if (G) {
    const done = new Set();
    car.wheels.forEach((w, i) => {
      const r = G.rig[i]; if (!r || !r.mover || done.has(r.mover)) return; done.add(r.mover);
      r.mover.position.y = r.y0 + Math.max(-0.15, Math.min(0.2, w.comp - S.sag));
      if (r.steer) r.steer.quaternion.copy(r.qs).multiply(_qa.setFromAxisAngle(AY, w.steer));
      if (r.wheel) r.wheel.quaternion.copy(r.qw).multiply(_qa.setFromAxisAngle(AX, w.spin));
    });
    G.lean.rotation.z = S.bike ? car.lean : 0;
    return;
  }
  car.wheels.forEach((w, i) => { const v = carObj.userData.wheels[i]; if (!v) return; v.g.position.set(v.x, w.p[1] - (S.rest - w.comp), w.p[2]); v.g.rotation.y = w.steer; v.spin.rotation.x = w.spin; });
  if (S.bike && carObj.userData.body) { carObj.userData.body.rotation.z = car.lean; carObj.userData.wheels.forEach((v) => { v.g.rotation.z = car.lean; }); }
}
function setNeon(col) { MAT.under.color.set(col); ugl.color.set(col); for (const m of (carObj.userData.glb ? carObj.userData.glb.neons : [])) m.color.set(col); }
function setPaint(col) { MAT.paint.color.set(col); for (const m of (carObj.userData.glb ? carObj.userData.glb.paints : [])) m.color.set(col); }
// your own vehicle's nitro effects (rebuilt with the vehicle); the blue light is always there, so no shader recompiles
let myFlames = null, myTrails = null, nitroK = 0, wasNitro = false;
const nitroLight = new THREE.PointLight(0x4f8cff, 0, 9, 2);
function addCarFx(S) {
  if (!myFlames || myFlames.S !== S) { myFlames = NFX.makeFlames(S); myFlames.S = S; }
  if (!myTrails || myTrails.S !== S) { if (myTrails) myTrails.dispose(); myTrails = NFX.makeTrails(S); myTrails.S = S; }
  nitroLight.position.set(0, 0.4 - (S.yCg ?? 0.5), -S.halfL + (S.boxZ || 0) - 0.6);
  carObj.add(myFlames.obj, nitroLight);
}
function nitroFx(dt) {
  nitroK += ((car.nitroOn ? 1 : 0) - nitroK) * Math.min(1, dt * (car.nitroOn ? 9 : 4));
  if (car.nitroOn && !wasNitro) shake = Math.min(0.4, shake + 0.14);      // a short kick when it lights
  wasNitro = !!car.nitroOn;
  if (myFlames) myFlames.set(nitroK, dt);
  if (myTrails) myTrails.update(carObj, car.nitroOn, dt);
  nitroLight.intensity = nitroK * 6 * (0.8 + Math.random() * 0.4);
  const st = nitroK * Math.min(1, Math.abs(car.speed) / 25);
  edgeBlur.uniforms.strength.value = st; edgeBlur.enabled = st > 0.02;
}
function setVehicle(id) {
  const v = vehicleById(id); PLAYER.vehicle = v.id; savePlayer();
  const S = buildSpec(v); car.setSpec(S); buildBody(v, S); setPaint(PLAYER.color); setNeon(PLAYER.neon);
  attachModel(v, S);
}
setVehicle(PLAYER.vehicle);

// ------------------------------------------------------------ race: start grid, checkpoints, finish
// HOOKS: multiplayer (mp.js) listens to what happens in your race; CAM lets cinematics (cine.js) take the camera
const HOOKS = { onPickup: null, onDoor: null, onFinish: null, mp: () => false };
const CAM = { override: null, spectate: null };
const T = META.track;
const toThree = (x, y) => [x, -y];
const headingOf = (dx, dy) => Math.atan2(dx, -dy);            // model direction -> vehicle heading
const G1 = T.grid[0];
function placeOnGrid(slot = RACE.slot || 0) {
  const G = T.grid[Math.min(slot, T.grid.length - 1)] || G1;
  const hd = G.heading_deg * Math.PI / 180; const [x, z] = toThree(G.x, G.y);
  const g = ground(x, z, G.z + 5); car.reset(x, (g ? g.h : G.z) + 0.6 + car.S.radius + car.S.rest - car.S.wheels[0].p[1], z, headingOf(Math.cos(hd), Math.sin(hd)));
  car.vel = [0, 0, 0]; car.w = [0, 0, 0];
}
const RACE = { state: 'countdown', t0: 0, time: 0, next: 0, best: null, countdown: 3.5, lastCP: -1, pressAt: 99, thPrev: false, rev: 0, launchWindow: 0, slot: 0, goAt: 0 };
function launchBoost() { const f = car.forward; car.vel[0] += f[0] * 4; car.vel[2] += f[2] * 4; flash('Perfect launch!'); }
// best times per vehicle, saved in the browser with player and vehicle name
const bestKey = () => 'ons_best_' + PLAYER.vehicle;
function loadBest() { try { const b = JSON.parse(localStorage.getItem(bestKey()) || 'null'); RACE.best = b ? b.t : null; } catch (e) { RACE.best = null; } }
loadBest();
const GATES = T.checkpoints.map((c) => ({ x: c.x, y: c.y, dx: c.dir[0], dy: c.dir[1], w: c.width, resp: c.respawn }));
GATES.push({ x: T.finish.line_center[0], y: T.finish.line_center[1], dx: T.finish.dir[0], dy: T.finish.dir[1], w: T.finish.width + 4, finish: true });
let prevSide = null;
function raceUpdate(dt) {
  if (RACE.state === 'intro' || RACE.state === 'wait' || RACE.state === 'spectate') {   // multiplayer: held on the grid or watching
    const th = car.input.throttle > 0.5; RACE.rev += ((th ? 1 : 0) - RACE.rev) * Math.min(1, dt * 5);
    car.input = { throttle: 0, brake: 0, steer: 0, handbrake: 1, hold: true };
    return;
  }
  if (RACE.state === 'countdown') {
    if (HOOKS.mp()) RACE.countdown = (RACE.goAt - HOOKS.now()) / 1000; else RACE.countdown -= dt;
    const n = Math.ceil(RACE.countdown);
    $('big').textContent = RACE.countdown > 0.5 ? (n > 3 ? '3' : String(Math.max(1, n))) : 'GO!';
    $('big').classList.toggle('hide', HOOKS.mp() && RACE.countdown > 3);
    // the car is held on the grid; the throttle revs the engine. Pressed within 0.5 s of GO = launch boost,
    // held from earlier = jump start (the engine bogs for a second)
    const th = car.input.throttle > 0.5;
    if (th && !RACE.thPrev) RACE.pressAt = RACE.countdown;
    RACE.thPrev = th; RACE.rev += ((th ? 1 : 0) - RACE.rev) * Math.min(1, dt * 5);
    car.input = { throttle: 0, brake: 0, steer: 0, handbrake: 1, hold: true };
    if (n !== RACE.lastBeep && RACE.countdown > 0 && n <= 3) { RACE.lastBeep = n; beep(false); }
    if (RACE.countdown <= 0) {
      car.gear = 1; RACE.state = 'race'; setTimeout(() => $('big').classList.add('hide'), 700);
      RACE.t0 = performance.now() + (HOOKS.mp() ? Math.min(0, RACE.countdown) * 1000 : 0);   // shared start time in multiplayer
      beep(true);
      if (th && RACE.pressAt <= 0.5) launchBoost();
      else if (th) { car.launchCut = 1.0; flash('Jump start!'); }
      else RACE.launchWindow = 0.5;
    }
    return;
  }
  if (RACE.state !== 'race') return;
  if (RACE.launchWindow > 0) { RACE.launchWindow -= dt; if (car.input.throttle > 0.5) { RACE.launchWindow = 0; launchBoost(); } }
  RACE.time = (performance.now() - RACE.t0) / 1000;
  const G = GATES[RACE.next]; if (!G) return;
  const px = car.pos[0], py = -car.pos[2];
  const along = (px - G.x) * G.dx + (py - G.y) * G.dy, lat = Math.abs(-(px - G.x) * G.dy + (py - G.y) * G.dx);
  const side = along > 0;
  if (prevSide === false && side && lat < G.w / 2 + 2) {
    if (G.finish) {
      RACE.state = 'done'; const t = RACE.time;
      const nb = !RACE.best || t < RACE.best; if (nb) { RACE.best = t; try { localStorage.setItem(bestKey(), JSON.stringify({ t, player: PLAYER.name, vehicle: vehicleById(PLAYER.vehicle).name })); } catch (e) { /* storage unavailable */ } }
      $('big').innerHTML = 'FINISH<br><small>' + fmt(t) + (nb ? ' · new best' : '') + '</small>' + (HOOKS.mp() ? '' : '<br><small class="hint">Press Enter to race again · G for the garage</small>'); $('big').classList.remove('hide');
      if (HOOKS.onFinish) HOOKS.onFinish(t); else { fireworks(true); crowd(); }
    } else { RACE.lastCP = RACE.next; flash('Checkpoint ' + (RACE.next + 1) + ' · ' + fmt(RACE.time)); }
    RACE.next++; prevSide = null; return;
  }
  prevSide = side;
}
// reset everything for a new race; state 'countdown' (solo: 3.5 s from now) or a multiplayer phase
function resetRace(state = 'countdown', slot = 0) {
  resetBreakables(); for (const p of PUPS) { p.away = 0; p.grp.visible = true; } NITRO.bar = 0; RACE.slot = slot; placeOnGrid(slot);
  Object.assign(RACE, { state, countdown: 3.5, next: 0, lastCP: -1, time: 0, pressAt: 99, thPrev: false, launchWindow: 0, lastBeep: 0 });
  car.launchCut = 0; prevSide = null; loadBest(); $('big').classList.add('hide'); CAM.spectate = null;
}
function restartRace() { if (HOOKS.mp()) return; resetRace('countdown', 0); }
function respawn() {
  const c = RACE.lastCP >= 0 ? T.checkpoints[RACE.lastCP].respawn : null;
  if (!c) { placeOnGrid(); return; }
  const hd = c.heading_deg * Math.PI / 180; const [x, z] = toThree(c.x, c.y); const g = ground(x, z, c.z + 5);
  car.reset(x, (g ? g.h : c.z) + 0.6 + car.S.radius + car.S.rest - car.S.wheels[0].p[1], z, headingOf(Math.cos(hd), Math.sin(hd))); prevSide = null;
}
const fmt = (t) => { const m = Math.floor(t / 60), s = t - m * 60; return m + ':' + (s < 10 ? '0' : '') + s.toFixed(2); };
HOOKS.now = () => Date.now();
placeOnGrid();

// ------------------------------------------------------------ input
const keys = {};
addEventListener('keydown', (e) => {
  if (!READY || garageOpen()) return;
  keys[e.code] = true;
  if (e.code === 'KeyR') { respawn(); flash('Back on the track'); }
  if (e.code === 'Enter') restartRace();
  if (e.code === 'Space' && RACE.state === 'intro') MP.skipVote();
  if (e.code === 'KeyC') camMode = (camMode + 1) % 4;
  if (e.code === 'KeyT') { car.tractionControl = !car.tractionControl; flash('Traction control ' + (car.tractionControl ? 'on' : 'off')); }
  if (e.code === 'KeyB') { bloomOn = !bloomOn; flash('Glow ' + (bloomOn ? 'on' : 'off')); }
  if (e.code === 'KeyH' || e.code === 'Escape') $('help').classList.toggle('hide');
  if (e.code === 'KeyM') $('mapwrap').classList.toggle('big');
  if (e.code === 'KeyG') openGarage();
  if (e.code === 'F10') { e.preventDefault(); toggleTune(); }
  audioStart();
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
});
addEventListener('keyup', (e) => { keys[e.code] = false; });
const nitroKey = () => !!(keys.ShiftLeft || keys.ShiftRight);
function readInput() {
  let th = (keys.KeyW || keys.ArrowUp) ? 1 : 0, br = (keys.KeyS || keys.ArrowDown) ? 1 : 0;
  let st = ((keys.KeyA || keys.ArrowLeft) ? 1 : 0) - ((keys.KeyD || keys.ArrowRight) ? 1 : 0);
  let hb = keys.Space ? 1 : 0;
  const gp = navigator.getGamepads ? [...navigator.getGamepads()].find((g) => g) : null;
  if (gp) {
    const ax = gp.axes[0] || 0; if (Math.abs(ax) > 0.08) st = -ax;
    if (gp.buttons[7]) th = Math.max(th, gp.buttons[7].value); if (gp.buttons[6]) br = Math.max(br, gp.buttons[6].value);
    if (gp.buttons[0] && gp.buttons[0].pressed) hb = 1;
  }
  const hold = garageOpen();
  if (hold) { th = 0; br = 1; st = 0; hb = 1; }
  car.input = { throttle: th, brake: br, steer: st, handbrake: hb, hold };
}

// ------------------------------------------------------------ audio (25 Dec): each vehicle's own engine profile
// from VEHICLES\GAME_READY\audio (synthesised placeholders until real recordings are added there), with turbo,
// pops, tyre squeal and wind; plus a rough rolling sound on gravel, grass, water and pavers
const CA = new CarAudio({ cullDistance: 180, liteDistance: 60, whine: 0.3 });   // turbo whine toned down (25 Dec)
let voice = null, voiceFor = null, voiceBusy = false, rough = null, lastGear = 1;
function audioStart() {
  CA.unlock().then(() => {
    CA.setVolume(soundOn ? 0.8 : 0); CA.setEnvironment('street');
    if (!rough) {   // surface noise
      const c = CA.ctx, nb = c.createBuffer(1, c.sampleRate, c.sampleRate), d = nb.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      const ns = c.createBufferSource(); ns.buffer = nb; ns.loop = true;
      const nf = c.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 700; nf.Q.value = 1.5;
      const ng = c.createGain(); ng.gain.value = 0; ns.connect(nf); nf.connect(ng); ng.connect(CA.master); ns.start();
      rough = { ng, nf };
    }
    ensureVoice();
  }).catch(() => { /* sound blocked: the game runs silent */ });
}
async function ensureVoice() {
  if (!CA.ready || voiceBusy) return;
  const v = vehicleById(PLAYER.vehicle), name = v.model ? v.model.file : 'BMW_M3_E30';
  if (voiceFor === name) return;
  voiceBusy = true;
  try {
    const nv = await CA.addCar(name, { local: true });
    if (voice) { voice.dispose(); CA.cars.delete(voice); }
    voice = nv; voiceFor = name;
  } catch (e) { console.warn('engine sound', e); voiceFor = name; }
  voiceBusy = false;
}
const _fw = new THREE.Vector3();
function audioUpdate(dt) {
  if (!CA.ready) return;
  ensureVoice();
  const S = car.S, spd = Math.abs(car.speed);
  if (voice) {
    const P = voice.P, f = Math.max(0, (car.rpm - S.idle) / (S.redline - S.idle));
    const sk = car.drifting ? 0.85 : Math.max(...car.wheels.map((w) => (w.contact ? w.skid : 0)));
    voice.update({ rpm: P.idle + f * (P.redline - P.idle), throttle: RACE.state === 'countdown' ? RACE.rev : car.input.throttle,
      speed: spd, slip: sk, position: car.pos, velocity: car.vel }, dt);
    if (car.gear !== lastGear && car.gear > 0 && lastGear > 0) voice.shift();
    lastGear = car.gear;
  }
  camera.getWorldDirection(_fw); CA.setListener(camera.position, _fw, camera.up, car.vel);
  if (rough) {
    const k = { loose: 0.5, grass: 0.35, water: 0.5, pavers: 0.14 }[car.surface.kind] || 0;
    const t = CA.ctx.currentTime;
    rough.nf.frequency.setTargetAtTime(car.surface.kind === 'water' ? 1800 : 700, t, 0.1);
    rough.ng.gain.setTargetAtTime(k * Math.min(1, spd / 15) * 0.5, t, 0.08);
  }
}
// countdown beeps (3, 2, 1, then a higher GO) and a crowd cheer at the finish
function beep(go) {
  if (!CA.ready || !soundOn) return;
  const c = CA.ctx, o = c.createOscillator(), g = c.createGain(), t = c.currentTime;
  o.type = 'square'; o.frequency.value = go ? 1320 : 660; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.18, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + (go ? 0.55 : 0.22)); o.connect(g); g.connect(CA.master); o.start(t); o.stop(t + 0.6);
}
function crowd() {
  if (!CA.ready || !soundOn) return;
  const c = CA.ctx, len = c.sampleRate * 3.5, b = c.createBuffer(2, len, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) { const d = b.getChannelData(ch); let y = 0; for (let i = 0; i < len; i++) { y = y * 0.97 + (Math.random() * 2 - 1) * 0.03; const env = Math.min(1, i / (c.sampleRate * 0.3)) * Math.max(0, 1 - i / len); d[i] = (Math.random() * 2 - 1) * 0.5 * env + y * 6 * env * (0.6 + 0.4 * Math.sin(i / c.sampleRate * 9 + ch)); } }
  const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(); s.buffer = b; f.type = 'bandpass'; f.frequency.value = 1400; f.Q.value = 0.6; g.gain.value = 0.35;
  s.connect(f); f.connect(g); g.connect(CA.master); s.start();
}
let soundOn = true;
$('helpbtn').addEventListener('click', () => $('help').classList.toggle('hide'));
$('snd').addEventListener('click', () => { soundOn = !soundOn; $('snd').textContent = soundOn ? 'Sound on' : 'Sound off'; audioStart(); if (CA.ready) CA.setVolume(soundOn ? 0.8 : 0); });
function flash(t) { const f = $('flash'); f.textContent = t; f.classList.remove('hide'); clearTimeout(flash.t); flash.t = setTimeout(() => f.classList.add('hide'), 1400); }

// ------------------------------------------------------------ camera
let shake = 0, fovNow = 62, camSwingNow = 0;
let camMode = 0; const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(); let camInit = false;
function updateCamera(dt) {
  const SP = CAM.spectate;          // watching another player's car (multiplayer)
  const p = SP ? new THREE.Vector3(...SP.pos) : new THREE.Vector3(...car.pos), q = SP ? new THREE.Quaternion(...SP.q) : new THREE.Quaternion(...car.q);
  const fw = new THREE.Vector3(0, 0, 1).applyQuaternion(q); fw.y = 0; fw.normalize();
  const spd = SP ? SP.speed : Math.abs(car.speed);
  let want, look;
  const L = (SP ? SP.S : car.S).halfL * 2, Hh = (SP ? SP.S : car.S).height;
  // drift camera (25 Dec): while sliding, the chase camera swings from behind the nose towards behind the direction of
  // travel, so the drift angle shows on screen and you see where you are going
  const hs = SP ? 0 : Math.hypot(car.vel[0], car.vel[2]);
  const slide = hs > 5 && car.speed > 0 ? Math.min(1, Math.abs(car.beta) / 0.6) : 0;
  camSwingNow += (DRIFT.camSwing * slide - camSwingNow) * Math.min(1, dt * 3);
  let cd = fw;
  if (hs > 1) {
    const cx = fw.x * (1 - camSwingNow) + car.vel[0] / hs * camSwingNow, cz = fw.z * (1 - camSwingNow) + car.vel[2] / hs * camSwingNow, cl = Math.hypot(cx, cz) || 1;
    cd = new THREE.Vector3(cx / cl, 0, cz / cl);
  }
  const nk = SP ? 0 : nitroK;      // nitro punch: the camera drops back and a little lower
  if (camMode === 0) { want = p.clone().addScaledVector(cd, -(3.2 + L * 0.7) - spd * 0.04 - nk * 1.6).add(new THREE.Vector3(0, 1.1 + Hh * 0.8 - nk * 0.3, 0)); look = p.clone().addScaledVector(cd, 4).add(new THREE.Vector3(0, 0.4 + Hh * 0.3, 0)); }
  else if (camMode === 1) { want = p.clone().addScaledVector(cd, -(8 + L) - nk * 2).add(new THREE.Vector3(0, 3.5 + Hh * 1.5 - nk * 0.4, 0)); look = p.clone().addScaledVector(cd, 6); }
  else if (camMode === 2) { want = p.clone().add(new THREE.Vector3(0, Hh * 0.42, 0).applyQuaternion(q)).addScaledVector(fw, 0.3); look = want.clone().add(new THREE.Vector3(0, 0, 10).applyQuaternion(q)); }
  else { want = p.clone().add(new THREE.Vector3(0, 70, 0.01)); look = p.clone(); }
  // cinematics (flyby, dolly into the countdown, finish orbit) take over the camera
  const ov = CAM.override ? CAM.override({ pos: want.clone(), look: look.clone(), car: p.clone() }) : null;
  if (ov) {
    camPos.copy(ov.pos); camLook.copy(ov.look); camInit = true;
    camera.position.copy(camPos); camera.lookAt(camLook);
    fovNow = ov.fov || 62; camera.fov = fovNow; camera.updateProjectionMatrix();
    return;
  }
  const k = camMode === 2 ? 1 : 1 - Math.exp(-dt * 6);
  if (!camInit) { camPos.copy(want); camLook.copy(look); camInit = true; }
  camPos.lerp(want, k); camLook.lerp(look, camMode === 2 ? 1 : 1 - Math.exp(-dt * 10));
  const g = ground(camPos.x, camPos.z, camPos.y + 1); if (g && camPos.y < g.h + 0.8 && camMode !== 2) camPos.y = g.h + 0.8;
  // sense of speed: wider view as speed rises (more with nitro), light shake at speed, on rough surfaces and on impacts
  const rough = SP ? 0 : { loose: 1, grass: 0.8, pavers: 0.35, water: 1 }[car.surface.kind] || 0;
  shake = Math.max(shake * Math.exp(-dt * 6), 0);
  const amp = (camMode === 3 ? 0 : 1) * (Math.min(1, (spd / 85) ** 2) * 0.035 + rough * Math.min(1, spd / 20) * 0.06 + shake);
  camera.position.copy(camPos).add(new THREE.Vector3((Math.random() - 0.5) * amp, (Math.random() - 0.5) * amp, (Math.random() - 0.5) * amp));
  camera.lookAt(camLook);
  fovNow += ((62 + Math.min(22, spd * 0.24) + nk * 14) - fovNow) * Math.min(1, dt * (nk > 0.5 ? 7 : 4));
  camera.fov = fovNow; camera.updateProjectionMatrix();

}

// ------------------------------------------------------------ HUD & vector minimap
const mc = $('map'), mx = mc.getContext('2d');
function drawMap() {
  const big = $('mapwrap').classList.contains('big'); const Sz = mc.width = mc.height = big ? 520 : 200;
  const p = car.pos; const scale = big ? 0.12 : 0.55;
  const fw = car.forward, ang = Math.atan2(fw[0], -fw[2]);
  mx.fillStyle = '#0b0f18'; mx.fillRect(0, 0, Sz, Sz);
  mx.save(); mx.translate(Sz / 2, Sz / 2); if (!big) mx.rotate(-ang); mx.scale(scale, scale); mx.translate(-p[0], -p[2]);
  const line = (L, col, w, close) => { mx.strokeStyle = col; mx.lineWidth = w / scale; mx.beginPath(); L.forEach((q, i) => (i ? mx.lineTo(q[0], -q[1]) : mx.moveTo(q[0], -q[1]))); if (close) mx.closePath(); mx.stroke(); };
  line(T.left, '#ff2d55aa', 1.5, false); line(T.right, '#ff2d55aa', 1.5, false);
  for (const W of (T.walls || [])) line(W, '#ff2d55aa', 1.5, false);
  line(T.race_loop || T.route, '#ffffff44', 1, !T.race_loop); line(T.finish_approach, '#ffd23f', 2, false);
  const G = GATES[RACE.next]; if (G) { mx.fillStyle = G.finish ? '#ffd23f' : '#3ef0ff'; mx.beginPath(); mx.arc(G.x, -G.y, 7 / scale, 0, 7); mx.fill(); }
  mx.restore();
  mx.save(); mx.translate(Sz / 2, Sz / 2); if (big) mx.rotate(ang);
  mx.fillStyle = '#ffd23f'; mx.strokeStyle = '#111'; mx.lineWidth = 2; mx.beginPath(); mx.moveTo(0, -9); mx.lineTo(6, 7); mx.lineTo(0, 3); mx.lineTo(-6, 7); mx.closePath(); mx.fill(); mx.stroke(); mx.restore();
}
function hud() {
  const kmh = Math.abs(car.speed) * 3.6;
  $('spd').textContent = kmh.toFixed(0);
  $('gear').textContent = car.gear < 0 ? 'R' : (kmh < 1 && car.input.throttle < 0.1 ? 'N' : car.gear);
  $('rpm').style.width = Math.min(100, car.rpm / car.S.redline * 100).toFixed(1) + '%';
  $('rpm').classList.toggle('red', car.rpm > car.S.redline * 0.9);
  $('nitro').style.width = (NITRO.bar * 100).toFixed(1) + '%'; $('nitro').classList.toggle('on', !!car.nitroOn);
  $('drift').classList.toggle('hide', !car.drifting);
  $('surf').textContent = car.surface.kind === 'road' ? '' : SURF_LABEL[car.surface.kind] || '';
  $('tc').classList.toggle('off', !car.tractionControl);
  $('time').textContent = fmt(RACE.time);
  $('cp').textContent = Math.min(RACE.next, T.checkpoints.length) + ' / ' + T.checkpoints.length;
  $('best').textContent = RACE.best ? fmt(RACE.best) : '–';
  carObj.visible = RACE.state !== 'spectate' || !HOOKS.mp();
}

// ------------------------------------------------------------ skid marks
const SKN = 1500; const skidGeo = new THREE.PlaneGeometry(0.22, 0.6); skidGeo.rotateX(-Math.PI / 2);
const skid = new THREE.InstancedMesh(skidGeo, new THREE.MeshBasicMaterial({ color: 0x050505, transparent: true, opacity: 0.6, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }), SKN);
skid.count = 0; scene.add(skid); let skidI = 0; const skM = new THREE.Matrix4(), skQ = new THREE.Quaternion(), skP = new THREE.Vector3(), skS = new THREE.Vector3(1, 1, 1);
function addSkids() {
  const q = new THREE.Quaternion(...car.q); const fw = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
  skQ.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(fw.x, fw.z));
  car.wheels.forEach((w) => {
    if (!w.contact || w.skid < 0.35 || Math.abs(car.speed) < 2) return;
    const lp = new THREE.Vector3(w.p[0], w.p[1] - (car.S.rest - w.comp) - car.S.radius + 0.02, w.p[2]).applyQuaternion(q).add(new THREE.Vector3(...car.pos));
    const g = ground(lp.x, lp.z, lp.y + 0.5); if (!g) return;
    skP.set(lp.x, g.h + 0.02, lp.z); skid.setMatrixAt(skidI, skM.compose(skP, skQ, skS)); skidI = (skidI + 1) % SKN; skid.count = Math.min(SKN, skid.count + 1);
  });
  skid.instanceMatrix.needsUpdate = true;
}

// ------------------------------------------------------------ surface feedback: dust, grass, spray and drift smoke
const SURF_LABEL = { pavers: 'Pavers', wood: 'Wood deck', loose: 'Gravel', grass: 'Grass', water: 'Water' };
const PCOL = { loose: [0.55, 0.47, 0.36], grass: [0.22, 0.42, 0.16], water: [0.6, 0.75, 0.9], smoke: [0.62, 0.64, 0.7], pavers: [0.4, 0.4, 0.42] };
const PN = 600, PPOS = new Float32Array(PN * 3), PCLR = new Float32Array(PN * 3), PV = new Float32Array(PN * 3), PLIFE = new Float32Array(PN);
const pgeo = new THREE.BufferGeometry();
pgeo.setAttribute('position', new THREE.BufferAttribute(PPOS, 3)); pgeo.setAttribute('color', new THREE.BufferAttribute(PCLR, 3));
const pts = new THREE.Points(pgeo, new THREE.PointsMaterial({ size: 0.5, map: radialTex(64), vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false, sizeAttenuation: true }));
pts.frustumCulled = false; scene.add(pts); let pI = 0, pAcc = 0;
for (let i = 0; i < PN; i++) PPOS[i * 3 + 1] = -1e4;
function updateParticles(dt) {
  const spd = Math.hypot(car.vel[0], car.vel[2]);
  pAcc += dt;
  if (pAcc > 1 / 60) {
    pAcc = 0;
    car.wheels.forEach((w, i) => {
      if (!w.contact || w.front && !car.drifting) return;
      const kind = w.surf ? w.surf.kind : 'road';
      const rough = kind === 'loose' || kind === 'grass' || kind === 'water';
      const smoke = car.drifting || w.skid > 0.6;
      if (!(rough && spd > 3) && !smoke) return;
      const col = PCOL[rough ? kind : 'smoke'];
      const q = new THREE.Quaternion(...car.q);
      const lp = new THREE.Vector3(w.p[0], w.p[1] - car.S.rest - car.S.radius + 0.25, w.p[2]).applyQuaternion(q);
      for (let k = 0; k < (rough ? 2 : 1); k++) {
        const j = pI; pI = (pI + 1) % PN;
        PPOS[j * 3] = car.pos[0] + lp.x + (Math.random() - 0.5) * 0.4; PPOS[j * 3 + 1] = car.pos[1] + lp.y; PPOS[j * 3 + 2] = car.pos[2] + lp.z + (Math.random() - 0.5) * 0.4;
        PV[j * 3] = car.vel[0] * 0.25 + (Math.random() - 0.5) * 2; PV[j * 3 + 1] = 0.8 + Math.random() * 1.5; PV[j * 3 + 2] = car.vel[2] * 0.25 + (Math.random() - 0.5) * 2;
        PCLR[j * 3] = col[0]; PCLR[j * 3 + 1] = col[1]; PCLR[j * 3 + 2] = col[2]; PLIFE[j] = rough ? 0.9 : 1.4;
      }
    });
  }
  for (let j = 0; j < PN; j++) {
    if (PLIFE[j] <= 0) continue;
    PLIFE[j] -= dt;
    if (PLIFE[j] <= 0) { PPOS[j * 3 + 1] = -1e4; continue; }
    PV[j * 3] *= 1 - dt * 1.5; PV[j * 3 + 2] *= 1 - dt * 1.5; PV[j * 3 + 1] -= dt * 1.2;
    PPOS[j * 3] += PV[j * 3] * dt; PPOS[j * 3 + 1] += PV[j * 3 + 1] * dt; PPOS[j * 3 + 2] += PV[j * 3 + 2] * dt;
  }
  pgeo.attributes.position.needsUpdate = true; pgeo.attributes.color.needsUpdate = true;
}

// ------------------------------------------------------------ garage (24 Dec): top bar with name, ticks and RACE stays put;
// vehicles in a vertical list on the left; the picked vehicle in 3D on the right, with body and neon colours
// (step 1: you tick the categories yourself; in multiplayer the host ticks them and players pick inside them)
const NEONS = ['#18d0ff', '#00ff9c', '#b04dff', '#ff2bd6', '#ff2d55', '#ffb000', '#f4f1ea', '#2f5bff'];
const garageOpen = () => !$('garage').classList.contains('hide');
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function bar(label, k) { return `<div class="gbar"><span>${label}</span><i><b style="width:${(k * 100).toFixed(0)}%"></b></i></div>`; }
const effTicks = () => (MP && MP.ticks()) || PLAYER.ticks;   // in a race room the host's ticks decide
function renderTicks() {
  const T = effTicks(), locked = MP && MP.inRoom() && !MP.isHost();
  $('gticks').innerHTML =
    '<div><small>Vehicle type</small>' + TYPES.map((t) => `<label><input type="checkbox" data-g="types" data-k="${t}" ${T.types[t] ? 'checked' : ''} ${locked ? 'disabled' : ''}> ${t}</label>`).join('') + '</div>' +
    '<div><small>Vehicle class</small>' + CLASSES.map((c) => `<label><input type="checkbox" data-g="classes" data-k="${c}" ${T.classes[c] ? 'checked' : ''} ${locked ? 'disabled' : ''}> ${c}</label>`).join('') + '</div>';
  $('gticks').querySelectorAll('input').forEach((el) => el.addEventListener('change', () => {
    PLAYER.ticks = tick(PLAYER.ticks, el.dataset.g, el.dataset.k, el.checked); savePlayer();
    checkAllowed();
    renderTicks(); renderList();
  }));
}
function checkAllowed() {   // a vehicle outside the allowed categories: notice, ready reset, pick another
  if (allowed(vehicleById(PLAYER.vehicle), effTicks())) return;
  const first = VEHICLES.find((v) => allowed(v, effTicks()));
  if (first) { pickVehicle(first.id); flash('Your vehicle is no longer allowed: pick another'); }
  if (MP && MP.inRoom()) MP.setReady(false);
}
function renderList() {
  const top = $('glist').scrollTop;
  $('glist').innerHTML = TYPES.map((t) => `<h3>${t}</h3>` + VEHICLES.filter((v) => v.type === t).map((v) => {
    const ok = allowed(v, effTicks()), sel = v.id === PLAYER.vehicle;
    return `<button type="button" class="gcard${sel ? ' sel' : ''}" data-id="${v.id}" ${ok ? '' : 'disabled aria-disabled="true"'} aria-pressed="${sel}">
      ${v.model ? `<img src="veh/${v.model.file}.jpg" loading="lazy" alt="">` : ''}<strong>${esc(v.name)}</strong><em>${v.cls}</em>${bar('Top speed', v.bars.top)}${bar('Acceleration', v.bars.acc)}${bar('Handling', v.bars.hnd)}</button>`;
  }).join('')).join('');
  $('glist').scrollTop = top;
  $('glist').querySelectorAll('.gcard').forEach((el) => el.addEventListener('click', () => { if (!el.disabled) pickVehicle(el.dataset.id); }));
}
function swatches(id, list, cur, onPick, label) {
  $(id).innerHTML = list.map((c) => `<button type="button" class="sw${c.toLowerCase() === cur.toLowerCase() ? ' sel' : ''}" style="background:${c}" data-c="${c}" aria-label="${label} ${c}"></button>`).join('') +
    `<label class="swc">Own <input type="color" value="${cur}" aria-label="Own ${label.toLowerCase()} colour"></label>`;
  $(id).querySelectorAll('.sw').forEach((el) => el.addEventListener('click', () => { onPick(el.dataset.c); renderColours(); }));
  $(id).querySelector('input').addEventListener('input', (e) => onPick(e.target.value));
}
function renderColours() {
  swatches('gcols', COLOURS, PLAYER.color, (c) => { PLAYER.color = c; savePlayer(); setPaint(c); viewerColours(); if (MP) MP.setMe({ c }); }, 'Body');
  swatches('gneon', NEONS, PLAYER.neon, (c) => { PLAYER.neon = c; savePlayer(); setNeon(c); viewerColours(); if (MP) MP.setMe({ ne: c }); }, 'Neon');
}
function renderInfo() {
  const v = vehicleById(PLAYER.vehicle);
  $('gvname').textContent = v.name; $('gsel').textContent = v.type + ' · ' + v.cls;
  $('gbars').innerHTML = bar('Top speed', v.bars.top) + bar('Acceleration', v.bars.acc) + bar('Handling', v.bars.hnd);
}
function pickVehicle(id) {
  setVehicle(id); renderInfo(); showInViewer(vehicleById(id)); if (MP) MP.setMe({ v: id });
  $('glist').querySelectorAll('.gcard').forEach((el) => { const s = el.dataset.id === id; el.classList.toggle('sel', s); el.setAttribute('aria-pressed', s); if (s) el.scrollIntoView({ block: 'nearest' }); });
}
$('gname').addEventListener('input', (e) => { PLAYER.name = e.target.value.slice(0, 20); savePlayer(); if (MP) MP.setMe({ n: PLAYER.name }); });

// 3D viewer: its own small renderer, drawn only while the garage is open (the race behind it pauses drawing)
const GV = { r: null, token: 0, paints: [], neons: [], t0: performance.now() };
function initViewer() {
  if (GV.r) return;
  const cv = $('gcanvas');
  const r = new THREE.WebGLRenderer({ canvas: cv, antialias: true });
  r.setPixelRatio(Math.min(devicePixelRatio, 2)); r.outputColorSpace = THREE.SRGBColorSpace;
  r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.1;
  const sc = new THREE.Scene();
  try { sc.environment = createNightEnvironment(r); } catch (e) { /* plain lights only */ }
  const sk = createDuskSky(); sc.add(sk);
  sc.add(new THREE.HemisphereLight(0x8a9cff, 0x1a1420, 0.9));
  const key = new THREE.DirectionalLight(0xffe8d0, 1.6); key.position.set(4, 8, 5); sc.add(key);
  const rim = new THREE.DirectionalLight(0xff4fa3, 1.0); rim.position.set(-6, 3, -6); sc.add(rim);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(9, 72), new THREE.MeshStandardMaterial({ color: 0x0d1018, metalness: 0.6, roughness: 0.32 }));
  floor.rotation.x = -Math.PI / 2; sc.add(floor);
  const glow = new THREE.PointLight(PLAYER.neon, 6, 6, 2); glow.position.set(0, 0.25, 0); sc.add(glow);
  const cam = new THREE.PerspectiveCamera(35, 1, 0.1, 800);
  const ctl = new OrbitControls(cam, cv);
  Object.assign(ctl, { enableDamping: true, dampingFactor: 0.08, enablePan: false, autoRotate: true, autoRotateSpeed: 1.2, minPolarAngle: 0.25, maxPolarAngle: 1.48 });
  ctl.addEventListener('start', () => { ctl.autoRotate = false; });
  const holder = new THREE.Group(); sc.add(holder);
  Object.assign(GV, { r, sc, sk, cam, ctl, holder, glow, w: 0, h: 0 });
}
function viewerColours() {
  for (const m of GV.paints) m.color.set(PLAYER.color);
  for (const m of GV.neons) m.color.set(PLAYER.neon);
  if (GV.glow) GV.glow.color.set(PLAYER.neon);
}
async function showInViewer(v) {
  initViewer();
  const tok = ++GV.token;
  $('gload').textContent = 'Loading model…'; $('gload').classList.remove('hide');
  if (!v.model) { $('gload').textContent = 'No model for this vehicle yet'; return; }
  let gl; try { gl = await loadModel(v); } catch (e) { if (tok === GV.token) $('gload').textContent = 'Model could not load'; return; }
  if (tok !== GV.token) return;
  $('gload').classList.add('hide');
  GV.holder.clear(); GV.paints = []; GV.neons = [];
  const root = gl.scene.clone(true);
  root.traverse((o) => {
    if (!o.isMesh) return;
    const n = o.material && o.material.name;
    if (n === 'M_Paint') { o.material = o.material.clone(); GV.paints.push(o.material); }
    else if (n === 'M_Neon') { softNeon(o); GV.neons.push(o.material); }
    else if (n === 'M_Lights') { o.material = o.material.clone(); o.material.emissiveIntensity = (o.material.emissiveIntensity || 1) * 2; }
  });
  GV.holder.add(root); viewerColours();
  // frame the vehicle: a three-quarter front view, distance set by its size
  const L = v.L, H = v.H || 1.4, d = Math.max(L, H * 2.2, 3) * 1.45 + 1.5;
  GV.ctl.target.set(0, H * 0.42, 0);
  GV.cam.position.set(d * 0.62, H * 0.42 + d * 0.32, d * 0.72);
  GV.ctl.minDistance = Math.max(2.2, L * 0.6); GV.ctl.maxDistance = d * 2.2; GV.ctl.autoRotate = true;
  GV.glow.distance = Math.max(4, L * 0.9);
}
function viewerLoop() {
  if (!garageOpen() || !GV.r) { GV.running = false; return; }
  const cv = $('gcanvas'), w = cv.clientWidth, h = cv.clientHeight;
  if (w && h && (w !== GV.w || h !== GV.h)) { GV.r.setSize(w, h, false); GV.cam.aspect = w / h; GV.cam.updateProjectionMatrix(); GV.w = w; GV.h = h; }
  GV.ctl.update(); GV.sk.update(GV.cam, (performance.now() - GV.t0) / 1000);
  GV.r.render(GV.sc, GV.cam);
  requestAnimationFrame(viewerLoop);
}
function openGarage() {
  for (const k in keys) keys[k] = false;
  $('gname').value = PLAYER.name;
  renderTicks(); renderList(); renderColours(); renderInfo(); renderLobby(); lobbySig = ''; ticksSig = '';
  $('garage').classList.remove('hide');
  initViewer(); showInViewer(vehicleById(PLAYER.vehicle));
  if (!GV.running) { GV.running = true; requestAnimationFrame(viewerLoop); }
  const sel = $('glist').querySelector('.gcard.sel'); if (sel) sel.scrollIntoView({ block: 'center' });
}
function closeGarageView() { $('garage').classList.add('hide'); audioStart(); }
// RACE: practice alone at once; in a race room it is your ready toggle and the host starts when everyone is ready
function closeGarage() {
  audioStart();
  if (MP && MP.inRoom()) { if (!MP.active()) { MP.setReady(!MP.ready()); lobbySig = ''; lobbyChanged(); } return; }
  $('garage').classList.add('hide'); resetRace('countdown', 0);
}
$('grace').addEventListener('click', closeGarage);

// ---------------------------------------------------------------- lobby (25 Dec): race with friends through a link
// redrawn only when something shown changes (presence updates arrive ~30 times a second)
let lobbyT = 0, lobbySig = '', ticksSig = '';
function lobbyChanged() {
  if (lobbyT) return;
  lobbyT = setTimeout(() => {
    lobbyT = 0; if (!garageOpen()) return;
    const L = MP.lobbyView();
    const sig = JSON.stringify([L.inRoom, L.joining, L.code, L.isHost, L.phase, MP.ready(), (L.players || []).map((p) => [p.peer, p.n, p.c, p.v, p.rd, p.host, Math.round(p.pg / 20)])]);
    if (sig !== lobbySig) { lobbySig = sig; renderLobby(); }
    const ts = JSON.stringify([effTicks(), MP.inRoom() && !MP.isHost()]);
    if (ts !== ticksSig) { ticksSig = ts; renderTicks(); renderList(); checkAllowed(); }
  }, 120);
}
function renderLobby() {
  const L = MP ? MP.lobbyView() : { inRoom: false };
  const el = $('gplayers');
  if (!L.inRoom) {
    el.innerHTML = `<h4>Race with friends</h4>
      <div class="lrow"><button id="lcreate" type="button" ${L.joining ? 'disabled' : ''}>Create race</button>
      <input id="lcode" placeholder="race-xxxxx" maxlength="12" aria-label="Race code" autocomplete="off"><button id="ljoin" type="button" ${L.joining ? 'disabled' : ''}>Join</button></div>
      <p class="lnote">${L.joining ? 'Connecting…' : 'Up to 8 players. ' + (MP.mode() === 'claude' ? 'Friends need a Claude account and access to this game as Contributor or higher. ' : 'Anyone with the link can join. ') + 'RACE below practises alone.'}</p>`;
    $('grace').textContent = 'RACE';
    $('lcreate').addEventListener('click', () => MP.join(MP.newRoomCode()));
    const go = () => { const c = $('lcode').value.trim().toLowerCase().replace(/^.*#/, ''); MP.join(c); };
    $('ljoin').addEventListener('click', go); $('lcode').addEventListener('keydown', (e) => { if (e.code === 'Enter') { e.stopPropagation(); go(); } });
    return;
  }
  const all = L.players, ready = all.filter((p) => p.rd).length;
  el.innerHTML = `<h4>Race ${esc(L.code)} ${L.isHost ? '<span class="lbadge">you host</span>' : ''}</h4>
    <div class="lrow"><button id="lcopy" type="button">Copy link</button><button id="lleave" type="button">Leave</button></div>
    <ul class="lplayers">${all.map((p) => `<li><span class="ldot" style="background:${p.c}"></span><b>${esc(p.n)}${p.me ? ' (you)' : ''}${p.host ? ' <span class="lbadge">host</span>' : ''}</b>
      <em>${esc(p.v)}</em><span class="lready ${p.rd ? 'on' : ''}">${p.rd ? 'Ready' : 'Not ready'}</span><span class="lping">${p.me ? '' : p.pg + ' ms'}</span>
      ${L.isHost && !p.me ? `<button type="button" class="lkick" data-peer="${esc(p.peer)}" aria-label="Remove ${esc(p.n)}">×</button>` : ''}</li>`).join('')}</ul>
    <p class="lnote">${L.phase !== 'lobby' ? 'A race is running: you join the next one.' : ready === all.length ? 'Everyone is ready: starting…' : `${ready} of ${all.length} ready. The race starts when everyone is ready.`}${L.isHost ? ' You choose the vehicle types and classes.' : ''}</p>
    <p id="llink" class="lnote hide"></p>`;
  $('grace').textContent = MP.ready() ? 'READY ✓' : 'READY';
  $('grace').classList.toggle('on', MP.ready());
  $('lcopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(L.link); flash('Link copied: send it to your friends'); } catch (e) { $('llink').textContent = L.link; $('llink').classList.remove('hide'); } });
  $('lleave').addEventListener('click', () => MP.leave());
  el.querySelectorAll('.lkick').forEach((b) => b.addEventListener('click', () => MP.kick(b.dataset.peer)));
}
addEventListener('keydown', (e) => {
  if (!garageOpen() || e.target.id === 'gname' || e.target.type === 'color') return;
  if (e.target.id === 'lcode') return;
  if (e.code === 'Enter' && !(e.target.classList && e.target.classList.contains('sw'))) { e.preventDefault(); closeGarage(); }
  else if (e.code === 'Escape' && !(MP && MP.inRoom())) closeGarage();
  else if (e.code === 'ArrowDown' || e.code === 'ArrowUp') {     // browse the allowed vehicles
    e.preventDefault();
    const ok = VEHICLES.filter((v) => allowed(v, effTicks())); const i = ok.findIndex((v) => v.id === PLAYER.vehicle);
    const n = ok[(i + (e.code === 'ArrowDown' ? 1 : -1) + ok.length) % ok.length]; if (n) pickVehicle(n.id);
  }
});

// ------------------------------------------------------------ handling tuning panel (F10, 25 Dec)
// Every slider changes the driving live. Values are saved in this browser; "Copy values" puts them on the clipboard so
// they can be sent to Claude and become the new defaults.
const TUNE_FIELDS = [
  ['Drift', [['holdDeg', 'Angle, neutral steering', 15, 50, 1, '°'], ['intoDeg', 'Angle, steering into it', 15, 60, 1, '°'],
    ['blendIn', 'Build-up time', 0.1, 1.5, 0.05, 's'], ['yawAccel', 'Rotation limit', 2, 20, 0.5, 'rad/s²'],
    ['minSpeed', 'Lowest drift speed', 4, 20, 0.5, 'm/s'], ['lossOn', 'Speed loss on throttle', 0, 0.2, 0.005, '/s'],
    ['lossOff', 'Speed loss off throttle', 0, 0.3, 0.005, '/s'], ['exitDeg', 'Ends below', 2, 20, 1, '°'],
    ['releaseTime', 'Straighten when you let go', 0.2, 2, 0.05, 's']]],
  ['Throttle in a drift', [['throttleDeg', 'Throttle widens by', 0, 15, 0.5, '°'], ['liftTighten', 'Lift-off tightens', 0, 1.5, 0.05, '×'],
    ['brakeTighten', 'Brake tightens', 0, 2, 0.05, '×']]],
  ['Drift linking', [['linkSteer', 'Counter-steer needed', 0.2, 1, 0.05, ''], ['linkYawAccel', 'Flip rotation limit', 2, 25, 0.5, 'rad/s²']]],
  ['Donut', [['donutYaw', 'Spin speed', 1, 8, 0.1, 'rad/s'], ['donutIn', 'Spin build-up', 0, 1.5, 0.05, 's']]],
  ['Steering', [['steerInSlow', 'Turn-in, slow', 1, 15, 0.1, '/s'], ['steerInFast', 'Turn-in, fast', 0.3, 10, 0.1, '/s'],
    ['steerBackSlow', 'Return, slow', 1, 15, 0.1, '/s'], ['steerBackFast', 'Return, fast', 0.3, 10, 0.1, '/s'],
    ['steerFalloff', 'Lock fall-off with speed', 4, 30, 0.5, 'm/s']]],
  ['Stability', [['settle', 'Hands-off straightening', 0, 10, 0.1, '/s'], ['catchDeg', 'Catch slides past', 3, 30, 1, '°'],
    ['lowGrip', 'Extra grip when slow', 0, 0.5, 0.01, '']]],
  ['Camera', [['camSwing', 'Drift camera swing', 0, 1, 0.05, '']]],
];
try { const t = JSON.parse(localStorage.getItem('ons_tune') || '{}'); for (const k in t) if (k in DRIFT_DEFAULTS && typeof t[k] === 'number') DRIFT[k] = t[k]; } catch (e) { /* defaults */ }
const saveTune = () => { const out = {}; for (const k in DRIFT_DEFAULTS) if (DRIFT[k] !== DRIFT_DEFAULTS[k]) out[k] = DRIFT[k]; try { localStorage.setItem('ons_tune', JSON.stringify(out)); } catch (e) { /* not saved */ } };
const fmtT = (v, st) => (st < 0.01 ? v.toFixed(3) : st < 0.1 ? v.toFixed(2) : st < 1 ? v.toFixed(1) : v.toFixed(0));
function renderTune() {
  $('tunebody').innerHTML = TUNE_FIELDS.map(([g, list]) => `<h4>${g}</h4>` + list.map(([k, label, mn, mx, st, u]) =>
    `<label class="trow${DRIFT[k] !== DRIFT_DEFAULTS[k] ? ' changed' : ''}"><span>${label}</span><input type="range" min="${mn}" max="${mx}" step="${st}" value="${DRIFT[k]}" data-k="${k}" data-st="${st}"><b>${fmtT(DRIFT[k], st)}${u ? ' ' + u : ''}</b></label>`).join('')).join('');
  $('tunebody').querySelectorAll('input').forEach((el) => {
    el.addEventListener('input', () => { const k = el.dataset.k; DRIFT[k] = parseFloat(el.value); const u = el.parentElement.querySelector('b'); const f = TUNE_FIELDS.flatMap((x) => x[1]).find((x) => x[0] === k); u.textContent = fmtT(DRIFT[k], f[4]) + (f[5] ? ' ' + f[5] : ''); el.parentElement.classList.toggle('changed', DRIFT[k] !== DRIFT_DEFAULTS[k]); saveTune(); });
    el.addEventListener('pointerup', () => el.blur());   // keys go back to driving
  });
}
function toggleTune() { const t = $('tune'); if (t.classList.contains('hide')) { renderTune(); t.classList.remove('hide'); } else t.classList.add('hide'); }
$('tuneclose').addEventListener('click', () => $('tune').classList.add('hide'));
$('tunereset').addEventListener('click', () => { Object.assign(DRIFT, DRIFT_DEFAULTS); saveTune(); renderTune(); flash('Handling back to defaults'); });
$('tunecopy').addEventListener('click', async () => {
  const out = {}; for (const k in DRIFT_DEFAULTS) if (DRIFT[k] !== DRIFT_DEFAULTS[k]) out[k] = DRIFT[k];
  const txt = 'OMA NIGHT SHIFT handling: ' + JSON.stringify(out);
  try { await navigator.clipboard.writeText(txt); flash('Values copied'); } catch (e) { $('tunetext').value = txt; $('tunetext').classList.remove('hide'); $('tunetext').select(); }
  $('tunecopy').blur();
});
const PERF = { fps: 60, calls: 0, tris: 0 }; renderer.info.autoReset = false;   // shown in the F10 panel
function tuneLive() {
  if ($('tune').classList.contains('hide')) return;
  $('tunelive').textContent = `${(Math.abs(car.speed) * 3.6).toFixed(0)} km/h · angle ${(car.beta * 57.3).toFixed(0)}° · ${car.drifting ? 'drifting' + (car.drift.flip > 0 ? ' (linked)' : '') : car.donut.on ? 'donut' : 'grip'}`
    + `\n${PERF.fps.toFixed(0)} fps · ${PERF.calls} draws · ${(PERF.tris / 1e6).toFixed(2)} M triangles · ${quality} · ${POOL.length}+${FPOOL.length} lights · ${TILES.length} tiles`;
}

// ------------------------------------------------------------ multiplayer and cinematics
const CINE = createCine({ THREE, scene, META, ground, radialTex });
function fireworks(big) { CINE.fireworks(big); }
const MP = createMP({ THREE, scene, camera, car, RACE, PLAYER, $, esc, T, PUPS, BRK, burstDoor, PU_RESPAWN, CAM, cine: CINE, CA, NFX,
  vehicleById, buildSpec, loadModel, makeModelInstance, placeGlow, resetRace, respawn, flash, fmt, fireworks, crowd,
  openGarage, closeGarageView, garageOpen, lobbyChanged });
HOOKS.mp = () => MP.active();
HOOKS.now = () => MP.now();
HOOKS.onPickup = (id) => { if (MP.inRoom()) MP.pickup(id); };
HOOKS.onDoor = (i) => { if (MP.inRoom()) MP.door(i); };
HOOKS.onFinish = (t) => { if (MP.active()) MP.onFinish(t); else { fireworks(true); crowd(); } };

// wrong way: driving against the race line for more than 1.5 s
let wrongT = 0, wwIdx = 0;
function wrongWay(dt) {
  if (RACE.state !== 'race' || Math.abs(car.speed) < 5) { wrongT = 0; $('wrongway').classList.add('hide'); return; }
  const pr = MP.progress(car.pos[0], -car.pos[2], wwIdx); wwIdx = pr.i;
  const f = car.forward, dl = Math.hypot(pr.dir[0], pr.dir[1]) || 1;
  const dot = (f[0] * pr.dir[0] - f[2] * pr.dir[1]) / dl * Math.sign(car.speed);
  wrongT = dot < -0.4 && pr.off < 40 ? wrongT + dt : 0;
  $('wrongway').classList.toggle('hide', wrongT < 1.5);
}
// quality preset, chosen in the help panel and kept in this browser; never changes during a race
const QUALITY = { low: { pr: 1, bloom: false }, medium: { pr: 1.25, bloom: true }, high: { pr: 1.5, bloom: true } };
let quality = 'medium'; try { quality = localStorage.getItem('ons_quality') || 'medium'; } catch (e) { /* default */ }
function applyQuality(q) {
  quality = QUALITY[q] ? q : 'medium'; const Q = QUALITY[quality];
  renderer.setPixelRatio(Math.min(devicePixelRatio, Q.pr)); bloomOn = Q.bloom; resize();
  setLightBudget(quality); applyRefl();
  bloom.resolution.set(innerWidth / (quality === 'high' ? 1 : 2), innerHeight / (quality === 'high' ? 1 : 2));
  try { localStorage.setItem('ons_quality', quality); } catch (e) { /* not kept */ }
  if ($('quality')) $('quality').value = quality;
}
applyQuality(quality);
$('quality').addEventListener('change', (e) => { if (MP.active() && RACE.state === 'race') { e.target.value = quality; flash('Change quality between races'); return; } applyQuality(e.target.value); flash('Quality: ' + quality); });

// ------------------------------------------------------------ main loop
$('loading').classList.add('hide'); $('hudwrap').classList.remove('hide'); READY = true; openGarage();
// a race link (#race-xxxxx) joins that race straight away
{ const h = location.hash.slice(1); if (ROOM_RE.test(h)) MP.join(h); }
status('');
const clock = new THREE.Clock(); let prevPos = null; let acc = 0; let upsideT = 0, voidT = 0; const DT = 1 / 240; let skidT = 0, lampT = 0, tAll = 0;
function frame() {
  const rawDt = clock.getDelta(), dt = Math.min(0.05, rawDt); tAll += dt;
  readInput(); raceUpdate(dt);
  acc += dt; let n = 0;
  const frozen = RACE.state === 'spectate' && HOOKS.mp();       // watching: your car stays where it is
  if (frozen) acc = 0;
  while (acc >= DT && n < 12) { applyNitro(DT); car.step(DT); acc -= DT; n++; }
  if (RACE.state === 'countdown') car.rpm = car.S.idle + RACE.rev * (car.S.redline * 0.78 - car.S.idle);
  if (car.drifting && RACE.state === 'race') NITRO.bar = Math.min(1, NITRO.bar + dt * NITRO.driftFill);
  if (!frozen) {
    if (car.onWater) { respawn(); flash('Splash! Back on the track'); }
    if (car.pos[1] < -60 || !isFinite(car.pos[0])) respawn();
    upsideT = car.up[1] < 0.25 ? upsideT + dt : 0;
    voidT = ground(car.pos[0], car.pos[2], car.pos[1] + 3) ? 0 : voidT + dt;
    if (upsideT > 2 || voidT > 1.2) { respawn(); upsideT = voidT = 0; flash('Back on the track'); }
  }
  carObj.position.set(...car.pos); carObj.quaternion.set(...car.q);
  placeGlow(playerGlow, carObj);
    updateVehicleVisual();
  skidT += dt; if (skidT > 0.03) { addSkids(); skidT = 0; }
  lampT -= dt; if (lampT <= 0) { updateLamps(car.pos); updateFloods(car.pos); lampT = 0.25; } fadeLamps(dt);
  updateBreakables(dt, car.pos, prevPos ? [(car.pos[0] - prevPos[0]) / dt, (car.pos[1] - prevPos[1]) / dt, (car.pos[2] - prevPos[2]) / dt] : [0, 0, 0]); prevPos = car.pos.slice();
  animateChevrons(tAll); updatePowerups(dt, tAll);
  MP.update(dt); CINE.update(dt); wrongWay(dt); nitroFx(dt);
  updateCamera(dt); hud(); drawMap(); audioUpdate(dt); tuneLive();
  if (car.impact > 6) flash('Crash!'); if (car.impact > 2) shake = Math.min(0.4, shake + car.impact * 0.02); car.impact = 0;
  updateParticles(dt);
  sky.update(camera, tAll);
  if (!garageOpen()) {
    renderer.info.reset();
    if (bloomOn) composer.render(); else renderer.render(scene, camera);
    PERF.fps += ((1 / Math.max(rawDt, 1e-3)) - PERF.fps) * 0.05; PERF.calls = renderer.info.render.calls; PERF.tris = renderer.info.render.triangles;
  }
  requestAnimationFrame(frame);
}
window.__ons = { car, RACE, NITRO, PLAYER, CA, MP, get voice() { return voice; } };   // for testing in the console
requestAnimationFrame(frame);
