// OMA NIGHT SHIFT nitro effects (25 Dec): blue exhaust flames, tail-light trails that hang in the air for half a
// second, and the edge motion blur used while nitro burns. Used for your own vehicle and for other players' vehicles.

export function createNitroFX(THREE, scene) {
  // soft flame texture: white core into blue, fading along the length
  const cv = document.createElement('canvas'); cv.width = 32; cv.height = 128;
  const g = cv.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 128);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.18, 'rgba(170,215,255,0.95)'); gr.addColorStop(0.55, 'rgba(60,120,255,0.55)'); gr.addColorStop(1, 'rgba(40,60,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 32, 128);
  const side = g.createLinearGradient(0, 0, 32, 0); side.addColorStop(0, 'rgba(0,0,0,1)'); side.addColorStop(0.5, 'rgba(0,0,0,0)'); side.addColorStop(1, 'rgba(0,0,0,1)');
  g.globalCompositeOperation = 'destination-out'; g.fillStyle = side; g.fillRect(0, 0, 32, 128);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const flameMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
  // a flame = two crossed planes pointing backwards (looks round from every side, two draw-free quads)
  const flameGeo = (() => {
    const a = new THREE.PlaneGeometry(0.26, 1, 1, 1); a.translate(0, -0.5, 0); a.rotateX(Math.PI / 2);   // length along -z
    const b = a.clone(); b.rotateZ(Math.PI / 2);
    const out = new THREE.BufferGeometry();
    const pa = a.attributes.position.array, pb = b.attributes.position.array, ua = a.attributes.uv.array;
    const pos = new Float32Array(pa.length * 2); pos.set(pa); pos.set(pb, pa.length);
    const uv = new Float32Array(ua.length * 2); uv.set(ua); uv.set(ua, ua.length);
    const ia = a.index.array, idx = new Uint16Array(ia.length * 2); idx.set(ia); for (let i = 0; i < ia.length; i++) idx[ia.length + i] = ia[i] + pa.length / 3;
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); out.setIndex(new THREE.BufferAttribute(idx, 1));
    return out;
  })();

  // where the exhausts and tail lights sit, relative to the vehicle's centre of mass (body frame: x left, z forward)
  function points(S) {
    const rear = -S.halfL + (S.boxZ || 0) + 0.04, yc = S.yCg ?? 0.5, big = S.height > 1.7;
    const ex = S.bike ? [[0.12, 0.42 - yc]] : [[0.36, (big ? 0.42 : 0.3) - yc], [-0.36, (big ? 0.42 : 0.3) - yc]];
    const tw = Math.max(0.2, S.halfW - 0.18), ty = (S.bike ? 0.75 : big ? 1.0 : 0.72) - yc;
    const tails = S.bike ? [[0, ty]] : [[tw, ty], [-tw, ty]];
    return { rear, ex, tails };
  }

  /** Flames to add to a vehicle's group; set(k, dt) with k 0..1 (how much nitro is burning). */
  function makeFlames(S) {
    const grp = new THREE.Group(), P = points(S), list = [];
    for (const [x, y] of P.ex) {
      const outer = new THREE.Mesh(flameGeo, flameMat), inner = new THREE.Mesh(flameGeo, flameMat);
      outer.position.set(x, y, P.rear); inner.position.set(x, y, P.rear);
      grp.add(outer, inner); list.push([outer, inner]);
    }
    grp.visible = false;
    let t = 0;
    return {
      obj: grp,
      set(k, dt) {
        t += dt; grp.visible = k > 0.02;
        if (!grp.visible) return;
        for (const [o, i] of list) {
          const f = 0.85 + Math.random() * 0.3, len = (0.9 + 0.5 * Math.sin(t * 37) * 0.3) * k * f;
          o.scale.set(1.1 * k, 1.1 * k, len * 1.25); i.scale.set(0.55 * k, 0.55 * k, len * 0.7);
        }
      },
    };
  }

  /** Tail-light trails in the world; update(object3d, on, dt) each frame with the vehicle's group. */
  function makeTrails(S) {
    const P = points(S), N = 36, LIFE = 0.5;
    const trails = P.tails.map(() => ({ pts: [] }));
    const geo = new THREE.BufferGeometry(), nT = trails.length;
    const pos = new Float32Array(nT * N * 2 * 3), col = new Float32Array(nT * N * 2 * 3);
    const idx = []; for (let t = 0; t < nT; t++) for (let i = 0; i < N - 1; i++) { const a = (t * N + i) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    mesh.frustumCulled = false; scene.add(mesh);
    const v = new THREE.Vector3(), up = new THREE.Vector3();
    let clock = 0;
    return {
      update(obj, on, dt) {
        clock += dt;
        obj.updateMatrixWorld();
        up.set(0, 1, 0).applyQuaternion(obj.quaternion).multiplyScalar(0.045);
        trails.forEach((tr, ti) => {
          if (on) { v.set(P.tails[ti][0], P.tails[ti][1], P.rear).applyMatrix4(obj.matrixWorld); tr.pts.push({ x: v.x, y: v.y, z: v.z, t: clock }); }
          while (tr.pts.length && (clock - tr.pts[0].t > LIFE || tr.pts.length > N)) tr.pts.shift();
          for (let i = 0; i < N; i++) {
            const p = tr.pts[Math.min(i, tr.pts.length - 1)], o = ((ti * N + i) * 2) * 3;
            if (!p) { for (let k = 0; k < 6; k++) { pos[o + k] = 0; col[o + k] = 0; } continue; }
            const a = Math.max(0, 1 - (clock - p.t) / LIFE) * (i < tr.pts.length ? 1 : 0);
            pos[o] = p.x - up.x; pos[o + 1] = p.y - up.y; pos[o + 2] = p.z - up.z;
            pos[o + 3] = p.x + up.x; pos[o + 4] = p.y + up.y; pos[o + 5] = p.z + up.z;
            const r = 1.6 * a * a, gg = 0.12 * a * a, b = 0.1 * a * a;
            col[o] = r; col[o + 1] = gg; col[o + 2] = b; col[o + 3] = r; col[o + 4] = gg; col[o + 5] = b;
          }
        });
        geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true;
        mesh.visible = trails.some((tr) => tr.pts.length > 1);
      },
      dispose() { scene.remove(mesh); geo.dispose(); },
    };
  }

  /** Edge motion blur: sharp in the middle, smeared towards the screen edges by `strength` (0..1). */
  const EdgeBlurShader = {
    uniforms: { tDiffuse: { value: null }, strength: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec2 vUv; uniform sampler2D tDiffuse; uniform float strength;
      void main(){
        vec2 d = vUv - 0.5; float m = smoothstep(0.22, 0.72, length(d)) * strength;
        vec4 acc = texture2D(tDiffuse, vUv); float w = 1.0;
        for (int i = 1; i < 10; i++) { float k = float(i) * 0.011 * m; acc += texture2D(tDiffuse, vUv - d * k); w += 1.0; }
        gl_FragColor = acc / w;
      }`,
  };
  return { makeFlames, makeTrails, EdgeBlurShader };
}
