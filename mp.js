// OMA NIGHT SHIFT multiplayer (steps 2-5 and 7, 25 Dec): rooms and links, the host's race loop, other players' cars,
// soft push, nameplates, live positions, the 1-minute countdown, results and Rematch, pick-ups and doors through the
// host, kick, reconnect, and the host-left rule. All networking goes through net.js (send / onMessage / isHost).
//
// What travels:
//   every player's presence   j join time, n name, c paint, ne neon, v vehicle, rd ready, pg ping,
//                             s car state [x y z qx qy qz qw vx vz steer flags], st its host time, cp checkpoints,
//                             d metres along the race line, fin finish time (ms), ep race number, sk skip vote, rj rejoin
//   the host's presence, rc   ep race number, n races run, ph phase (lobby intro count race results), t phase start
//                             (host ms), grid {peer: slot}, ticks (allowed types and classes), pu {power-up: back at},
//                             dr broken doors (bits), end (race closes at), res (results rows)
//   events                    pickup, door, kick (and ping/pong inside net.js)

import { connect, newRoomCode, ROOM_RE, roomAvailable, netMode } from './net.js';

const PH_INTRO_MS = 10000, PH_COUNT_MS = 4000, RESULTS_MS = 12000, CLOSE_AFTER_FIRST_MS = 60000, GHOST_MS = 30000, MAX_RACERS = 8;
const INTERP_MS = 110;
const ARTIFACT_URL = 'https://claude.ai/artifact/MK1w8KG8ftq3ZsGJig8ZcP';

