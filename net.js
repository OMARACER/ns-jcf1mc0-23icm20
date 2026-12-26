// OMA NIGHT SHIFT networking (step 2, 25 Dec). The game talks only to this interface:
//   net.id, net.isHost(), net.hostPeer(), net.peers(), net.setState(patch), net.send(topic, data),
//   net.onMessage(topic, fn), net.onPeers(fn), net.connected(), net.now(), net.leave()
// so the transport can change (phase 2: GitHub Pages + WebRTC data channels via Metered) without touching game code.
//
// Phase 1 transport: the Claude artifact's built-in room. Each race is a named room (the code in the link, e.g.
// #race-k7m2). Car state travels as presence (~30 updates/s, coalesced by the platform); short moments (pick-ups,
// doors, kick, clock pings) travel as events. The host is simply the player who has been in the room longest:
// everyone computes the same answer from the room's presence, so no election messages are needed, and when the
// host leaves the next-longest player takes over.
//
// A second transport, `local`, runs the same game over a BroadcastChannel between tabs of one browser (testing).

import { METERED_KEY, CHANNEL_PREFIX } from './config.js';

const TOPICS = ['ping', 'pong', 'pickup', 'door', 'kick'];

function hostOf(list) {
  let best = null;
  for (const p of list) {
    const j = p.state && typeof p.state.j === 'number' ? p.state.j : Infinity;
    if (!best || j < best.j || (j === best.j && p.peer < best.peer)) best = { peer: p.peer, j };
  }
  return best ? best.peer : null;
}

class Net {
  constructor(transport) {
    this.t = transport; this.id = transport.id;
    this.offset = 0; this.rttBest = Infinity; this.pingN = 0; this._pings = new Map();
    this.msgFns = new Map(); this.peerFns = new Set();
    for (const topic of TOPICS) transport.on(topic, (m) => this._deliver(topic, m));
    transport.onPeers(() => { for (const f of this.peerFns) f(this.peers()); });
    // clock sync with the host: net.now() is "host time" in ms, the same on every machine within a few ms
    this.onMessage('ping', (m) => { if (this.isHost() && m.data && m.data.to === this.id) this.send('pong', { to: m.from, k: m.data.k, th: Date.now() }); });
    this.onMessage('pong', (m) => {
      if (!m.data || m.data.to !== this.id) return;
      const t0 = this._pings.get(m.data.k); if (t0 == null) return; this._pings.delete(m.data.k);
      const t1 = Date.now(), rtt = t1 - t0; this.ping = this.ping == null ? rtt : this.ping * 0.7 + rtt * 0.3;
      if (rtt <= this.rttBest * 1.3 || this.pingN < 4) { this.offset = m.data.th + rtt / 2 - t1; this.rttBest = Math.min(this.rttBest, rtt); }
      this.pingN++;
    });
    this._pingTimer = setInterval(() => {
      const h = this.hostPeer();
      if (!h || h === this.id) { this.offset = 0; this.ping = 0; return; }
      const k = (this.pingN + this._pings.size) % 100000 + 1; this._pings.set(k, Date.now());
      if (this._pings.size > 8) this._pings.delete(this._pings.keys().next().value);
      this.send('ping', { to: h, k });
    }, 1000);
  }
  _deliver(topic, m) {
    const fns = this.msgFns.get(topic); if (!fns) return;
    const msg = { from: m.peer, me: !!m.sameTab, data: m.data };
    for (const f of fns) { try { f(msg); } catch (e) { console.warn('net handler', topic, e); } }
  }
  peers() { return this.t.peers(); }                   // [{ peer, me, state }]
  hostPeer() { return hostOf(this.t.peers()); }
  isHost() { const h = this.hostPeer(); return !h || h === this.id; }
  setState(patch) { return this.t.presence(patch); }
  send(topic, data) { return this.t.emit(topic, data); }
  onMessage(topic, fn) { if (!this.msgFns.has(topic)) this.msgFns.set(topic, new Set()); this.msgFns.get(topic).add(fn); return () => this.msgFns.get(topic).delete(fn); }
  onPeers(fn) { this.peerFns.add(fn); return () => this.peerFns.delete(fn); }
  connected() { return this.t.connected(); }
  now() { return Date.now() + (this.isHost() ? 0 : this.offset); }
  async leave() { clearInterval(this._pingTimer); await this.t.leave(); }
}

