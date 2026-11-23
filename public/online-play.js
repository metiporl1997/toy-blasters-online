'use strict';

(() => {
  const online = {
    match: null,
    matchId: null,
    history: [],
    inputSeq: 0,
    actionSeq: 0,
    lastInputAt: 0,
    lastEventId: 0,
    ended: false,
    againLabel: null,
    previousAgain: null,
    previousMenu: null,
    previousQuit: null,
  };
  const INTERPOLATION_MS = 90;
  const INPUT_INTERVAL_MS = 50;

  function now() { return performance.now(); }
  function socket() { return window.toyBlastersSocket || null; }
  function showGame() {
    document.body.classList.add('online-active');
    if (typeof shown === 'function') shown('game');
    $('hud').classList.add('on');
    $('big').textContent = '';
  }
  function resetVisualState() {
    B = []; GR = []; LG = []; PT = []; KF = []; CS = []; EF = []; DT = [];
    RES = null; E = 0; paused = false; AIM = 0;
    I.l = I.r = I.j = I.f = I.c = I.cu = I.cd = 0;
    cam.snap = 1; cam.x = 0; cam.y = 0; cam.ld = 0; shake = 0;
    lastIc = ''; lastAm = '';
  }
  function initializeMatch(match) {
    online.match = match;
    online.matchId = match.matchId || match.roomId;
    online.history = [];
    online.inputSeq = 0;
    online.actionSeq = 0;
    online.lastInputAt = 0;
    online.lastEventId = 0;
    online.ended = false;
    NET.on = 1;
    NET.seq = 0;
    NET.res = 0;
    G.mode = 0;
    G.map = match.mapIndex;
    MP = match.mapIndex;
    buildMap();
    CR.forEach((q, index) => { q.id = index; });
    SOLID = PL.concat(CR);
    IT = IT0.map((item) => ({ x: item[0], y: item[1], t: item[2], on: true, rs: 0 }));
    P = [];
    me = null;
    timeLeft = 300;
    st = 'play';
    goT = 0;
    lastCd = 0;
    resetVisualState();
    $('again').hidden = true;
    $('pz').hidden = true;
    showGame();
    NET.command = sendAction;
    NET.frame = frame;
    NET.final = (result) => window.finishOnlineMatch(result);
  }
  function startOnlineMatch(match, initialState) {
    if (!match || typeof match.roomId !== 'string' || !match.settings || !match.settings.teams) return;
    const sameMatch = online.matchId === (match.matchId || match.roomId);
    if (sameMatch && online.ended) {
      if (initialState && initialState.result) window.finishOnlineMatch(initialState.result);
      return;
    }
    if (!sameMatch) initializeMatch(match);
    else {
      online.match = match;
      NET.on = 1;
      showGame();
    }
    if (initialState) receiveSnapshot(initialState);
  }

  function receiveSnapshot(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.players) || !Number.isInteger(snapshot.mapIndex)) return;
    if (online.match && snapshot.mapIndex !== online.match.mapIndex) return;
    const received = now();
    online.history.push({ received, data: snapshot });
    if (online.history.length > 10) online.history.splice(0, online.history.length - 10);
    if (snapshot.status === 'ended' && snapshot.result) window.finishOnlineMatch(snapshot.result);
  }

  function sendInput(time) {
    const s = socket();
    if (!s || !s.connected || time - online.lastInputAt < INPUT_INTERVAL_MS) return;
    const local = (typeof me !== 'undefined' && me) || null;
    online.lastInputAt = time;
    online.inputSeq += 1;
    s.emit('game:input', {
      seq: online.inputSeq,
      l: !!I.l, r: !!I.r, j: !!I.j, f: !!I.f, c: !!I.c,
      cu: !!I.cu, cd: !!I.cd,
      aim: local && Number.isFinite(local.aa) ? Math.max(-1.1, Math.min(1.1, local.aa)) : 0,
      dir: local && local.dir === -1 ? -1 : 1,
      aiming: !!(local && local.al),
    });
  }

  function sendAction(action, angle) {
    const s = socket();
    if (!s || !s.connected || !online.matchId) return;
    const map = { swap: 'swap', reload: 'reload', pick: 'pick', prone: 'prone', gren: 'grenade' };
    const safeAction = map[action];
    if (!safeAction) return;
    online.actionSeq += 1;
    const payload = { seq: online.actionSeq, action: safeAction };
    if (safeAction === 'grenade') {
      payload.angle = Number.isFinite(angle) ? Math.max(-.25, Math.min(1.35, angle)) : .7;
      payload.power = Number.isFinite(GPW) ? Math.max(.5, Math.min(1.1, GPW)) : .9;
    }
    s.emit('game:action', payload);
  }

  function interpolatePlayer(before, after, alpha, time) {
    const source = after || before;
    const mix = (key) => {
      const a = before && Number.isFinite(before[key]) ? before[key] : source[key];
      const b = after && Number.isFinite(after[key]) ? after[key] : a;
      return a + (b - a) * alpha;
    };
    const player = {
      ...source,
      x: mix('x'), y: mix('y'), vx: mix('vx'), vy: mix('vy'), ph: mix('ph'), aa: mix('aa'),
      bot: false, uid: source.uid, name: source.name, col: UNI[source.id % UNI.length],
      in: { l: 0, r: 0, j: 0, f: 0, c: 0 }, net: 1,
      inv: time + (source.invMs || 0),
      rl: source.reloadMs > 0 ? time + source.reloadMs : 0,
      fl: source.flashMs > 0 ? time + source.flashMs : 0,
      gcd: time + (source.grenadeCooldownMs || 0),
      dead: source.dead ? time + (source.respawnMs || 0) : 0,
      ht: time - (source.hitAgoMs || 9999), hf: source.hf || 1, dd: source.dd || 1,
      g: Array.isArray(source.g) ? source.g.map((item) => ({ ...item })) : [{ t: 'pistol', m: 12, r: 48 }],
    };
    return player;
  }

  function selectSnapshots(target) {
    const history = online.history;
    if (history.length === 1) return [history[0], history[0], 0];
    if (target <= history[0].received) return [history[0], history[0], 0];
    for (let i = 1; i < history.length; i += 1) {
      const next = history[i];
      if (next.received >= target) {
        const previous = history[i - 1];
        const alpha = (target - previous.received) / Math.max(1, next.received - previous.received);
        return [previous, next, Math.max(0, Math.min(1, alpha))];
      }
    }
    const last = history[history.length - 1];
    return [last, last, 0];
  }

  function applyVisualState(previous, next, alpha, time) {
    const nextById = new Map(next.data.players.map((p) => [p.uid, p]));
    const previousById = new Map(previous.data.players.map((p) => [p.uid, p]));
    const ids = new Set([...previousById.keys(), ...nextById.keys()]);
    const players = [];
    for (const id of ids) {
      const a = previousById.get(id);
      const b = nextById.get(id);
      const source = b || a;
      if (!source || !source.connected) continue;
      players.push(interpolatePlayer(a || b, b || a, alpha, time));
    }
    P = players;
    const localId = window.toyBlastersPlayerId;
    me = P.find((p) => p.uid === localId) || null;
    if (!me) return;
    const data = next.data;
    timeLeft = data.timeLeft;
    B = data.bullets.map((b) => ({ ...b, l: 1, o: null }));
    GR = data.grenades.map((g) => ({ ...g, o: null }));
    LG = data.launcher.map((g) => ({ ...g, o: null }));
    IT = data.items.map((item) => ({ ...item, rs: 0 }));
    const oldCrates = new Map(CR.map((q, index) => [q.id === undefined ? index : q.id, q]));
    CR = data.crates.map((item) => {
      const q = oldCrates.get(item.id) || [...item.box, item.hp, item.type];
      q[4] = item.hp;
      q[5] = item.type;
      q.id = item.id;
      return q;
    });
    SOLID = PL.concat(CR);
    if (next !== previous && alpha > 0) {
      const ahead = Math.min(0.035, Math.max(0, (time - next.received) / 1000));
      for (const player of P) {
        if (player.uid === localId) {
          player.x += player.vx * ahead;
          player.y += player.vy * ahead;
        }
      }
    }
    if (Array.isArray(data.events)) processEvents(data.events);
  }

  function processEvents(events) {
    for (const event of events) {
      if (!event || !Number.isInteger(event.id) || event.id <= online.lastEventId) continue;
      online.lastEventId = event.id;
      const player = event.uid ? P.find((p) => p.uid === event.uid) : null;
      if (event.type === 'shot') {
        sfx(event.weapon, event.x);
        if (player) ejc(player, event.weapon);
      } else if (event.type === 'impact') {
        const kind = ['m', 'c', 'w', 'g'].includes(event.kind) ? event.kind : 'g';
        imp({ x: event.x, y: event.y, vx: event.vx || 0, vy: event.vy || 0 }, kind);
      } else if (event.type === 'explosion') {
        if (event.kind !== 2) sfx('x', event.x);
        expl(event.x, event.y, event.kind === 2 ? 1 : 0);
      } else if (event.type === 'crateBreak') {
        if (event.barrel) sfx('bx', event.x); else sfx('ri', event.x);
        boom(event.x, event.y, 22, '#8a6a3a', 230, .8);
      } else if (event.type === 'pickup') {
        sfx('pk', player ? player.x : event.x);
      } else if (event.type === 'reload') {
        sfx('rl', player ? player.x : null, event.weapon);
      } else if (event.type === 'grenadeThrow') {
        sfx('pn', player ? player.x : null);
      } else if (event.type === 'swap' || event.type === 'prone') {
        sfx('sw', player ? player.x : null);
      } else if (event.type === 'jump') {
        sfx('j', player ? player.x : null);
      } else if (event.type === 'damage') {
        if (player) {
          sfx('h', player.x);
          boom(player.x, player.y - (player.pr ? 12 : 34) * K, 8, '#8a1010', 170, .5);
        }
      } else if (event.type === 'death') {
        const victim = P.find((p) => p.uid === event.uid);
        const killer = P.find((p) => p.uid === event.killer);
        if (victim) KF.unshift([`${kn(killer)} ☠ ${kn(victim)}`, performance.now() + 4000]);
        KF.length = Math.min(KF.length, 4);
      } else if (event.type === 'respawn') {
        if (player) sfx('go', player.x);
      }
    }
  }

  function frame(time) {
    sendInput(time);
    if (!online.history.length) return;
    const target = time - INTERPOLATION_MS;
    const [previous, next, alpha] = selectSnapshots(target);
    applyVisualState(previous, next, alpha, time);
  }

  function finishOnlineMatch(result) {
    if (!result || !Array.isArray(result.rows) || online.ended) return;
    online.ended = true;
    NET.res = 1;
    NET.on = 0;
    result.rows.forEach((row) => { row.me = row.uid === window.toyBlastersPlayerId; });
    RES = result;
    st = 'end';
    paused = false;
    I.l = I.r = I.j = I.f = I.c = I.cu = I.cd = 0;
    $('hud').classList.remove('on');
    if (online.againLabel === null) online.againLabel = $('again').textContent;
    $('again').textContent = '⟲ Back to room — بازگشت به اتاق';
    $('again').hidden = false;
    $('pz').hidden = true;
    $('end').classList.add('on');
    $('menu').classList.remove('on');
    $('onlineLobby').classList.remove('on');
    showSB();
  }

  function setOnlineConnectionStatus(connected) {
    const badge = $('netStatus');
    if (!badge) return;
    if (connected || !online.matchId) {
      badge.textContent = '';
      badge.classList.remove('on');
      return;
    }
    badge.textContent = 'Connection lost · reconnecting';
    badge.classList.add('on');
  }

  function stopOnlineMatch() {
    if (NET.on) {
      NET.on = 0;
      NET.res = 1;
    }
    online.match = null;
    online.matchId = null;
    online.history = [];
    online.ended = false;
    if (online.againLabel !== null) { $('again').textContent = online.againLabel; online.againLabel = null; }
    $('again').hidden = false;
    $('pz').hidden = false;
    $('netStatus').textContent = '';
    $('netStatus').classList.remove('on');
    document.body.classList.remove('online-active');
  }

  const againButton = $('again');
  const menuButton = $('emenu');
  const quitButton = $('quit');
  online.previousAgain = againButton.onclick;
  online.previousMenu = menuButton.onclick;
  online.previousQuit = quitButton.onclick;
  againButton.onclick = () => {
    if (online.matchId && online.ended && typeof window.returnToOnlineLobby === 'function') window.returnToOnlineLobby();
    else if (online.matchId && typeof window.leaveOnlineRoom === 'function') window.leaveOnlineRoom();
    else if (typeof online.previousAgain === 'function') online.previousAgain();
  };
  menuButton.onclick = () => {
    if (online.matchId && typeof window.leaveOnlineRoom === 'function') window.leaveOnlineRoom();
    else if (typeof online.previousMenu === 'function') online.previousMenu();
  };
  quitButton.onclick = () => {
    if (online.matchId && typeof window.leaveOnlineRoom === 'function') window.leaveOnlineRoom();
    else if (typeof online.previousQuit === 'function') online.previousQuit();
  };
  $('pz').addEventListener('click', (event) => {
    if (NET.on) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);

  window.startOnlineMatch = startOnlineMatch;
  window.receiveOnlineSnapshot = receiveSnapshot;
  window.finishOnlineMatch = finishOnlineMatch;
  window.stopOnlineMatch = stopOnlineMatch;
  window.isOnlineMatchRunning = () => !!online.matchId && !online.ended;
  window.setOnlineConnectionStatus = setOnlineConnectionStatus;
})();
