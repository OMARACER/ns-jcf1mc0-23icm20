// OMA NIGHT SHIFT cinematics (step 6, 25 Dec): the opening flyby past the three OMA buildings, the dolly from above the
// grid into the chase camera, fireworks over Rotterdam Centraal, and the orbit camera after you finish.
// Everything is driven by a time in seconds that the caller takes from the host's clock, so every screen shows the
// same frame.

const ease = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };

export function createCine(G) {
  const { THREE, scene, META, ground, radialTex } = G; G.ground = ground;
  const T = META.track;
  const three = (x, y, z) => new THREE.Vector3(x, z, -y);              // model (x east, y north, z up) -> three
  const gh = (x, z, top = 200) => { const g = ground(x, z, top); return g ? g.h : 0; };

  // landmark positions from the map data
  // the power-up down in the Kunsthal passage (-0.7 m NAP, on the Kunsthal stretch between x -600 and -150)
  const pk = (T.powerups || []).filter((p) => p.x > -600 && p.x < -150 && p.z < 1).sort((a, b) => Math.abs(a.z + 0.7) - Math.abs(b.z + 0.7))[0];
  const K = pk ? three(pk.x, pk.y, 0) : three(-360, -1300, 0); K.y = gh(K.x, K.z, 30);
  // De Rotterdam: the middle of its four corner floodlights (575..700, -322..-210), i.e. the middle of the building
  const D = three(637.5, -266.8, 0); D.y = gh(613.6, 309.2, 30);
  const br = (META.breakables || [])[0];
  const TM = br ? three(br.c[0], br.c[1], 0) : three(90, 560, 0); TM.y = gh(TM.x, TM.z, 30);          // Timmerhuis passage doors
  const g1 = T.grid[0], hd = g1.heading_deg * Math.PI / 180;
  const GP = three(g1.x, g1.y, 0); GP.y = gh(GP.x, GP.z, g1.z + 5);
  const gFwd = new THREE.Vector3(Math.cos(hd), 0, -Math.sin(hd));                                     // grid heading in three
  const around = (c, r, deg, h) => new THREE.Vector3(c.x + Math.cos(deg * Math.PI / 180) * r, c.y + h, c.z + Math.sin(deg * Math.PI / 180) * r);
  const angTo = (from, to) => Math.atan2(to.z - from.z, to.x - from.x) * 180 / Math.PI;
  const lerp = (a, b, u) => a + (b - a) * u;

  // De Rotterdam is seen from the water by the Erasmusbrug: look round it for river, preferring the north-west
  // (where the bridge and the Nieuwe Maas are), at 300-450 m
  const kindAt = (x, z) => { const g = G.ground(x, z, 60); return g && g.s ? g.s.kind : null; };
  let dWater = null;
  for (const r of [380, 320, 450]) {
    let best = null;
    for (let a = 0; a < 360; a += 6) {
      const x = D.x + Math.cos(a * Math.PI / 180) * r, z = D.z + Math.sin(a * Math.PI / 180) * r;
      if (kindAt(x, z) !== 'water') continue;
      const nw = Math.cos((a - 225) * Math.PI / 180);           // 225° in three = north-west on the map
      if (!best || nw > best.nw) best = { a, nw };
    }
    if (best) { dWater = best.a; break; }
  }
  if (dWater === null) dWater = 225;

  // three shots, cut straight after each other (25 Dec):
  //   Timmerhuis   an arc round the building
  //   De Rotterdam a zoom in from the water by the bridge
  //   Kunsthal     a pull-back and pan from the Kunsthal towards the city centre
  const SHOTS = [
    { t0: 0.0, t1: 3.4, title: ['Timmerhuis', 'OMA · 2015'], at: (u) => {
      const a = angTo(TM, D) + 200 + 110 * u;
      return { pos: around(TM, 115, a, 42 - 8 * u), look: TM.clone().setY(TM.y + 22), fov: 52 };
    } },
    { t0: 3.4, t1: 6.7, title: ['De Rotterdam', 'OMA · 2013'], at: (u) => {
      const e = u * u * (3 - 2 * u), r = lerp(400, 230, e);
      const p = around(D, r, dWater, 0); p.y = Math.max(gh(p.x, p.z, 40), 0) + lerp(16, 26, e);
      return { pos: p, look: D.clone().setY(D.y + lerp(55, 80, e)), fov: lerp(46, 34, e) };
    } },
    { t0: 6.7, t1: 10.0, title: ['Kunsthal', 'OMA · 1992'], at: (u) => {
      const e = u * u * (3 - 2 * u), toCity = angTo(K, TM);
      const back = toCity + 180;                                  // stand on the far side, so the Kunsthal is between you and the centre
      const p = around(K, lerp(55, 190, e), back + lerp(-20, 0, e), lerp(9, 85, e));
      const look = K.clone().setY(K.y + 8).lerp(TM.clone().setY(TM.y + 30), ease(u * 1.15));   // from the Kunsthal to the centre
      return { pos: p, look, fov: lerp(42, 64, e) };
    } },
  ];
  const titleEl = document.getElementById('cinetitle');
  let titleShown = '';
  function setTitle(shot) {
    const key = shot ? shot.title[0] : '';
    if (key === titleShown) return; titleShown = key;
    if (!titleEl) return;
    if (!shot) { titleEl.classList.add('hide'); return; }
    titleEl.querySelector('b').textContent = shot.title[0]; titleEl.querySelector('small').textContent = shot.title[1];
    titleEl.classList.remove('hide');
  }

  /** Flyby frame at t seconds (0..10): one shot per building, hard cuts between them. */
  function flyby(t) {
    t = Math.max(0, Math.min(9.999, t));
    const shot = SHOTS.find((s) => t >= s.t0 && t < s.t1) || SHOTS[SHOTS.length - 1];
    const u = (t - shot.t0) / (shot.t1 - shot.t0);
    setTitle(u > 0.06 && u < 0.92 ? shot : null);
    return shot.at(u);
  }
  function endFlyby() { setTitle(null); }
  /** Dolly: overhead above the grid at k = 0, the chase camera at k = 1. */
  function dolly(k, chasePos, chaseLook, carPos) {
    const top = new THREE.Vector3(carPos.x, carPos.y + 45, carPos.z).addScaledVector(gFwd, -40);
    const e = ease(k);
    return { pos: top.lerp(chasePos, e), look: new THREE.Vector3(carPos.x, carPos.y, carPos.z).lerp(chaseLook, e), fov: 55 + (62 - 55) * e };
  }

  // ---------------------------------------------------------------- fireworks over Rotterdam Centraal
  const fc = T.finish.line_center;
  const FIN = three(fc[0], fc[1], 0); FIN.y = gh(FIN.x, FIN.z, 40);
  const N = 2400, pos = new Float32Array(N * 3), col = new Float32Array(N * 3), vel = new Float32Array(N * 3), life = new Float32Array(N), base = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) pos[i * 3 + 1] = -1e4;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({ size: 2.2, map: radialTex(64), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
  pts.frustumCulled = false; scene.add(pts);
  let pi = 0; const rockets = [];
  const PAL = [[1, 0.2, 0.35], [0.15, 0.9, 1], [1, 0.82, 0.25], [0.7, 0.35, 1], [0.3, 1, 0.55], [1, 1, 1]];
  function spark(x, y, z, vx, vy, vz, c, l) {
    const j = pi; pi = (pi + 1) % N;
    pos[j * 3] = x; pos[j * 3 + 1] = y; pos[j * 3 + 2] = z; vel[j * 3] = vx; vel[j * 3 + 1] = vy; vel[j * 3 + 2] = vz;
    base[j * 3] = c[0] * 2.2; base[j * 3 + 1] = c[1] * 2.2; base[j * 3 + 2] = c[2] * 2.2; life[j] = l;
  }
  /** One big burst when the winner crosses, a smaller one for each later finisher. */
  function fireworks(big) {
    const n = big ? 7 : 2;
    for (let k = 0; k < n; k++) {
      rockets.push({ x: FIN.x + (Math.random() - 0.5) * 70, y: FIN.y + 2, z: FIN.z + (Math.random() - 0.5) * 70, vy: 42 + Math.random() * 14,
        t: 0, fuse: 1.0 + Math.random() * 0.5 + k * 0.25 * (big ? 1 : 0), c: PAL[(Math.random() * PAL.length) | 0], big });
    }
  }
  function update(dt) {
    for (let r = rockets.length - 1; r >= 0; r--) {
      const R = rockets[r]; R.t += dt;
      if (R.t < 0) continue;
      R.y += R.vy * dt; R.vy -= 9.8 * dt;
      spark(R.x, R.y, R.z, 0, -2, 0, [1, 0.7, 0.4], 0.3);
      if (R.t > R.fuse) {
        const n = R.big ? 260 : 140, s = R.big ? 26 : 19, c2 = PAL[(Math.random() * PAL.length) | 0];
        for (let i = 0; i < n; i++) {
          const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, rr = Math.sqrt(1 - u * u), sp = s * (0.75 + Math.random() * 0.25);
          spark(R.x, R.y, R.z, rr * Math.cos(a) * sp, u * sp, rr * Math.sin(a) * sp, i % 3 ? R.c : c2, 1.6 + Math.random() * 0.9);
        }
        rockets.splice(r, 1);
      }
    }
    let any = false;
    for (let j = 0; j < N; j++) {
      if (life[j] <= 0) continue; any = true;
      life[j] -= dt;
      if (life[j] <= 0) { pos[j * 3 + 1] = -1e4; continue; }
      const k = 1 - dt * 1.1; vel[j * 3] *= k; vel[j * 3 + 1] = vel[j * 3 + 1] * k - 6.5 * dt; vel[j * 3 + 2] *= k;
      pos[j * 3] += vel[j * 3] * dt; pos[j * 3 + 1] += vel[j * 3 + 1] * dt; pos[j * 3 + 2] += vel[j * 3 + 2] * dt;
      const f = Math.min(1, life[j] / 0.8); col[j * 3] = base[j * 3] * f; col[j * 3 + 1] = base[j * 3 + 1] * f; col[j * 3 + 2] = base[j * 3 + 2] * f;
    }
    if (any || rockets.length) { geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true; }
  }

  /** Orbit around a point (after you finish). */
  function orbit(t, center, dist, h) {
    const a = t * 0.45;
    return { pos: new THREE.Vector3(center.x + Math.cos(a) * dist, center.y + h, center.z + Math.sin(a) * dist), look: new THREE.Vector3(center.x, center.y + 0.6, center.z), fov: 58 };
  }
  return { flyby, endFlyby, dolly, fireworks, update, orbit, FLYBY_S: 10, finishPos: FIN };
}