// ---------------------------------------------------------------- transports
// window.claude appears shortly after the page starts (never in its first run); the room namespace can take a while
let roomNs = null;
async function getRoomNs(waitMs = 15000) {
  if (roomNs) return roomNs;
  const t0 = Date.now();
  while (!(window.claude && window.claude.use) && Date.now() - t0 < 6000) await new Promise((r) => setTimeout(r, 100));
  if (!(window.claude && window.claude.use)) return null;
  try { roomNs = await Promise.race([window.claude.use('room'), new Promise((r) => setTimeout(() => r(null), waitMs))]); } catch (e) { roomNs = null; }
  return roomNs;
}
async function roomTransport(name) {
  const lobby = await getRoomNs();
  if (!lobby) throw new Error('room unavailable');
  const r = await lobby.join(name);
  let me = null;
  const map = (list) => list.map((p) => { if (p.sameTab) me = p.peer; return { peer: p.peer, me: !!p.sameTab, state: p.presence || {} }; });
  let cache = [];
  const T = {
    get id() { return me; },
    peers: () => cache,
    presence: (patch) => r.presence(patch).catch(() => {}),
    emit: (topic, data) => r.emit(topic, data).catch(() => {}),
    on: (topic, fn) => r.on(topic, fn),
    onPeers: (fn) => r.onPeers((ch) => { cache = map(ch.peers); fn(); }),
    connected: () => r.connected(),
    leave: () => r.leave().catch(() => {}),
  };
  cache = map(r.peers());
  // wait (briefly) until we know our own peer label
  for (let i = 0; i < 40 && !me; i++) { await new Promise((res) => setTimeout(res, 50)); cache = map(r.peers()); }
  if (!me) me = 'me-' + Math.random().toString(36).slice(2, 10);
  return T;
}

function localTransport(name) {
  const bc = new BroadcastChannel('ons-' + name), id = 'p' + Math.random().toString(36).slice(2, 10);
  const states = new Map(), seen = new Map(); let mine = {}; const peerFns = new Set(), topicFns = new Map();
  let dirty = false;
  const fire = () => { for (const f of peerFns) f(); };
  bc.onmessage = (e) => {
    const m = e.data;
    if (m.k === 'p') { states.set(m.from, m.state); seen.set(m.from, Date.now()); dirty = true; }
    else if (m.k === 'bye') { states.delete(m.from); seen.delete(m.from); dirty = true; }
    else if (m.k === 'e') { const fs = topicFns.get(m.topic); if (fs) for (const f of fs) f({ peer: m.from, sameTab: false, data: m.data }); }
  };
  const beat = setInterval(() => {
    bc.postMessage({ k: 'p', from: id, state: mine });
    const now = Date.now(); for (const [p, t] of seen) if (now - t > 3000) { states.delete(p); seen.delete(p); dirty = true; }
  }, 33);
  const flush = setInterval(() => { if (dirty) { dirty = false; fire(); } }, 16);
  return {
    id,
    peers: () => [{ peer: id, me: true, state: mine }, ...[...states].map(([peer, state]) => ({ peer, me: false, state }))],
    presence: (patch) => { mine = { ...mine }; for (const k in patch) { if (patch[k] === null) delete mine[k]; else mine[k] = patch[k]; } dirty = true; return Promise.resolve(); },
    emit: (topic, data) => { bc.postMessage({ k: 'e', from: id, topic, data }); const fs = topicFns.get(topic); if (fs) for (const f of fs) f({ peer: id, sameTab: true, data }); return Promise.resolve(); },
    on: (topic, fn) => { if (!topicFns.has(topic)) topicFns.set(topic, new Set()); topicFns.get(topic).add(fn); return () => topicFns.get(topic).delete(fn); },
    onPeers: (fn) => { peerFns.add(fn); setTimeout(fn, 0); return () => peerFns.delete(fn); },
    connected: () => true,
    leave: () => { bc.postMessage({ k: 'bye', from: id }); clearInterval(beat); clearInterval(flush); bc.close(); return Promise.resolve(); },
  };
}

