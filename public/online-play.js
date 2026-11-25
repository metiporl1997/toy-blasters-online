'use strict';

/*
 * TOY BLASTERS - online match client.
 *
 * The lobby (online-lobby.js) calls the hooks defined at the bottom of this file:
 *   window.startOnlineMatch(match, snapshot)   <- 'match:start' / 'match:resume' / room updates
 *   window.receiveOnlineSnapshot(snapshot)     <- 'game:state' (20 per second)
 *   window.finishOnlineMatch(result)           <- 'match:ended'
 *   window.stopOnlineMatch()                   <- leaving the room / returning to the lobby
 *   window.isOnlineMatchRunning()
 *   window.setOnlineConnectionStatus(online)
 *
 * The server (server/sim/game.js) is the authority. This file never simulates
 * the match: it sends the local controls ('game:input', 'game:action') and
 * draws the server snapshots with the renderer that already lives in index.html.
 */
(() => {
  const el = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, k) => a + (b - a) * k;
  const nowMs = () => {
    try { if (typeof performance !== 'undefined' && performance.now) return performance.now(); } catch (_error) { /* fall through */ }
    return Date.now();
  };

  const INTERP_DELAY_MS = 100;      // snapshots arrive every 50 ms; draw two snapshots behind
  const MAX_SNAPSHOTS = 16;
  const INPUT_MIN_INTERVAL_MS = 45; // server accepts 30 inputs per second
  const INPUT_HEARTBEAT_MS = 250;
  const ACTION_MIN_INTERVAL_MS = 95; // server accepts 12 actions per second
  const TELEPORT_DISTANCE = 300;

  const S = {
    active: false, ended: false, matchId: null, match: null,
    myUid: null, snaps: [], offset: null, applied: null,
    events: [], lastEventId: 0, players: new Map(), crateById: new Map(),
    inputSeq: 0, actionSeq: 0, lastInputAt: 0, lastInputKey: '', lastActionAt: 0,
    lastFrameAt: 0, menuOpen: false, connected: true,
    prevMode: null, pendingResult: null, pendingResultAt: 0,
    againLabel: null,
  };

  function socket() {
    const s = window.toyBlastersSocket;
    return s && s.connected ? s : null;
  }
  function call(fn, ...args) {
    try { return fn(...args); } catch (error) {
      try { console.warn('[online-play]', error); } catch (_error) { /* console is optional */ }
      return undefined;
    }
  }
  function play(name, x, extra) { if (typeof sfx === 'function') call(sfx, name, x, extra); }
  function setClass(id, name, on) { const node = el(id); if (node && node.classList) node.classList.toggle(name, !!on); }
  function setNetStatus(text) {
    const node = el('netStatus');
    if (!node) return;
    node.textContent = text || '';
    if (node.classList) node.classList.toggle('on', !!text);
  }
  function zeroControls() {
    if (typeof I === 'undefined' || !I) return;
    I.l = 0; I.r = 0; I.j = 0; I.f = 0; I.c = 0; I.cu = 0; I.cd = 0;
  }

  // ---------------------------------------------------------------- players
  function makePlayer(row, visualId) {
    const colours = typeof UNI !== 'undefined' && UNI ? UNI : ['#888'];
    return {
      // "id" drives the uniform colour in the renderer (even = Team A, odd = Team B).
      id: visualId, sid: row.id, uid: row.uid, name: row.name, bot: 0, net: 1, in: {},
      team: row.team === 1 ? 1 : 0, col: colours[visualId % colours.length], connected: row.connected !== false,
      x: row.x, y: row.y, vx: 0, vy: 0, hp: 100, k: 0, d: 0, as: 0, tk: 0, sc: 0, ks: 0, dmgBy: {},
      g: [{ t: 'pistol', m: 12, r: 48 }], c: 0, rl: 0, fire: 0, fl: 0, gn: 0, gcd: 0,
      cr: false, on: true, pr: false, lad: 0, dir: row.dir === -1 ? -1 : 1, aa: 0, al: 0,
      inv: 0, th: 0, ht: 0, hf: 1, dd: 1, dead: 0, rc: 0, ph: 0, lt: 0, wasDead: false,
    };
  }
  function syncRoster(rows) {
    const seen = new Set();
    const teamCount = [0, 0];
    const list = [];
    for (const row of rows) {
      if (!row || typeof row.uid !== 'string') continue;
      const team = row.team === 1 ? 1 : 0;
      const visualId = teamCount[team] * 2 + team;
      teamCount[team] += 1;
      let p = S.players.get(row.uid);
      if (!p) { p = makePlayer(row, visualId); S.players.set(row.uid, p); }
      p.id = visualId; p.sid = row.id; p.team = team;
      seen.add(row.uid);
      list.push(p);
    }
    for (const uid of [...S.players.keys()]) if (!seen.has(uid)) S.players.delete(uid);
    P = list;
    me = S.players.get(S.myUid) || list[0] || null;
  }

  // Discrete state (health, weapons, timers...) taken from one snapshot.
  function applyState(snap, now) {
    const data = snap.data;
    syncRoster(data.players);
    for (const row of data.players) {
      const p = S.players.get(row.uid);
      if (!p) continue;
      const mine = p === me;
      const wasOn = p.on; const fallSpeed = p.vy;
      p.name = row.name; p.connected = row.connected !== false;
      p.k = row.k | 0; p.d = row.d | 0; p.as = row.as | 0; p.tk = row.tk | 0; p.sc = row.sc | 0; p.ks = row.ks | 0;
      if (Array.isArray(row.g) && row.g.length) p.g = row.g.map((g) => ({ t: g.t, m: g.m, r: g.r }));
      p.c = clamp(row.c | 0, 0, p.g.length - 1);
      p.gn = row.gn | 0;
      p.pr = !!row.pr; p.cr = !!row.cr; p.on = !!row.on; p.lad = row.lad ? 1 : 0;
      p.hf = row.hf || 1; p.dd = row.dd || 1;
      p.rl = row.reloadMs > 0 ? now + row.reloadMs : 0;
      p.inv = row.invMs > 0 ? now + row.invMs : 0;
      p.gcd = row.grenadeCooldownMs > 0 ? now + row.grenadeCooldownMs : 0;
      p.ht = row.hitAgoMs < 9000 ? now - row.hitAgoMs : 0;
      const dead = !!row.dead || row.hp <= 0 || !p.connected;
      if (dead) {
        p.hp = 0;
        if (!p.wasDead) p.dead = now + (row.respawnMs > 0 ? row.respawnMs : 3000);
        if (!p.connected && now > p.dead - 100) p.dead = now + 3000; // keeps an absent player hidden
      } else {
        p.hp = clamp(row.hp, 1, 100);
        if (p.wasDead) {
          // Respawn: jump straight to the new position.
          p.x = row.x; p.y = row.y; p.dead = 0;
          if (mine) { p.aa = 0; p.dir = row.dir === -1 ? -1 : 1; if (typeof cam !== 'undefined' && cam) cam.snap = 1; }
        }
      }
      p.wasDead = dead;
      if (!mine) p.dir = row.dir === -1 ? -1 : 1;
      if (typeof RCW === 'undefined') p.rc = row.rc || 0; // otherwise recoil is animated locally from shot events
      if (!wasOn && p.on && fallSpeed > 300 && !dead) { p.lt = now; play('ld', p.x); }
    }
    if (Array.isArray(data.items)) IT = data.items.map((it) => ({ x: it.x, y: it.y, t: it.t, on: it.on ? 1 : 0, rs: 0 }));
    if (Array.isArray(data.crates)) syncCrates(data.crates);
    if (Number.isFinite(data.timeLeft)) timeLeft = data.timeLeft;
  }

  function syncCrates(crates) {
    let changed = crates.length !== CR.length;
    const next = [];
    for (const row of crates) {
      let q = S.crateById.get(row.id);
      if (!q && Array.isArray(row.box)) {
        q = [row.box[0], row.box[1], row.box[2], row.box[3], row.hp == null ? null : row.hp, row.type || 0];
        S.crateById.set(row.id, q);
        changed = true;
      }
      if (!q) continue;
      q[4] = row.hp == null ? null : row.hp;
      next.push(q);
    }
    if (!changed) for (let i = 0; i < next.length; i += 1) if (next[i] !== CR[i]) { changed = true; break; }
    if (!changed) return;
    CR = next;
    SOLID = PL.concat(CR);
  }

  // ---------------------------------------------------------------- effects
  function materialKind(kind) {
    if (kind === 'ground') return 'g';
    if (kind === 'metal') return 'm';
    return kind;
  }
  function handleEvent(ev, now, quiet) {
    const p = ev.uid ? S.players.get(ev.uid) : null;
    switch (ev.type) {
      case 'shot': {
        if (!p) break;
        if (typeof RCW !== 'undefined' && RCW[ev.weapon]) p.rc = RCW[ev.weapon];
        p.fl = now + (typeof FD !== 'undefined' && FD[ev.weapon] ? FD[ev.weapon] : 60);
        if (ev.weapon === 'dual') { p.dn = !p.dn; p.da = p.dn ? 0 : 1; p.fa = p.da; p[p.da ? 'f1' : 'f0'] = now; }
        if (quiet) break;
        play(ev.weapon, ev.x);
        if (typeof ejc === 'function') call(ejc, p, ev.weapon);
        const heavy = ev.weapon === 'shotgun' || ev.weapon === 'sniper' || ev.weapon === 'gl';
        const vm = (typeof muzzleStreak === 'function') ? muzzleStreak(p, ev.x, ev.y, now) : null;
        const fx0 = vm ? vm[0] : ev.x, fy0 = vm ? vm[1] : ev.y;
        if (typeof boom === 'function') call(boom, fx0, fy0, typeof SMK !== 'undefined' && SMK[ev.weapon] ? SMK[ev.weapon] : 2, '#bbb', heavy ? 110 : 60, ev.weapon === 'mg' ? .9 : .6);
        if (typeof spk === 'function') call(spk, fx0, fy0, heavy ? 6 : 3, '#ffd25a', ev.weapon === 'shotgun' ? 520 : 360, .18, ev.angle, ev.weapon === 'shotgun' ? .9 : .5, 200, 1.4);
        if (p === me && typeof SHK !== 'undefined' && SHK[ev.weapon]) shake = Math.max(shake, SHK[ev.weapon]);
        break;
      }
      case 'impact':
        if (!quiet && typeof imp === 'function') call(imp, { x: ev.x, y: ev.y, vx: ev.vx, vy: ev.vy }, materialKind(ev.kind));
        break;
      case 'explosion':
        if (quiet) break;
        play(ev.kind === 2 ? 'bx' : 'x', ev.x);
        if (typeof expl === 'function') call(expl, ev.x, ev.y, ev.kind === 2 ? 1 : 0);
        break;
      case 'crateBreak':
        if (quiet) break;
        const vm = (typeof muzzleStreak === 'function') ? muzzleStreak(p, ev.x, ev.y, now) : null;
        const fx0 = vm ? vm[0] : ev.x, fy0 = vm ? vm[1] : ev.y;
        if (typeof boom === 'function') call(boom, fx0, fy0, 22, '#8a6a3a', 230, .8);
        play('ri', ev.x);
        break;
      case 'damage': {
        if (!p || quiet) break;
        const by = ev.by ? S.players.get(ev.by) : null;
        const cy = p.y - (p.pr ? 12 : 34) * (typeof K === 'number' ? K : 1.35);
        if (p === me) shake = Math.max(shake, 4);
        if (DT.length < 25) DT.push({ x: p.x, y: p.y - 85, v: Math.round(ev.amount), l: .8 });
        if (typeof boom === 'function') call(boom, p.x, cy, 12, '#8a1010', 170, .5);
        if (typeof spk === 'function') call(spk, p.x, cy, 5, '#a01515', 240, .4, by && by !== p ? (p.x > by.x ? 0 : 3.14) : -1.57, 1.2, 600, 2);
        play('h', p.x);
        break;
      }
      case 'death': {
        if (!p) break;
        const killer = ev.killer ? S.players.get(ev.killer) : null;
        if (typeof kn === 'function') {
          KF.unshift([call(kn, killer) + ' \u2620 ' + call(kn, p), now + 4000]);
          KF.length = Math.min(KF.length, 4);
        }
        break;
      }
      case 'respawn':
        if (p === me && typeof cam !== 'undefined' && cam) cam.snap = 1;
        break;
      case 'jump':
        if (!p || quiet) break;
        play('j', p.x);
        if (typeof boom === 'function') call(boom, p.x, p.y, 3, '#b8a98a', 60, .4);
        break;
      case 'reload': if (p && !quiet) play('rl', p.x, ev.weapon); break;
      case 'swap': case 'prone': if (p && !quiet) play('sw', p.x); break;
      case 'pickup': if (!quiet) play('pk', ev.x); break;
      case 'grenadeThrow': if (p) { p.th = now + 280; if (!quiet) play('pn', p.x); } break;
      case 'disconnect':
        if (p && typeof kn === 'function') { KF.unshift([call(kn, p) + ' \u26a0 disconnected', now + 4000]); KF.length = Math.min(KF.length, 4); }
        break;
      default: break;
    }
  }

  // ---------------------------------------------------------------- snapshots
  function pushSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.players)) return false;
    const recvAt = nowMs();
    const hasServerTime = Number.isFinite(snapshot.sentAt);
    const sample = hasServerTime ? recvAt - snapshot.sentAt : 0;
    if (S.offset === null || !hasServerTime) S.offset = sample;
    else if (sample < S.offset) S.offset = sample;          // a faster packet: the real latency is lower
    else S.offset += (sample - S.offset) * .02;             // slow drift follows a changing connection
    const t = hasServerTime ? snapshot.sentAt : recvAt;
    const last = S.snaps[S.snaps.length - 1];
    if (last && t <= last.t) return true;                    // duplicate or out-of-order packet
    const byUid = new Map();
    for (const row of snapshot.players) if (row && typeof row.uid === 'string') byUid.set(row.uid, row);
    S.snaps.push({ t, recvAt, data: snapshot, byUid });
    if (S.snaps.length > MAX_SNAPSHOTS) S.snaps.splice(0, S.snaps.length - MAX_SNAPSHOTS);
    if (Array.isArray(snapshot.events)) {
      for (const ev of snapshot.events) {
        if (!ev || !Number.isFinite(ev.id) || ev.id <= S.lastEventId) continue;
        S.lastEventId = ev.id;
        S.events.push({ t, ev });
      }
      if (S.events.length > 400) S.events.splice(0, S.events.length - 400);
    }
    if (snapshot.status === 'ended' && snapshot.result && !S.ended && !S.pendingResult) {
      S.pendingResult = snapshot.result;
      S.pendingResultAt = recvAt;
    }
    return true;
  }

  function byId(list) {
    const map = new Map();
    if (Array.isArray(list)) for (const item of list) map.set(item.id, item);
    return map;
  }

  function drawState(now, dt) {
    if (!S.snaps.length) return;
    const renderT = now - (S.offset || 0) - INTERP_DELAY_MS;
    while (S.snaps.length > 2 && S.snaps[1].t <= renderT) S.snaps.shift();
    let a = S.snaps[0];
    let b = S.snaps.length > 1 ? S.snaps[1] : a;
    if (renderT <= a.t) b = a;
    let k = b === a ? 1 : clamp((renderT - a.t) / (b.t - a.t), 0, 1);
    if (b.t - a.t > 500) { a = b; k = 1; }                   // long gap (tab was hidden / reconnect): no slow motion

    // Sounds and particles of everything that happened up to the drawn moment.
    while (S.events.length && S.events[0].t <= b.t) {
      const item = S.events.shift();
      handleEvent(item.ev, now, renderT - item.t > 1200);
    }
    if (S.applied !== b) { applyState(b, now); S.applied = b; }

    const rate = clamp(dt, 0, .05);
    for (const p of P) {
      const rb = b.byUid.get(p.uid);
      if (!rb) continue;
      const ra = a.byUid.get(p.uid) || rb;
      const mine = p === me;
      const jump = Math.abs(rb.x - ra.x) > TELEPORT_DISTANCE || Math.abs(rb.y - ra.y) > TELEPORT_DISTANCE || !!ra.dead !== !!rb.dead;
      if (p.hp <= 0) { p.vx = 0; p.vy = 0; if (!rb.dead) { p.x = rb.x; p.y = rb.y; } else { p.x = rb.x; p.y = rb.y; } }
      else if (jump) { p.x = rb.x; p.y = rb.y; p.vx = rb.vx; p.vy = rb.vy; }
      else { p.x = lerp(ra.x, rb.x, k); p.y = lerp(ra.y, rb.y, k); p.vx = lerp(ra.vx, rb.vx, k); p.vy = lerp(ra.vy, rb.vy, k); }
      if (!mine) p.aa = jump ? rb.aa : lerp(ra.aa, rb.aa, k);
      // Walk cycle and recoil are animated every frame so they stay smooth between snapshots.
      if (p.hp > 0 && p.vx && p.on && !p.lad) {
        const before = Math.floor(p.ph / 3.14);
        p.ph += rate * (p.pr ? 6 : p.cr ? 8 : 16);
        if (Math.floor(p.ph / 3.14) !== before && !p.cr && !p.pr) play('fs', p.x);
      }
      if (typeof RCW !== 'undefined') p.rc = Math.max(0, (p.rc || 0) - rate * 9);
    }

    const back = (b.t - renderT) / 1000;
    const oldBullets = byId(a.data.bullets);
    B = (b.data.bullets || []).map((row) => {
      const prev = oldBullets.get(row.id);
      if (prev && a !== b) return { id: row.id, x: lerp(prev.x, row.x, k), y: lerp(prev.y, row.y, k), vx: row.vx, vy: row.vy };
      return { id: row.id, x: row.x - row.vx * back, y: row.y - row.vy * back, vx: row.vx, vy: row.vy };
    });
    const oldGrenades = byId(a.data.grenades);
    GR = (b.data.grenades || []).map((row) => {
      const prev = oldGrenades.get(row.id) || row;
      return { id: row.id, x: lerp(prev.x, row.x, k), y: lerp(prev.y, row.y, k), vx: row.vx, vy: row.vy, t: lerp(prev.t, row.t, k) };
    });
    const oldLauncher = byId(a.data.launcher);
    LG = (b.data.launcher || []).map((row) => {
      const prev = oldLauncher.get(row.id) || row;
      return { id: row.id, x: lerp(prev.x, row.x, k), y: lerp(prev.y, row.y, k), vx: row.vx, vy: row.vy, t: row.t, age: 1, sm: 1, tr: Array.isArray(row.tr) ? row.tr : [] };
    });
  }

  // ---------------------------------------------------------------- controls
  function sendInput(now, dt) {
    const s = socket();
    const alive = !!me && me.hp > 0;
    const blocked = !alive || S.menuOpen || S.ended || (typeof E !== 'undefined' && !!E);
    const aimingGrenade = typeof KBA !== 'undefined' && !!KBA && typeof AIM !== 'undefined' && !!AIM;
    if (typeof AIM !== 'undefined' && AIM && (!alive || me.gn <= 0)) AIM = 0;
    if (aimingGrenade && typeof GA !== 'undefined') {
      // Keyboard grenade aiming: jump / crouch keys tilt the throw instead of moving.
      if (I.j) GA = Math.min(1.35, GA + 1.4 * dt);
      if (I.c) GA = Math.max(-.25, GA - 1.4 * dt);
    }
    const held = (key) => !blocked && !!I[key];
    const input = {
      l: held('l'), r: held('r'),
      j: held('j') && !aimingGrenade, f: held('f'), c: held('c') && !aimingGrenade,
      cu: held('cu'), cd: held('cd'),
    };
    if (alive && !blocked) {
      const move = (input.r ? 1 : 0) - (input.l ? 1 : 0);
      if (move && !me.al) me.dir = move;
    }
    const aim = me ? Math.round(clamp(me.aa || 0, -1.1, 1.1) * 1000) / 1000 : 0;
    const dir = me && me.dir === -1 ? -1 : 1;
    const aiming = !!(me && me.al && !blocked);
    if (!s) return;
    const key = `${+input.l}${+input.r}${+input.j}${+input.f}${+input.c}${+input.cu}${+input.cd}${+aiming}${dir}${aim}`;
    const since = now - S.lastInputAt;
    if (S.lastInputAt && since >= 0 && since < INPUT_MIN_INTERVAL_MS) return;
    if (key === S.lastInputKey && S.lastInputAt && since >= 0 && since < INPUT_HEARTBEAT_MS) return;
    S.lastInputKey = key;
    S.lastInputAt = now;
    S.inputSeq += 1;
    s.emit('game:input', { seq: S.inputSeq, ...input, aim, dir, aiming });
  }

  // Called by act() in index.html for swap / reload / pick / prone / grenade.
  function command(action, angle) {
    if (!S.active || S.ended || S.menuOpen) return;
    const s = socket();
    if (!s) return;
    const now = nowMs();
    if (S.lastActionAt && now - S.lastActionAt >= 0 && now - S.lastActionAt < ACTION_MIN_INTERVAL_MS) return;
    let payload = null;
    if (action === 'swap' || action === 'reload' || action === 'pick' || action === 'prone') payload = { action };
    else if (action === 'gren') {
      if (!me || me.gn <= 0) return;
      const power = typeof GPW === 'number' ? GPW : .9;
      payload = { action: 'grenade', angle: clamp(Number.isFinite(angle) ? angle : .7, -.25, 1.35), power: clamp(power, .5, 1.1) };
    }
    if (!payload) return;
    S.lastActionAt = now;
    S.actionSeq += 1;
    s.emit('game:action', { seq: S.actionSeq, ...payload });
  }

  // Called once per animation frame by the game loop while NET.on is set.
  function frame(now) {
    if (!S.active) return;
    const t = Number.isFinite(now) ? now : nowMs();
    const dt = S.lastFrameAt ? clamp((t - S.lastFrameAt) / 1000, 0, .05) : .016;
    S.lastFrameAt = t;
    if (!S.ended) {
      call(drawState, t, dt);
      call(sendInput, t, dt);
    }
    if (S.pendingResult && !S.ended && nowMs() - S.pendingResultAt > 700) finishOnlineMatch(S.pendingResult);
  }

  // ---------------------------------------------------------------- screens
  function showGameView() {
    setClass('onlineLobby', 'on', false);
    setClass('onlineWait', 'on', false);
    if (document.body && document.body.classList) document.body.classList.remove('online-active');
    setClass('menu', 'on', false);
    if (S.ended) {
      setClass('hud', 'on', false); setClass('pause', 'on', false); setClass('end', 'on', true);
      return;
    }
    if (typeof shown === 'function') call(shown, S.menuOpen ? 'pause' : 'game');
    setClass('end', 'on', false);
    setClass('pause', 'on', S.menuOpen);
    setClass('hud', 'on', true);
  }

  function resetWorld(match) {
    if (S.prevMode === null) S.prevMode = G.mode;
    G.mode = 0;                                   // online matches are always team battles
    MP = match.mapIndex;
    call(buildMap);
    if (typeof CITY !== 'undefined') CITY = null; // background layers are rebuilt for the new map
    S.crateById = new Map();
    if (Array.isArray(CR)) CR.forEach((q, index) => S.crateById.set(index, q));
    S.players = new Map();
    P = []; me = null; B = []; GR = []; LG = []; PT = []; KF = []; CS = []; EF = []; DT = [];
    IT = Array.isArray(IT0) ? IT0.map((i) => ({ x: i[0], y: i[1], t: i[2], on: 1, rs: 0 })) : [];
    RES = null;
    AIM = 0; paused = false; shake = 0;
    zeroControls();
    if (typeof cam !== 'undefined' && cam) cam.snap = 1;
    timeLeft = match.settings && Number.isFinite(match.settings.durationSeconds) ? match.settings.durationSeconds : 300;
    lastIc = ''; lastAm = '';
  }

  function startOnlineMatch(match, snapshot) {
    if (!match || !Number.isInteger(match.mapIndex)) return;
    const id = match.matchId || match.roomId || 'match';
    if (S.active && S.matchId === id) {
      // Same match announced again (room update, reconnect): keep playing.
      if (!S.ended) { showGameView(); if (snapshot) receiveOnlineSnapshot(snapshot); }
      return;
    }
    if (S.active) stopOnlineMatch();
    const now = nowMs();
    S.active = true; S.ended = false; S.matchId = id; S.match = match;
    S.myUid = window.toyBlastersPlayerId || null;
    S.snaps = []; S.offset = null; S.applied = null; S.events = []; S.lastEventId = 0;
    // Sequence numbers start from the clock so they keep increasing after a page reload.
    S.inputSeq = Date.now(); S.actionSeq = Date.now();
    S.lastInputAt = 0; S.lastInputKey = ''; S.lastActionAt = 0; S.lastFrameAt = 0;
    S.menuOpen = false; S.pendingResult = null; S.pendingResultAt = 0;
    resetWorld(match);
    NET.on = 1; NET.res = 0; NET.out = [];
    NET.frame = frame; NET.command = command;
    st = 'play';
    goT = now + 900;
    const big = el('big'); if (big) big.textContent = '';
    setNetStatus(S.connected ? '' : 'Reconnecting\u2026');
    showGameView();
    if (typeof FS === 'function') call(FS);
    play('go');
    if (snapshot) receiveOnlineSnapshot(snapshot);
  }

  function receiveOnlineSnapshot(snapshot) {
    if (!S.active || S.ended) return;
    call(pushSnapshot, snapshot);
  }

  function finishOnlineMatch(result) {
    if (!S.active || S.ended) return;
    S.ended = true; S.pendingResult = null; S.menuOpen = false;
    st = 'end';
    zeroControls();
    AIM = 0; paused = false;
    // Final numbers on the board come from the server result, not from local state.
    const rows = result && Array.isArray(result.rows) ? result.rows.map((row) => ({ ...row, me: row.uid === S.myUid })) : [];
    if (!rows.some((row) => row.me)) rows.push({ uid: S.myUid || 'me', name: (me && me.name) || 'You', team: me ? me.team : 0, k: 0, d: 0, as: 0, tk: 0, sc: 0, me: true });
    RES = { draw: !!(result && result.draw), w: result ? result.w : null, wn: '', mode: 0, a: result ? result.a | 0 : 0, b: result ? result.b | 0 : 0, rows };
    NET.res = 1;
    setNetStatus('');
    setClass('hud', 'on', false); setClass('pause', 'on', false); setClass('end', 'on', true);
    if (typeof showSB === 'function') call(showSB);
    if (result && result.forfeit) {
      const banner = el('ew');
      if (banner && typeof banner.innerHTML === 'string') banner.innerHTML += '<small>The other team left the match</small>';
    }
    const again = el('again');
    if (again) { if (S.againLabel === null) S.againLabel = again.textContent; again.textContent = 'Back to room \u2014 \u0628\u0627\u0632\u06af\u0634\u062a \u0628\u0647 \u0627\u062a\u0627\u0642'; }
  }

  function stopOnlineMatch() {
    if (!S.active) return;
    S.active = false; S.ended = false; S.matchId = null; S.match = null;
    S.snaps = []; S.events = []; S.applied = null; S.pendingResult = null; S.menuOpen = false;
    S.players = new Map(); S.crateById = new Map();
    NET.on = 0; NET.frame = null; NET.command = null; NET.res = 0;
    if (S.prevMode !== null) { G.mode = S.prevMode; S.prevMode = null; }
    st = 'menu';
    paused = false; AIM = 0;
    zeroControls();
    B = []; GR = []; LG = [];
    setNetStatus('');
    setClass('hud', 'on', false); setClass('end', 'on', false); setClass('pause', 'on', false);
    const again = el('again');
    if (again && S.againLabel !== null) { again.textContent = S.againLabel; S.againLabel = null; }
  }

  function setOnlineConnectionStatus(online) {
    S.connected = !!online;
    if (!S.active || S.ended) { setNetStatus(''); return; }
    if (S.connected) {
      // Fresh timeline after a reconnect; the server resends the current state.
      S.snaps = []; S.offset = null; S.applied = null; S.lastInputAt = 0; S.lastInputKey = '';
      setNetStatus('');
    } else setNetStatus('Reconnecting\u2026');
  }

  // ---------------------------------------------------------------- buttons
  // The offline handlers stay in charge whenever no online match is active.
  function wrapButton(id, online) {
    const button = el(id);
    if (!button) return;
    const offline = button.onclick;
    button.onclick = function onClick(event) {
      if (S.active) return online(event, offline, this);
      return typeof offline === 'function' ? offline.call(this, event) : undefined;
    };
  }
  wrapButton('again', () => { if (typeof window.returnToOnlineLobby === 'function') window.returnToOnlineLobby(); else stopOnlineMatch(); });
  wrapButton('emenu', () => { if (typeof window.leaveOnlineRoom === 'function') window.leaveOnlineRoom(); else stopOnlineMatch(); });
  wrapButton('quit', () => { paused = false; if (typeof window.leaveOnlineRoom === 'function') window.leaveOnlineRoom(); else stopOnlineMatch(); });
  // An online match cannot be frozen: the pause button only opens the menu and releases the controls.
  wrapButton('pz', () => { if (S.ended) return; S.menuOpen = true; zeroControls(); showGameView(); });
  wrapButton('resume', (event, offline, button) => { S.menuOpen = false; paused = false; if (typeof offline === 'function') offline.call(button, event); showGameView(); });

  window.startOnlineMatch = startOnlineMatch;
  window.receiveOnlineSnapshot = receiveOnlineSnapshot;
  window.finishOnlineMatch = finishOnlineMatch;
  window.stopOnlineMatch = stopOnlineMatch;
  window.isOnlineMatchRunning = () => S.active && !S.ended;
  window.setOnlineConnectionStatus = setOnlineConnectionStatus;
})();
