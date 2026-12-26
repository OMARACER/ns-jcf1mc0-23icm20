// ROFFA FX for three.js (r160+): dusk sky with stars, a matching night environment map,
// smooth neon underglow and a light bloom pass. Drop this folder next to your game and import:
//
//   import { createDuskSky, createNightEnvironment, upgradeUnderglow, createPost } from './fx/roffa_fx.js';
//
// Needs an import map (or bundler) that resolves 'three' and 'three/addons/'.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SKY_GLSL, GLOW_GLSL, SKY_DEFAULTS } from './roffa_fx_glsl.js';

export { SKY_DEFAULTS };

const srgbVec = hex => { const c = new THREE.Color(hex); return new THREE.Vector3(...c.clone().convertLinearToSRGB().toArray()); };

/* ------------------------------------------------------------------ sky */

/**
 * Full-screen dusk sky: pink at the horizon to dark blue/purple overhead, twinkling stars.
 * Add it to the scene and call sky.update(camera, seconds) every frame.
 * Drawn first and never writes depth, so it costs one full-screen pass and nothing else.
 */
export function createDuskSky(opts = {}) {
  const o = { ...SKY_DEFAULTS, sunsetDir: [-0.6, -0.8], sunsetAmount: 0.35, stars: 1, gain: 1, ...opts };
  const d = new THREE.Vector2(...o.sunsetDir).normalize();
  const uniforms = {
    uZenith: { value: srgbVec(o.zenith) }, uHigh: { value: srgbVec(o.high) }, uMid: { value: srgbVec(o.mid) },
    uLow: { value: srgbVec(o.low) }, uHorizon: { value: srgbVec(o.horizon) }, uGround: { value: srgbVec(o.ground) },
    uSunset: { value: srgbVec(o.sunset) }, uSunsetDir: { value: d }, uSunsetAmount: { value: o.sunsetAmount },
    uStarAmount: { value: o.stars }, uSkyGain: { value: o.gain }, uTime: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    name: 'FX_DuskSky', uniforms, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = (modelMatrix * vec4(position, 0.0)).xyz;
        vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position = vec4(p.xy, p.w * 0.99999, p.w);   // pinned to the far plane
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vDir;
      ${SKY_GLSL}
      void main() {
        gl_FragColor = vec4(duskSkyLinear(vDir), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(10, 48, 24), material);
  mesh.name = 'DuskSky'; mesh.frustumCulled = false; mesh.renderOrder = -1000;
  mesh.update = (camera, t) => { if (camera) mesh.position.copy(camera.position); uniforms.uTime.value = t || 0; };
  /** Colour to use for scene fog so far geometry melts into the horizon (linear THREE.Color). */
  mesh.horizonColor = (lift = 0.55) => new THREE.Color().setRGB(...uniforms.uLow.value.clone().lerp(uniforms.uHorizon.value, lift).toArray(), THREE.SRGBColorSpace);
  return mesh;
}

/* ---------------------------------------------------------- environment */

/**
 * Pre-filtered environment for night reflections: the dusk sky plus a few soft "street light"
 * and neon panels, so car paint picks up warm and coloured highlights. Render once, reuse forever.
 */
export function createNightEnvironment(renderer, opts = {}) {
  const o = { warm: 3.2, pink: 4.0, cyan: 3.2, fill: 0.5, ...opts };
  const scene = new THREE.Scene();
  const sky = createDuskSky({ stars: 0.6 }); scene.add(sky);
  const panel = (w, h, rgb, k, pos, look) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(...rgb).multiplyScalar(k), side: THREE.DoubleSide, toneMapped: false }));
    m.position.set(...pos); m.lookAt(...look); scene.add(m);
  };
  panel(7, 1.6, [1.0, 0.82, 0.62], o.warm, [0, 7, 0], [0, 0, 0]);        // overhead street light
  panel(9, 0.35, [1.0, 0.22, 0.62], o.pink, [-6, 2.6, -7], [0, 1, 0]);   // pink neon strip
  panel(0.35, 9, [0.1, 0.78, 1.0], o.cyan, [8, 3, 2], [0, 1, 0]);        // cyan neon strip
  panel(14, 14, [0.35, 0.38, 0.7], o.fill, [0, 9, 0], [0, 0, 0]);        // soft sky fill
  const pm = new THREE.PMREMGenerator(renderer);
  const rt = pm.fromScene(scene, 0.035);
  pm.dispose();
  scene.traverse(x => { if (x.isMesh) { x.geometry.dispose(); x.material.dispose(); } });
  return rt.texture;
}

/* ------------------------------------------------------------ underglow */

/**
 * Replaces the GLB's M_Neon quad with a larger, shader-drawn glow: no texture, no banding,
 * a gaussian falloff hugging the car outline plus a long soft tail. Optionally adds one small
 * point light so the sills and tyres pick up the colour (use it on the player's car only).
 * Returns a controller: setColor, setIntensity, setVisible, update(seconds), dispose.
 */