// Phase 2 transport: Metered Realtime only introduces the players (a WebSocket "signalling" channel per race); the race
// itself runs over direct WebRTC data channels between every pair of players (a full mesh: at most 7 links each), with
// Metered's Open Relay TURN as the fallback route for strict networks. A mesh keeps the room behaviour of phase 1 (every
// player sees every player's state directly), so host hand-over needs no reconnecting.
//   Signalling per pair of players: 1 "hi" each way, 1 offer, 1 answer (ICE candidates are bundled in the offer and
//   answer, not trickled), so a race of 8 costs about 60 Metered messages.
//   Data channels: "st" unordered and unreliable for car state (the newest wins; a full copy goes every 0.5 s anyway),
//   "ev" reliable and ordered for events (pick-ups, doors, kick, clock pings).
async function meteredTransport(name, key, prefix) {
  const gid = 'g' + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
  const channel = prefix + name;
  let ws = null, sigId = null, ice = [{ urls: 'stun:stun.relay.metered.ca:80' }], open = false, leaving = false, reqN = 0;
  const links = new Map();      // gid -> { sig, pc, st, ev, state, seen, initiator }
  const sigToGid = new Map();
  let mine = {}, dirty = true, rosterDirty = false, lastFull = 0;
  const peerFns = new Set(), topicFns = new Map();
  const wsSend = (o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
  const direct = (to, data) => wsSend({ type: 'send', to, data, requestId: 'd' + (++reqN) });

  function deliver(topic, from, data, sameTab) { const fs = topicFns.get(topic); if (fs) for (const f of fs) { try { f({ peer: from, sameTab, data }); } catch (e) { console.warn(e); } } }
  function drop(g) {
    const L = links.get(g); if (!L) return; links.delete(g); if (L.sig) sigToGid.delete(L.sig);
    try { L.pc.close(); } catch (e) { /* closed */ } rosterDirty = true;
  }
  function makeLink(g, sig, initiator) {
    if (links.has(g)) drop(g);
    const pc = new RTCPeerConnection({ iceServers: ice });
    const st = pc.createDataChannel('st', { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 });
    const ev = pc.createDataChannel('ev', { negotiated: true, id: 1, ordered: true });
    const L = { sig, pc, st, ev, state: null, seen: Date.now(), initiator, left: 0 }; links.set(g, L); sigToGid.set(sig, g);
    st.onopen = () => { st.send(JSON.stringify({ s: mine })); };
    st.onclose = () => { if (links.get(g) === L) drop(g); };
    st.onmessage = (e) => { try { const m = JSON.parse(e.data); if (m.s) { L.state = m.s; L.seen = Date.now(); rosterDirty = true; } } catch (er) { /* bad frame */ } };
    ev.onmessage = (e) => { try { const m = JSON.parse(e.data); if (m.t) deliver(m.t, g, m.d, false); } catch (er) { /* bad frame */ } };
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') { if (links.get(g) === L) drop(g); } };
    return L;
  }
  const gathered = (pc) => new Promise((res) => {
    if (pc.iceGatheringState === 'complete') return res();
    const t = setTimeout(res, 2500);
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
  });
  async function call(g, sig) {        // the player with the lower id starts the connection
    const L = makeLink(g, sig, true);
    await L.pc.setLocalDescription(await L.pc.createOffer()); await gathered(L.pc);
    if (links.get(g) === L) direct(sig, { k: 'offer', gid, sdp: L.pc.localDescription.sdp });
  }
  async function answer(g, sig, sdp) {
    const L = makeLink(g, sig, false);
    await L.pc.setRemoteDescription({ type: 'offer', sdp });
    await L.pc.setLocalDescription(await L.pc.createAnswer()); await gathered(L.pc);
    if (links.get(g) === L) direct(sig, { k: 'answer', gid, sdp: L.pc.localDescription.sdp });
  }
  function meet(g, sig) {
    if (!g || g === gid) return;
    const L = links.get(g);
    if (L && L.pc.connectionState !== 'failed' && L.pc.connectionState !== 'closed') {   // already linked (or linking):
      if (L.sig !== sig) { sigToGid.delete(L.sig); L.sig = sig; sigToGid.set(sig, g); }   // they only re-joined signalling
      L.left = 0; return;
    }
    if (gid < g) call(g, sig).catch((e) => console.warn('call', e));
    else sigToGid.set(sig, g);                                                 // the other side starts
  }
  function onFrame(m) {
    if (m.type === 'welcome') {
      sigId = m.peerId; if (m.metadata && Array.isArray(m.metadata.iceServers) && m.metadata.iceServers.length) ice = m.metadata.iceServers;
      wsSend({ type: 'subscribe', channel, requestId: 's' + (++reqN) });
    } else if (m.type === 'presence' && m.channel === channel) {
      if (!open) { open = true; wsSend({ type: 'publish', channel, data: { k: 'hi', gid }, requestId: 'p' + (++reqN) }); }
      for (const p of m.left || []) { const g = sigToGid.get(p.peerId || p.id || p); const L = g && links.get(g); if (L) L.left = Date.now(); }   // gone unless their car state keeps coming
    } else if (m.type === 'message' && m.channel === channel && m.data) {
      if (m.data.k === 'hi') { direct(m.from, { k: 'hi2', gid }); meet(m.data.gid, m.from); }
    } else if (m.type === 'direct' && m.data) {
      const d = m.data;
      if (d.k === 'hi2') meet(d.gid, m.from);
      else if (d.k === 'offer' && typeof d.sdp === 'string' && typeof d.gid === 'string' && d.gid < gid) answer(d.gid, m.from, d.sdp).catch((e) => console.warn('answer', e));
      else if (d.k === 'answer' && typeof d.sdp === 'string') { const L = links.get(d.gid); if (L && L.initiator && L.pc.signalingState === 'have-local-offer') L.pc.setRemoteDescription({ type: 'answer', sdp: d.sdp }).catch((e) => console.warn('answer', e)); }
    } else if (m.type === 'error') console.warn('signalling', m.code || m);
  }
  function connectWs() {
    return new Promise((res, rej) => {
      ws = new WebSocket('wss://rms.metered.ca/v1?key=' + encodeURIComponent(key));
      const t = setTimeout(() => rej(new Error('signalling timeout')), 10000);
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch (er) { return; } onFrame(m);
        if (m.type === 'presence' && m.channel === channel) { clearTimeout(t); res(); }
        else if (m.type === 'error' && !open) { clearTimeout(t); rej(new Error('signalling: ' + (m.code || 'refused'))); }
      };
      ws.onerror = () => { clearTimeout(t); rej(new Error('signalling error')); };
      ws.onclose = () => { open = false; if (!leaving) setTimeout(() => { if (!leaving) connectWs().catch(() => {}); }, 2000); };
    });
  }
  await connectWs();

  const tick = setInterval(() => {   // car state out (~30/s while it changes, a full copy every 0.5 s), stale links out
    const now = Date.now(), full = now - lastFull > 500;
    if (dirty || full) {
      const msg = JSON.stringify({ s: mine }); dirty = false; if (full) lastFull = now;
      for (const L of links.values()) if (L.st.readyState === 'open') { try { L.st.send(msg); } catch (e) { /* buffer full */ } }
    }
    for (const [g, L] of links) if ((now - L.seen > 8000 && (L.state || now - L.seen > 20000)) || (L.left && now - L.seen > 1500)) drop(g);
    if (rosterDirty) { rosterDirty = false; for (const f of peerFns) f(); }
  }, 33);

  return {
    id: gid,
    peers: () => [{ peer: gid, me: true, state: mine }, ...[...links].filter(([, L]) => L.state).map(([peer, L]) => ({ peer, me: false, state: L.state }))],
    presence: (patch) => { mine = { ...mine }; for (const k in patch) { if (patch[k] === null) delete mine[k]; else mine[k] = patch[k]; } dirty = true; rosterDirty = true; return Promise.resolve(); },
    emit: (topic, data) => {
      const msg = JSON.stringify({ t: topic, d: data });
      for (const L of links.values()) if (L.ev.readyState === 'open') { try { L.ev.send(msg); } catch (e) { /* closing */ } }
      deliver(topic, gid, data, true); return Promise.resolve();
    },
    on: (topic, fn) => { if (!topicFns.has(topic)) topicFns.set(topic, new Set()); topicFns.get(topic).add(fn); return () => topicFns.get(topic).delete(fn); },
    onPeers: (fn) => { peerFns.add(fn); setTimeout(fn, 0); return () => peerFns.delete(fn); },
    connected: () => open || [...links.values()].some((L) => L.st.readyState === 'open'),
    leave: () => { leaving = true; clearInterval(tick); for (const g of [...links.keys()]) drop(g); try { ws.close(); } catch (e) { /* closed */ } return Promise.resolve(); },
  };
}