export function createMP(G) {
  const { THREE, scene, camera, car, RACE, PLAYER, $, esc } = G;
  const M = { net: null, code: null, rc: null, hostRc: null, lastEp: 0, lastPh: null, role: 'none', remote: new Map(),
    rematch: false, standings: [], firstFin: false, finSeen: new Set(), hostMem: new Map(), joining: false, available: null, kicked: false };

  // ---------------------------------------------------------------- route progress (metres along the race line)
  const LINE = [...G.T.race_loop, ...(G.T.finish_approach || []).slice(1)];
  const CUM = [0]; for (let i = 1; i < LINE.length; i++) CUM.push(CUM[i - 1] + Math.hypot(LINE[i][0] - LINE[i - 1][0], LINE[i][1] - LINE[i - 1][1]));
  let lineIdx = 0;
  function progress(x, y, hint = lineIdx) {    // model coords
    let best = Infinity, bi = 0, bt = 0; const lo = Math.max(0, hint - 60), hi = Math.min(LINE.length - 2, hint + 60);
    const scan = (a, b) => { for (let i = a; i <= b; i++) {
      const ax = LINE[i][0], ay = LINE[i][1], bx = LINE[i + 1][0], by = LINE[i + 1][1], vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / l2)), dx = ax + vx * t - x, dy = ay + vy * t - y, d2 = dx * dx + dy * dy;
      if (d2 < best) { best = d2; bi = i; bt = t; } } };
    scan(lo, hi); if (best > 60 * 60) scan(0, LINE.length - 2);
    return { d: CUM[bi] + (CUM[bi + 1] - CUM[bi]) * bt, i: bi, off: Math.sqrt(best), dir: [LINE[bi + 1][0] - LINE[bi][0], LINE[bi + 1][1] - LINE[bi][1]] };
  }

  // ---------------------------------------------------------------- joining and leaving
  async function available() { if (M.available === null) M.available = await roomAvailable(); return M.available; }
  async function join(code) {
    if (M.joining || M.net) return;
    if (!ROOM_RE.test(code)) { G.flash('That race code looks wrong'); return; }
    M.joining = true; G.lobbyChanged();
    try { M.net = await connect(code); } catch (e) {
      M.joining = false; G.lobbyChanged();
      G.flash(netMode() === 'claude' ? 'Could not reach the race room: open the game on claude.ai, signed in' : 'Could not reach the race room: check your connection'); console.warn(e); return;
    }
    M.code = code; M.joining = false; M.kicked = false;
    try { if (location.hash !== '#' + code) history.replaceState(null, '', '#' + code); } catch (e) { /* hash not writable here */ }
    let rj = null; try { const r = JSON.parse(localStorage.getItem('ons_rejoin') || 'null'); if (r && r.code === code && Date.now() - r.at < GHOST_MS) rj = r; } catch (e) { rj = null; }
    M.rejoin = rj;
    M.net.setState({ j: Date.now(), n: PLAYER.name, c: PLAYER.color, ne: PLAYER.neon, v: PLAYER.vehicle, rd: false, pg: 0, ep: 0, cp: 0, d: 0, fin: 0, rj: rj ? rj.peer : null });
    M.net.onMessage('kick', (m) => { if (m.data && m.data.peer === M.net.id && m.from === M.net.hostPeer() && !M.net.isHost()) { M.kicked = true; leave(); G.flash('The host removed you from the race'); } });
    M.net.onMessage('pickup', (m) => { if (M.net.isHost() && M.hostRc && m.data && Number.isFinite(m.data.id)) { const k = String(m.data.id); const now = M.net.now(); if (!(M.hostRc.pu[k] > now)) { M.hostRc.pu[k] = now + G.PU_RESPAWN * 1000; M.hostDirty = true; } } });
    M.net.onMessage('door', (m) => { if (M.net.isHost() && M.hostRc && m.data && Number.isInteger(m.data.i) && m.data.i >= 0 && m.data.i < 30) { M.hostRc.dr |= 1 << m.data.i; M.hostDirty = true; } });
    M.net.onPeers(() => G.lobbyChanged());
    M.lastEp = 0; M.lastPh = null; M.role = 'none';
    G.lobbyChanged(); G.flash('Joined race ' + code);
  }
  async function leave() {
    const n = M.net; M.net = null; M.code = null; M.rc = null; M.hostRc = null; M.role = 'none'; M.lastPh = null;
    for (const r of M.remote.values()) dropRemote(r); M.remote.clear();
    G.CAM.override = null; G.CAM.spectate = null; $('results').classList.add('hide'); $('mphud').classList.add('hide'); G.cine.endFlyby();
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ }
    if (n) await n.leave();
    G.resetRace('wait', 0); G.openGarage(); G.lobbyChanged();
  }
  function link() { return (netMode() === 'claude' ? ARTIFACT_URL : location.origin + location.pathname) + '#' + M.code; }

  // ---------------------------------------------------------------- the host's race loop
  function peersByJoin() { return M.net.peers().filter((p) => p.state && typeof p.state.j === 'number').sort((a, b) => a.state.j - b.state.j || (a.peer < b.peer ? -1 : 1)); }
  function hostTick() {
    const now = M.net.now();
    if (!M.hostRc) {   // a new host (first one, or taking over): start in the lobby
      const prev = M.rc && M.rc.ep ? M.rc.ep : 0;
      M.hostRc = { ep: prev + 1, n: M.rc ? M.rc.n || 0 : 0, ph: 'lobby', t: now, grid: {}, ticks: PLAYER.ticks, pu: {}, dr: 0, end: 0, res: null };
      M.hostDirty = true;
    }
    const R = M.hostRc, ps = peersByJoin(), here = new Set(ps.map((p) => p.peer));
    if (JSON.stringify(R.ticks) !== JSON.stringify(PLAYER.ticks)) { R.ticks = PLAYER.ticks; M.hostDirty = true; }
    // remember the last thing each racer told us (for a racer who drops out)
    for (const p of ps) if (R.grid[p.peer] != null && p.state.ep === R.ep) M.hostMem.set(p.peer, { n: p.state.n, v: p.state.v, cp: p.state.cp | 0, d: +p.state.d || 0, fin: p.state.fin | 0, seen: now });
    // a racer who reloaded comes back into their old grid slot
    for (const p of ps) { const rj = p.state.rj; if (rj && R.grid[rj] != null && R.grid[p.peer] == null && !here.has(rj)) { R.grid[p.peer] = R.grid[rj]; delete R.grid[rj]; M.hostDirty = true; } }
    const set = (ph, t) => { R.ph = ph; R.t = t; M.hostDirty = true; };
    if (R.ph === 'lobby') {
      const racers = ps.slice(0, 16);
      if (racers.length && racers.every((p) => p.state.rd === true)) {
        R.grid = {}; racers.slice(0, MAX_RACERS).forEach((p, i) => { R.grid[p.peer] = i; });
        R.ep += 1; R.n += 1; R.pu = {}; R.dr = 0; R.end = 0; R.res = null; M.hostMem.clear();
        set('intro', now + 400);
      }
    } else if (R.ph === 'intro') {
      const inGrid = ps.filter((p) => R.grid[p.peer] != null);
      const votes = inGrid.filter((p) => p.state.sk === R.ep).length;
      if (now > R.t + PH_INTRO_MS || (R.n > 1 && inGrid.length && votes * 2 > inGrid.length) || !inGrid.length) set('count', now);
    } else if (R.ph === 'count') {
      if (now >= R.t + PH_COUNT_MS) set('race', R.t + PH_COUNT_MS);
    } else if (R.ph === 'race') {
      const ids = Object.keys(R.grid);
      const fins = ids.map((id) => (M.hostMem.get(id) || {}).fin || 0);
      if (!R.end && fins.some((f) => f > 0)) { R.end = now + CLOSE_AFTER_FIRST_MS; M.hostDirty = true; }
      const live = ids.filter((id) => here.has(id) || now - ((M.hostMem.get(id) || {}).seen || 0) < GHOST_MS);
      const allDone = live.length > 0 && live.every((id) => ((M.hostMem.get(id) || {}).fin || 0) > 0);
      if (allDone || (R.end && now > R.end) || live.length === 0) { R.res = results(R); set('results', now); }
    } else if (R.ph === 'results') {
      if (now > R.t + RESULTS_MS) { R.grid = {}; R.pu = {}; R.dr = 0; R.end = 0; set('lobby', now); }
    }
    // power-ups that are back
    for (const k in R.pu) if (R.pu[k] < now) { delete R.pu[k]; M.hostDirty = true; }
    if (M.hostDirty) { M.hostDirty = false; M.net.setState({ rc: JSON.parse(JSON.stringify(R)) }); }
  }
  function results(R) {   // finishers by time, then DNF by checkpoints passed, then distance
    const rows = Object.keys(R.grid).map((id) => { const m = M.hostMem.get(id) || {}; return [id, String(m.n || 'Player').slice(0, 20), m.v || '', m.fin || 0, m.cp || 0, Math.round(m.d || 0)]; });
    rows.sort((a, b) => (a[3] && b[3] ? a[3] - b[3] : a[3] ? -1 : b[3] ? 1 : b[4] - a[4] || b[5] - a[5]));
    return rows;
  }

  // ---------------------------------------------------------------- following the host
  function currentRc() {
    if (!M.net) return null;
    if (M.net.isHost()) return M.hostRc;
    const h = M.net.peers().find((p) => p.peer === M.net.hostPeer());
    const rc = h && h.state && h.state.rc;
    return rc && typeof rc === 'object' && typeof rc.ph === 'string' ? rc : null;
  }
  function follow() {
    const rc = currentRc(); if (!rc) return;
    const prevHostRc = M.rc; M.rc = rc;
    // the host left (a new host is in the lobby with a new race number): the race is over
    if (prevHostRc && rc.ep !== prevHostRc.ep && prevHostRc.ph !== 'lobby' && rc.ph === 'lobby' && M.lastPh && M.lastPh !== 'results' && M.lastPh !== 'lobby') G.flash('The host left: back to the lobby');
    const changed = rc.ep !== M.lastEp || rc.ph !== M.lastPh;
    const now = M.net.now();
    const slot = rc.grid ? rc.grid[M.net.id] : undefined;
    if (changed) {
      const was = M.lastPh; M.lastEp = rc.ep; M.lastPh = rc.ph;
      if (rc.ph === 'lobby') {
        $('results').classList.add('hide'); G.cine.endFlyby(); G.CAM.override = null; G.CAM.spectate = null; M.role = 'none';
        M.net.setState({ rd: M.rematch, fin: 0, cp: 0, d: 0, sk: null }); M.rematch = false;
        G.resetRace('wait', 0);
        if (was !== null || !G.garageOpen()) G.openGarage();
      } else if (rc.ph === 'intro' || rc.ph === 'count' || (rc.ph === 'race' && M.role === 'none')) {
        if (slot != null) {
          if (M.role !== 'racer' || was === 'lobby' || was === null || was === 'results') {
            M.role = 'racer'; M.finSeen.clear(); M.firstFin = false;
            G.closeGarageView(); G.resetRace(rc.ph === 'intro' ? 'intro' : 'countdown', slot);
            M.net.setState({ ep: rc.ep, fin: 0, cp: 0, d: 0, rd: false });
            if (rc.ph === 'race' && M.rejoin) {   // came back after a reload: continue from the last checkpoint
              RACE.next = M.rejoin.next | 0; RACE.lastCP = RACE.next - 1; G.respawn(); RACE.state = 'race'; RACE.t0 = performance.now() - (now - (rc.t)); M.rejoin = null;
            }
          }
          if (rc.ph !== 'intro' && RACE.state === 'intro') RACE.state = 'countdown';
          RACE.goAt = rc.ph === 'race' ? rc.t : rc.t + (rc.ph === 'count' ? PH_COUNT_MS : PH_INTRO_MS + PH_COUNT_MS);
        } else if (M.role !== 'spectator') {
          M.role = 'spectator'; G.closeGarageView(); G.resetRace('spectate', 0); car.reset(0, -500, 0, 0);
          G.flash(Object.keys(rc.grid || {}).length >= MAX_RACERS ? 'The grid is full: watching this race' : 'Race in progress: you join the next one');
        }
      } else if (rc.ph === 'results') {
        showResults(rc);
        if (M.role === 'racer' && RACE.state !== 'done') { RACE.state = 'spectate'; G.flash('Time is up'); }
      }
    }
    // cameras for each phase
    if (rc.ph === 'intro') {
      const t = (now - rc.t) / 1000; const f = G.cine.flyby(Math.max(0, t));
      G.CAM.override = () => f;
      $('cinehint').classList.toggle('hide', !(rc.n > 1 && M.role === 'racer'));
    } else if (rc.ph === 'count') {
      G.cine.endFlyby(); $('cinehint').classList.add('hide');
      const k = (now - rc.t) / 1000;
      G.CAM.override = k < 1 ? (chase) => G.cine.dolly(k, chase.pos, chase.look, chase.car) : null;
    } else if (rc.ph === 'race') {
      $('cinehint').classList.add('hide');
      if (G.CAM.override && !G.CAM.orbit) G.CAM.override = null;
    }
    // pick-ups and doors as the host sees them
    if (rc.pu) for (const p of G.PUPS) { const until = rc.pu[String(p.id)]; if (until > now) { p.away = Math.max(p.away, (until - now) / 1000); p.grp.visible = false; } }
    if (rc.dr) G.BRK.forEach((b, i) => { if ((rc.dr >> i) & 1 && b.t < 0) G.burstDoor(i); });
  }

  // ---------------------------------------------------------------- my presence
  let lastPub = 0, lastRejoinSave = 0;
  function publish() {
    const now = M.net.now();
    if (now - lastPub < 30) return; lastPub = now;
    const r2 = (x) => Math.round(x * 100) / 100, r3 = (x) => Math.round(x * 1000) / 1000;
    const st = { pg: Math.round(M.net.ping || 0) };
    if (M.role === 'racer' && (RACE.state === 'race' || RACE.state === 'countdown' || RACE.state === 'intro' || RACE.state === 'done' || RACE.state === 'spectate')) {
      const flags = (car.nitroOn ? 1 : 0) | (car.drifting ? 2 : 0) | (car.input.brake > 0.5 ? 4 : 0) | (car.donut && car.donut.on ? 8 : 0);
      st.s = [r2(car.pos[0]), r2(car.pos[1]), r2(car.pos[2]), r3(car.q[0]), r3(car.q[1]), r3(car.q[2]), r3(car.q[3]), r2(car.vel[0]), r2(car.vel[2]), r3(car.smooth.steer || 0), flags];
      st.st = Math.round(now);
      const pr = progress(car.pos[0], -car.pos[2]); lineIdx = pr.i;
      st.cp = RACE.next; st.d = Math.round(pr.d);
      if (now - lastRejoinSave > 1000 && RACE.state === 'race') { lastRejoinSave = now; try { localStorage.setItem('ons_rejoin', JSON.stringify({ code: M.code, peer: M.net.id, next: RACE.next, at: Date.now() })); } catch (e) { /* ignore */ } }
    } else if (M.role !== 'racer') st.s = null;
    M.net.setState(st);
  }
  function onFinish(t) {
    if (!M.net || M.role !== 'racer') return;
    M.net.setState({ fin: Math.round(t * 1000), cp: RACE.next });
    G.crowd();
    // orbit your car for a few seconds, then watch whoever is still racing
    const t0 = performance.now(), c = new THREE.Vector3(...car.pos), L = car.S.halfL * 2;
    G.CAM.orbit = true;
    G.CAM.override = () => {
      const s = (performance.now() - t0) / 1000;
      if (s > 5) { G.CAM.override = null; G.CAM.orbit = false; return null; }
      return G.cine.orbit(s, c, 6 + L, 2.5);
    };
  }

  // ---------------------------------------------------------------- other players' cars
  function ensureRemote(p) {
    let r = M.remote.get(p.peer);
    const v = G.vehicleById(p.state.v);
    if (r && r.v !== v.id) { dropRemote(r); M.remote.delete(p.peer); r = null; }
    if (!r) {
      const S = G.buildSpec(v);
      r = { peer: p.peer, v: v.id, S, grp: new THREE.Group(), inst: null, buf: [], spin: 0, ghost: 0, plate: document.createElement('div'), voice: null, paint: '', neon: '' };
      const ph = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.6, v.W), Math.max(0.8, (v.H || 1.3) * 0.8), v.L), new THREE.MeshStandardMaterial({ color: p.state.c || '#888' }));
      ph.position.y = (v.H || 1.3) * 0.4 - S.yCg; r.grp.add(ph); r.ph = ph;
      r.flames = G.NFX.makeFlames(S); r.grp.add(r.flames.obj); r.trails = G.NFX.makeTrails(S); r.nk = 0;
      scene.add(r.grp);
      r.plate.className = 'plate'; $('plates').appendChild(r.plate);
      G.loadModel(v).then((gl) => {
        if (!M.remote.has(p.peer) || M.remote.get(p.peer) !== r) return;
        r.inst = G.makeModelInstance(gl, S, r.paint || '#888', r.neon || '#18d0ff');
        r.grp.remove(r.ph); r.grp.add(r.inst.lean); if (r.inst.glow) scene.add(r.inst.glow);
      }).catch(() => {});
      if (G.CA.ready && v.model) G.CA.addCar(v.model.file, { local: false }).then((vo) => { if (M.remote.get(p.peer) === r) r.voice = vo; else vo.dispose(); }).catch(() => {});
      M.remote.set(p.peer, r);
    }
    const name = String(p.state.n || 'Player').slice(0, 20);
    if (r.name !== name) { r.name = name; r.plate.textContent = name; }
    const c = /^#[0-9a-f]{6}$/i.test(p.state.c) ? p.state.c : '#888888', ne = /^#[0-9a-f]{6}$/i.test(p.state.ne) ? p.state.ne : '#18d0ff';
    if (c !== r.paint) { r.paint = c; r.plate.style.borderColor = c; if (r.inst) r.inst.paints.forEach((m) => m.color.set(c)); else r.ph.material.color.set(c); }
    if (ne !== r.neon) { r.neon = ne; if (r.inst) r.inst.neons.forEach((m) => m.color.set(ne)); }
    return r;
  }
  function dropRemote(r) {
    scene.remove(r.grp); if (r.inst && r.inst.glow) scene.remove(r.inst.glow); r.plate.remove(); if (r.trails) r.trails.dispose();
    if (r.voice) { try { r.voice.dispose(); } catch (e) { /* ignore */ } }
  }
  const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v = new THREE.Vector3(), AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0);
  function updateRemotes(dt) {
    const now = M.net.now(), rc = M.rc, racing = rc && rc.ph !== 'lobby';
    const seen = new Set();
    for (const p of M.net.peers()) {
      if (p.me || !p.state || !Array.isArray(p.state.s) || p.state.s.length < 11 || !racing || p.state.ep !== rc.ep) continue;
      if (!p.state.s.every(Number.isFinite)) continue;
      const r = ensureRemote(p); seen.add(p.peer); r.ghost = 0; r.lastState = p.state;
      const t = Number(p.state.st) || now;
      if (!r.buf.length || t > r.buf[r.buf.length - 1].t) { r.buf.push({ t, s: p.state.s }); if (r.buf.length > 30) r.buf.shift(); }
    }
    for (const [peer, r] of M.remote) {
      if (!seen.has(peer)) {
        // gone: keep a see-through ghost for 30 s during a race, otherwise remove
        if (!racing || rc.ph === 'lobby') { dropRemote(r); M.remote.delete(peer); continue; }
        if (!r.ghost) { r.ghost = now; r.grp.traverse((o) => { if (o.material) { o.material = o.material.clone(); o.material.transparent = true; o.material.opacity = 0.3; } }); }
        if (now - r.ghost > GHOST_MS) { dropRemote(r); M.remote.delete(peer); continue; }
      }
      // interpolate about 110 ms behind
      const rt = now - INTERP_MS, b = r.buf; if (!b.length) continue;
      let s;
      if (rt <= b[0].t) s = b[0].s;
      else if (rt >= b[b.length - 1].t) {   // extrapolate a little
        const L = b[b.length - 1], e = Math.min(0.25, (rt - L.t) / 1000);
        s = L.s.slice(); s[0] += L.s[7] * e; s[2] += L.s[8] * e;
      } else {
        let i = 0; while (i < b.length - 2 && b[i + 1].t < rt) i++;
        const A = b[i], B = b[i + 1], u = (rt - A.t) / Math.max(1, B.t - A.t);
        s = A.s.map((x, k) => (k >= 3 && k <= 6 ? x : x + (B.s[k] - x) * u));
        _q.set(A.s[3], A.s[4], A.s[5], A.s[6]); _q2.set(B.s[3], B.s[4], B.s[5], B.s[6]); _q.slerp(_q2, u); s[3] = _q.x; s[4] = _q.y; s[5] = _q.z; s[6] = _q.w;
        s[10] = B.s[10];
      }
      r.s = s;
      r.grp.position.set(s[0], s[1], s[2]); r.grp.quaternion.set(s[3], s[4], s[5], s[6]).normalize();
      const fwdSpd = (() => { _v.set(0, 0, 1).applyQuaternion(r.grp.quaternion); return _v.x * s[7] + _v.z * s[8]; })();
      r.spin += fwdSpd / r.S.radius * dt;
      const nOn = !!(s[10] & 1) && !r.ghost; r.nk += ((nOn ? 1 : 0) - r.nk) * Math.min(1, dt * (nOn ? 9 : 4));
      r.flames.set(r.nk, dt); r.trails.update(r.grp, nOn, dt);
      if (r.inst && r.inst.glow) { G.placeGlow(r.inst.glow, r.grp); if (r.ghost) r.inst.glow.material.opacity *= 0.3; }
      if (r.inst) {
        const done = new Set();
        r.S.wheels.forEach((w, i) => {
          const rg = r.inst.rig[i]; if (!rg || !rg.mover || done.has(rg.mover)) return; done.add(rg.mover);
          if (rg.steer) rg.steer.quaternion.copy(rg.qs).multiply(_q.setFromAxisAngle(AY, (r.S.rearSteer ? (w.front ? 0 : -1) : (w.front ? 1 : 0)) * s[9]));
          if (rg.wheel) rg.wheel.quaternion.copy(rg.qw).multiply(_q.setFromAxisAngle(AX, r.spin));
        });
      }
      // nameplate (Arial, small) above the car
      _v.set(s[0], s[1] + (r.S.height || 1.4) + 0.4, s[2]).project(camera);
      const dist = Math.hypot(camera.position.x - s[0], camera.position.z - s[2]);
      const vis = _v.z < 1 && Math.abs(_v.x) < 1.1 && Math.abs(_v.y) < 1.1 && dist < 300;
      r.plate.style.display = vis ? 'block' : 'none';
      if (vis) r.plate.style.transform = `translate(${((_v.x + 1) / 2 * innerWidth).toFixed(0)}px,${((1 - _v.y) / 2 * innerHeight).toFixed(0)}px) translate(-50%,-100%)`;
      if (r.voice) r.voice.update({ rpm: r.voice.P.idle + Math.min(1, Math.abs(fwdSpd) / (r.S.vTop * 0.5)) * (r.voice.P.redline - r.voice.P.idle) * 0.8, throttle: (s[10] & 4) ? 0 : 0.8, speed: Math.abs(fwdSpd), slip: (s[10] & 2) ? 0.8 : 0, position: [s[0], s[1], s[2]], velocity: [s[7], 0, s[8]] }, dt);
    }
  }
  // soft push, arcade style: your own car is nudged away from other cars (each player moves only their own car)
  function softPush() {
    if (M.role !== 'racer' || RACE.state !== 'race') return;
    const fA = car.forward, mA = car.S.mass, wA = car.S.halfW, hA = Math.max(0, car.S.halfL - wA);
    for (const r of M.remote.values()) {
      if (!r.s || r.ghost) continue;
      _v.set(0, 0, 1).applyQuaternion(r.grp.quaternion);
      const wB = r.S.halfW, hB = Math.max(0, r.S.halfL - wB);
      if (Math.abs(r.s[1] - car.pos[1]) > 3) continue;
      // closest points between the two cars' centre lines (seen from above)
      const a0 = [car.pos[0] - fA[0] * hA, car.pos[2] - fA[2] * hA], a1 = [car.pos[0] + fA[0] * hA, car.pos[2] + fA[2] * hA];
      const b0 = [r.s[0] - _v.x * hB, r.s[2] - _v.z * hB], b1 = [r.s[0] + _v.x * hB, r.s[2] + _v.z * hB];
      const [pa, pb] = closestSeg(a0, a1, b0, b1);
      const dx = pa[0] - pb[0], dz = pa[1] - pb[1], d = Math.hypot(dx, dz), pen = wA + wB - d;
      if (pen <= 0 || d < 1e-4) continue;
      const nx = dx / d, nz = dz / d, share = Math.min(0.85, Math.max(0.15, r.S.mass / (mA + r.S.mass)));
      car.pos[0] += nx * pen * share * 0.6; car.pos[2] += nz * pen * share * 0.6;
      const vrel = (car.vel[0] - r.s[7]) * nx + (car.vel[2] - r.s[8]) * nz;
      if (vrel < 0) { car.vel[0] -= nx * vrel * share * 0.9; car.vel[2] -= nz * vrel * share * 0.9; car.impact = Math.max(car.impact, -vrel * 0.5); }
    }
  }
  function closestSeg(p1, q1, p2, q2) {
    const d1 = [q1[0] - p1[0], q1[1] - p1[1]], d2 = [q2[0] - p2[0], q2[1] - p2[1]], r = [p1[0] - p2[0], p1[1] - p2[1]];
    const a = d1[0] * d1[0] + d1[1] * d1[1], e = d2[0] * d2[0] + d2[1] * d2[1], f = d2[0] * r[0] + d2[1] * r[1];
    let s = 0, t = 0;
    if (a <= 1e-8 && e <= 1e-8) { s = t = 0; } else if (a <= 1e-8) { t = Math.min(1, Math.max(0, f / e)); } else {
      const c = d1[0] * r[0] + d1[1] * r[1];
      if (e <= 1e-8) { s = Math.min(1, Math.max(0, -c / a)); } else {
        const b = d1[0] * d2[0] + d1[1] * d2[1], den = a * e - b * b;
        s = den !== 0 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0;
        t = (b * s + f) / e;
        if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -c / a)); } else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (b - c) / a)); }
      }
    }
    return [[p1[0] + d1[0] * s, p1[1] + d1[1] * s], [p2[0] + d2[0] * t, p2[1] + d2[1] * t]];
  }

  // ---------------------------------------------------------------- standings, spectating, fireworks, HUD
  let standT = 0;
  function standings() {
    const rc = M.rc; if (!rc || rc.ph === 'lobby') { M.standings = []; return; }
    const rows = [];
    for (const p of M.net.peers()) {
      if (!p.state || rc.grid[p.peer] == null || p.state.ep !== rc.ep) continue;
      rows.push({ peer: p.peer, me: p.me, n: String(p.state.n || 'Player').slice(0, 20), cp: p.state.cp | 0, d: +p.state.d || 0, fin: p.state.fin | 0 });
    }
    rows.sort((a, b) => (a.fin && b.fin ? a.fin - b.fin : a.fin ? -1 : b.fin ? 1 : b.cp - a.cp || b.d - a.d));
    M.standings = rows;
    // fireworks: one big burst for the winner, a smaller one for each later finisher
    for (const r of rows) if (r.fin && !M.finSeen.has(r.peer)) { M.finSeen.add(r.peer); G.fireworks(!M.firstFin); M.firstFin = true; }
  }
  function spectate() {
    // after you finish (or when you only watch): follow whoever leads among those still racing
    const watching = M.role === 'spectator' || (M.role === 'racer' && (RACE.state === 'done' || RACE.state === 'spectate') && !G.CAM.orbit);
    if (!watching) { G.CAM.spectate = null; return; }
    const target = M.standings.find((r) => !r.fin && !r.me && M.remote.get(r.peer) && M.remote.get(r.peer).s) || M.standings.find((r) => !r.me && M.remote.get(r.peer) && M.remote.get(r.peer).s);
    const r = target && M.remote.get(target.peer);
    G.CAM.spectate = r ? { pos: [r.s[0], r.s[1], r.s[2]], q: [r.s[3], r.s[4], r.s[5], r.s[6]], speed: Math.hypot(r.s[7], r.s[8]), S: r.S, name: r.name } : null;
  }
  function hud() {
    const rc = M.rc, el = $('mphud');
    if (!rc || rc.ph === 'lobby') { el.classList.add('hide'); return; }
    el.classList.remove('hide');
    const i = M.standings.findIndex((r) => r.me), n = Object.keys(rc.grid || {}).length;
    $('mppos').textContent = M.role === 'racer' && i >= 0 ? (i + 1) + ' / ' + n : 'Watching';
    const now = M.net.now();
    const endIn = rc.end ? Math.max(0, (rc.end - now) / 1000) : 0;
    $('mpend').textContent = rc.ph === 'race' && rc.end ? 'Race ends in ' + Math.ceil(endIn) + ' s' : '';
    const sp = G.CAM.spectate;
    $('mpwatch').textContent = sp ? 'Watching ' + sp.name : '';
    $('mplist').innerHTML = M.standings.slice(0, 8).map((r, k) => `<li class="${r.me ? 'me' : ''}"><b>${k + 1}</b> ${esc(r.n)}${r.fin ? ' <i>' + G.fmt(r.fin / 1000) + '</i>' : ''}</li>`).join('');
  }
  function showResults(rc) {
    const rows = rc.res || [];
    const win = rows.find((r) => r[3] > 0);
    $('restable').innerHTML = '<tr><th>Pos</th><th>Player</th><th>Vehicle</th><th>Time</th><th>Gap</th></tr>' + rows.map((r, i) => {
      const veh = G.vehicleById(r[2]).name;
      const t = r[3] ? G.fmt(r[3] / 1000) : 'DNF';
      const gap = r[3] && win ? (r[3] === win[3] ? '–' : '+' + ((r[3] - win[3]) / 1000).toFixed(2) + ' s') : 'checkpoint ' + r[4];
      return `<tr class="${r[0] === M.net.id ? 'me' : ''}"><td>${i + 1}</td><td>${esc(r[1])}</td><td>${esc(veh)}</td><td>${t}</td><td>${gap}</td></tr>`;
    }).join('');
    $('results').classList.remove('hide');
    $('rematch').textContent = 'Rematch'; $('rematch').classList.remove('on'); M.rematch = false;
  }

  // ---------------------------------------------------------------- per frame
  function update(dt) {
    if (!M.net) return;
    if (M.net.isHost()) hostTick(); else M.hostRc = null;
    follow();
    publish();
    updateRemotes(dt);
    softPush();
    standT -= dt; if (standT <= 0) { standT = 0.25; standings(); hud(); }
    spectate();
    if (M.rc && M.rc.ph === 'results') { const left = Math.max(0, Math.ceil((M.rc.t + RESULTS_MS - M.net.now()) / 1000)); $('resback').textContent = 'Back to the lobby in ' + left + ' s'; }
  }
  // the host's tab keeps the race loop going while hidden (browsers slow page timers there, not worker timers)
  try {
    const w = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 50)'], { type: 'text/javascript' })));
    w.onmessage = () => { if (document.hidden && M.net) { if (M.net.isHost()) hostTick(); publish(); } };
  } catch (e) { /* no worker: the race pauses while the host's tab is hidden */ }
  document.addEventListener('visibilitychange', () => { if (document.hidden && M.net && M.net.isHost()) { /* keeps running through the worker */ } else if (!document.hidden && M.net && M.net.isHost() && M.rc && M.rc.ph !== 'lobby') G.flash('You are hosting: keep this tab visible'); });

  // ---------------------------------------------------------------- lobby (drawn inside the garage)
  function lobbyView() {
    if (!M.net) return { inRoom: false, joining: M.joining };
    const ps = peersByJoin(), host = M.net.hostPeer(), rc = M.rc;
    return {
      inRoom: true, code: M.code, link: link(), isHost: M.net.isHost(), phase: rc ? rc.ph : 'lobby',
      players: ps.map((p) => ({ peer: p.peer, me: p.me, host: p.peer === host, n: String(p.state.n || 'Player').slice(0, 20), c: /^#[0-9a-f]{6}$/i.test(p.state.c) ? p.state.c : '#888888',
        v: G.vehicleById(p.state.v).name, rd: p.state.rd === true, pg: p.state.pg | 0 })),
    };
  }
  function setReady(on) { if (M.net) M.net.setState({ rd: !!on }); }
  function kick(peer) { if (M.net && M.net.isHost()) M.net.send('kick', { peer }); }
  function setMe(patch) { if (M.net) M.net.setState(patch); }
  function ready() { const me = M.net && M.net.peers().find((p) => p.me); return !!(me && me.state.rd); }
  $('rematch').addEventListener('click', () => { M.rematch = !M.rematch; $('rematch').textContent = M.rematch ? 'Rematch: ready ✓' : 'Rematch'; $('rematch').classList.toggle('on', M.rematch); });
  $('resleave').addEventListener('click', () => leave());

  return {
    join, leave, update, onFinish, available, lobbyView, setReady, kick, setMe, ready, newRoomCode, progress, mode: netMode,
    inRoom: () => !!M.net, active: () => !!M.net && !!M.rc && M.rc.ph !== 'lobby',
    ticks: () => (M.net && M.rc && !M.net.isHost() ? M.rc.ticks : null),
    isHost: () => !M.net || M.net.isHost(),
    now: () => (M.net ? M.net.now() : Date.now()),
    pickup: (id) => { if (M.net) M.net.send('pickup', { id }); },
    door: (i) => { if (M.net) M.net.send('door', { i }); },
    skipVote: () => { if (M.net && M.rc && M.rc.ph === 'intro' && M.rc.n > 1) { M.net.setState({ sk: M.rc.ep }); G.flash('You voted to skip the intro'); } },
    get state() { return M; },
  };
}