export function upgradeUnderglow(vehicle, opts = {}) {
  const o = { color: '#00d9ff', intensity: 1.6, extend: 1.4, spread: 1.0, light: true, lightIntensity: 1.2, pulse: 0, ...opts };
  let quad = null, body = null;
  vehicle.traverse(x => {
    if (x.isMesh && !quad && [].concat(x.material).some(m => m && m.name === 'M_Neon')) quad = x;
    if (x.name === 'Body' && !body) body = x;
  });
  if (!quad) return null;
  vehicle.updateMatrixWorld(true);
  quad.geometry.computeBoundingBox();
  const qb = quad.geometry.boundingBox, c = qb.getCenter(new THREE.Vector3());
  let core = new THREE.Vector2((qb.max.x - qb.min.x) / 2 - 0.45, (qb.max.z - qb.min.z) / 2 - 0.45);
  if (body) {   // footprint of the body, in the quad's space
    const inv = quad.matrixWorld.clone().invert(), bb = new THREE.Box3().setFromObject(body).applyMatrix4(inv);
    core.set((bb.max.x - bb.min.x) / 2 * 0.86, (bb.max.z - bb.min.z) / 2 * 0.9);
    c.x = (bb.max.x + bb.min.x) / 2; c.z = (bb.max.z + bb.min.z) / 2;
  }
  core.x = Math.max(core.x, 0.12); core.y = Math.max(core.y, 0.3);
  const half = core.clone().addScalar(o.extend);
  const geo = new THREE.PlaneGeometry(half.x * 2, half.y * 2).rotateX(-Math.PI / 2).translate(c.x, qb.min.y, c.z);
  const uniforms = {
    uColor: { value: new THREE.Color(o.color) }, uIntensity: { value: o.intensity }, uCore: { value: core },
    uHalf: { value: half }, uSpread: { value: o.spread }, uPulse: { value: o.pulse }, uTime: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    name: 'M_Neon', uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide, fog: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor; uniform float uIntensity, uSpread, uPulse, uTime; uniform vec2 uCore, uHalf;
      varying vec2 vUv;
      ${GLOW_GLSL}
      float gHash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
      void main() {
        vec2 p = (vUv * 2.0 - 1.0) * uHalf;
        float a = underglowAlpha(p, uCore, uHalf, uSpread);
        a *= 1.0 + uPulse * 0.12 * sin(uTime * 2.2);
        a += (gHash(gl_FragCoord.xy) - 0.5) / 255.0 * step(0.002, a);   // dither, kills banding
        gl_FragColor = vec4(uColor * uIntensity, clamp(a, 0.0, 1.0));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const old = quad.material; quad.geometry.dispose(); [].concat(old).forEach(m => { m.map?.dispose(); m.dispose(); });
  quad.geometry = geo; quad.material = material;
  quad.castShadow = false; quad.receiveShadow = false; quad.renderOrder = 2; quad.frustumCulled = true;
  let light = null;
  const lightK = () => o.lightIntensity * Math.min(1.5, core.x * core.y * 1.2 + 0.3);
  if (o.light) {
    light = new THREE.PointLight(uniforms.uColor.value.clone(), 0, Math.max(half.x, half.y) * 1.6, 2);
    light.position.set(c.x, qb.min.y + 0.16, c.z); light.castShadow = false; light.name = 'UnderglowLight';
    quad.parent.add(light);
  }
  let visible = true;
  const syncLight = () => { if (light) light.intensity = visible ? lightK() * uniforms.uIntensity.value / 1.6 : 0; };
  syncLight();
  return {
    mesh: quad, material, light,
    setColor(col) { uniforms.uColor.value.set(col); light?.color.set(col); },
    setIntensity(v) { uniforms.uIntensity.value = v; syncLight(); },
    // light stays in the scene at intensity 0 so toggling never forces a shader recompile
    setVisible(v) { visible = v; quad.visible = v; syncLight(); },
    update(t) { uniforms.uTime.value = t; },
    dispose() { geo.dispose(); material.dispose(); light?.removeFromParent(); },
  };
}

/* ---------------------------------------------------------------- bloom */

/**
 * Render path with a soft bloom: RenderPass -> UnrealBloomPass (half resolution) -> OutputPass
 * (tone mapping + sRGB). Keeps 4x MSAA on the scene target so edges stay smooth.
 */
export function createPost(renderer, scene, camera, opts = {}) {
  const o = { strength: 0.55, radius: 0.6, threshold: 0.82, samples: 4, ...opts };
  const rt = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: o.samples });
  const composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), o.strength, o.radius, o.threshold);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  const s = renderer.getSize(new THREE.Vector2());
  composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(s.x, s.y);
  return {
    composer, bloom,
    setSize(w, h) { composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); },
    setBloom(on) { bloom.enabled = on; },
    render(dt) { composer.render(dt); },
  };
}