export const ROOM_RE = /^race-[a-z0-9]{4,8}$/;
export function newRoomCode() { const a = 'abcdefghjkmnpqrstuvwxyz23456789'; let s = ''; for (let i = 0; i < 5; i++) s += a[(Math.random() * a.length) | 0]; return 'race-' + s; }
export function wantsLocalTransport() { return /[?&]net=local\b/.test(location.search); }

// which transport this page uses: 'local' (?net=local), 'claude' (inside the Claude artifact) or 'metered' (phase 2)
const onClaude = () => /(^|\.)claude(usercontent)?\.(ai|com)$/.test(location.hostname) || !!(window.claude && window.claude.use);
export function netMode() {      // no key set (the Claude artifact) always means the Claude room, as in phase 1
  if (wantsLocalTransport()) return 'local';
  return METERED_KEY && !onClaude() ? 'metered' : 'claude';
}
/** Connect to race room `name`. Resolves a Net, or rejects when no room is available. */
export async function connect(name) {
  const m = netMode();
  const t = m === 'local' ? localTransport(name) : m === 'metered' ? await meteredTransport(name, METERED_KEY, CHANNEL_PREFIX)
    : await roomTransport(name);
  return new Net(t);
}
/** Whether this page can reach other players at all (resolves within a few seconds). */
export async function roomAvailable() {
  const m = netMode();
  if (m === 'local' || m === 'metered') return true;
  return !!(await getRoomNs(10000));
}
