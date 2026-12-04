'use strict';

const K = 1.35;
const MW_DEFAULT = 4800;
const MW_FACTORY = 10800; // map 0 (Factory Warzone) has its own width; other maps keep 4800
const GY = 1100;
const GRAV = 2200;
const GSP = 860;
const MAP_NAMES = ['Factory Warzone', 'Military Base', 'Desert', 'Warehouse'];
const WP = {
  pistol: { d: 22, r: 350, m: 12, s: 1000, p: 1, sp: .02, rs: 48, L: 24 },
  ak: { d: 14, r: 110, m: 30, s: 1100, p: 1, sp: .05, rs: 90, L: 54 },
  m4: { d: 12, r: 85, m: 30, s: 1250, p: 1, sp: .03, rs: 90, L: 50 },
  shotgun: { d: 11, r: 800, m: 6, s: 900, p: 7, sp: .14, rs: 24, L: 58 },
  sniper: { d: 85, r: 1300, m: 5, s: 2200, p: 1, sp: 0, rs: 15, L: 72 },
  mg: { d: 10, r: 75, m: 60, s: 1100, p: 1, sp: .08, rs: 120, L: 56 },
  dual: { d: 13, r: 100, m: 24, s: 1000, p: 1, sp: .045, rs: 96, L: 26 },
  gl: { d: 0, r: 850, m: 5, s: 760, p: 0, sp: 0, rs: 15, L: 52 },
};
const FIRE_DELAY = { pistol: 45, ak: 60, m4: 55, shotgun: 95, sniper: 115, mg: 50, dual: 45, gl: 110 };
const RECOIL = { pistol: .55, ak: 1, m4: .7, shotgun: 1.9, sniper: 2.3, mg: .85, dual: .6, gl: 2.4 };
const RELOAD = { dual: 1900, gl: 2800, pistol: 1350, ak: 1950, m4: 1750, shotgun: 1850, sniper: 2200, mg: 3000 };
const RADIUS = { pistol: 45, ak: 60, m4: 55, shotgun: 95, sniper: 115, mg: 50, dual: 45, gl: 110 };

// ---- Muzzle geometry (must stay identical to mz()/soldierPose() in public/index.html) ----
// The soldier atlas is drawn in 256px cells at SOLDIER_RENDER_SCALE world-units-per-cell (in K units).
// Every number below describes where the *drawn* weapon sits, so bullets leave from the visible barrel.
const CELL = .275;                                   // SOLDIER_RENDER_SCALE
const AIM_FOLLOW = .55;                              // share of the aim angle taken by the torso (rest = arms/weapon)
const SP_SY = [184, 178, 182, 186, 186, 182, 176, 170, 188, 188];
const SP_HX = [106, 103, 90, 81, 75, 73, 97, 97, 114, 81];
const GRIP_STAND = [106, 171];                       // grip on the idle frame
const GRIP_CROUCH = [82, 203];                       // grip on crouch frame 8
const GRIP_PRONE = [150, 236];                       // grip on prone frame 10
const REACH = { pistol: 60, dual: 66, ak: 132, m4: 132, shotgun: 138, sniper: 150, mg: 138, gl: 124 };
// y of the drawn barrel axis in weapon-model units (negative = above the grip origin)
const BARREL_Y = { pistol: -6.3, dual: -6.5, ak: -6, m4: -6.5, shotgun: -6.5, sniper: -7, mg: -7.5, gl: -7 };
const RUN_DX = (SP_HX[2] + SP_HX[3] + SP_HX[4] + SP_HX[5]) / 4 - SP_HX[0];
const RUN_DY = (SP_SY[2] + SP_SY[3] + SP_SY[4] + SP_SY[5]) / 4 - SP_SY[0];
const TEAM_SCORE = { kill: 100, assist: 50, teamkill: -100 };
const ASSIST_DAMAGE = 15;
const round = (n) => Math.round(n * 100) / 100;

function buildMap(mapIndex) {
  const MW = mapIndex === 0 ? MW_FACTORY : MW_DEFAULT;
  let NB = Infinity;
  const PL = [[0, GY, MW, 100]];
  const CR = [];
  const IT0 = [];
  const SP = [];
  const LDR = [];
  const H = (h) => GY - h;
  const fm = (x, h, w) => PL.push([x, H(h), w, 20], [MW - x - w, H(h), w, 20]);
  const f1 = (x, h, w) => PL.push([x, H(h), w, 20]);
  const cm = (x, h, w, t, d, ty) => CR.push([x, H(h) - t, w, t, d || null, ty || 0], [MW - x - w, H(h) - t, w, t, d || null, ty || 0]);
  const c1 = (x, h, w, t, d, ty) => CR.push([x, H(h) - t, w, t, d || null, ty || 0]);
  const lm = (x, h0, h1) => LDR.push([x, H(h1), H(h0)], [MW - x, H(h1), H(h0)]);
  const tw = (x, n) => { for (let k = 1; k <= n; k += 1) fm(x + (k % 2 ? 0 : 80), 110 * k, k === n ? 190 : 120); };
  const dn = (x, n, w) => { for (let k = 0; k < n; k += 1) cm(x + k * 60, 0, w - k * 120, 28 * (k + 1)); };
  if (mapIndex === 0) {
    const C=(MW-4800)/2,FX=(x,w)=>4240-x-w;
    fm(40,110,560);
    fm(760,110,500);
    fm(1500,110,400);
    f1(2150+C,110,500);
    fm(300,220,540);
    fm(980,220,520);
    fm(1700,220,400);
    f1(2200+C,220,400);
    fm(100,330,350);
    fm(840,330,420);
    fm(1560,330,400);
    f1(2250+C,330,300);
    fm(700,440,300);
    fm(1500,440,400);
    NB=PL.length;
    cm(660,0,34,50,90,'u');
    cm(700,0,34,50,90,'u');
    cm(1300,0,34,50,60,'b');
    cm(1350,0,80,30,0,'s');
    cm(1440,0,50,44,120,'g');
    cm(1960,0,64,64,150);
    cm(2024,0,64,64,150);
    cm(1992,64,64,46,150);
    cm(48,110,56,44,120,'g');
    cm(170,110,56,56,150);
    cm(226,110,56,56,150);
    cm(860,110,34,50,90,'u');
    cm(900,110,60,60,150);
    cm(1520,110,56,56,150);
    cm(1590,110,70,44,120,'g');
    cm(2160+C,110,34,50,90,'u');
    cm(600,220,56,56,150);
    cm(656,220,56,56,150);
    cm(760,220,60,50,120,'g');
    cm(1290,220,56,56,150);
    cm(1350,220,70,44,120,'g');
    cm(1420,220,56,56,150);
    cm(1970,220,56,56,150);
    cm(2050,220,34,50,90,'u');
    cm(2205+C,220,34,50,60,'b');
    cm(200,330,56,56,150);
    cm(400,330,34,50,60,'b');
    cm(1020,330,56,56,150);
    cm(1130,330,60,40,120,'g');
    cm(1900,330,34,50,90,'u');
    cm(720,440,50,44,120,'g');
    cm(1520,440,56,56,150);
    lm(130,0,330);
    lm(560,0,220);
    lm(1240,0,330);
    lm(1860,0,330);
    lm(960,330,440);
    lm(1640,330,440);
    lm(2290+C,0,330);
    [[40,110,560],[760,110,500],[1500,110,400],[300,220,540],[980,220,520],[1700,220,400],[100,330,350],[840,330,420],[1560,330,400],[700,440,300],[1500,440,400]].forEach(a=>fm(FX(a[0],a[2]),a[1],a[2]));
    [[660,0,34,50,90,'u'],[700,0,34,50,90,'u'],[1300,0,34,50,60,'b'],[1350,0,80,30,0,'s'],[1440,0,50,44,120,'g'],[1960,0,64,64,150],[2024,0,64,64,150],[1992,64,64,46,150],[48,110,56,44,120,'g'],[170,110,56,56,150],[226,110,56,56,150],[860,110,34,50,90,'u'],[900,110,60,60,150],[1520,110,56,56,150],[1590,110,70,44,120,'g'],[600,220,56,56,150],[656,220,56,56,150],[760,220,60,50,120,'g'],[1290,220,56,56,150],[1350,220,70,44,120,'g'],[1420,220,56,56,150],[1970,220,56,56,150],[2050,220,34,50,90,'u'],[200,330,56,56,150],[400,330,34,50,60,'b'],[1020,330,56,56,150],[1130,330,60,40,120,'g'],[1900,330,34,50,90,'u'],[720,440,50,44,120,'g'],[1520,440,56,56,150]].forEach(a=>cm(FX(a[0],a[2]),a[1],a[2],a[3],a[4],a[5]));
    [[130,0,330],[560,0,220],[1240,0,330],[1860,0,330],[960,330,440],[1640,330,440]].forEach(a=>lm(4240-a[0],a[1],a[2]));
    fm(4260,110,440);
    fm(4620,220,460);
    lm(4660,0,220);
    cm(4780,0,64,64,150);
    cm(4844,0,64,64,150)
  } else if (mapIndex === 1) {
    cm(300, 0, 30, 90); fm(300, 100, 250); cm(420, 0, 50, 45, 120); tw(850, 5); fm(1300, 110, 520); fm(1300, 220, 360); fm(1300, 330, 200); cm(1900, 0, 90, 64, 150); cm(2020, 0, 70, 32, 150); f1(2250, 110, 300); c1(2380, 110, 40, 40, 120); cm(1150, 0, 130, 64, 0, 'k'); cm(1700, 0, 34, 50, 60, 'b'); cm(2150, 0, 60, 56, 0, 'c'); lm(1340, 0, 330);
  } else if (mapIndex === 2) {
    dn(150, 4, 500); dn(1000, 3, 420); fm(1500, 110, 260); fm(1500, 220, 160); cm(1560, 110, 50, 50, 120); cm(800, 0, 80, 40, 150); cm(1850, 0, 70, 32, 150); c1(2100, 0, 600, 28); c1(2200, 0, 400, 56); c1(2300, 0, 200, 84); cm(1640, 0, 120, 56, 0, 'v'); cm(700, 0, 34, 50, 60, 'b'); lm(1540, 0, 220);
  } else {
    for (let k = 1; k <= 4; k += 1) fm(250, 110 * k, 180);
    fm(600, 110, 800); fm(700, 220, 600); cm(1500, 0, 150, 60, 0, 'k'); cm(1500, 60, 150, 60, 0, 'k'); cm(1750, 0, 150, 60, 0, 'k'); cm(1000, 0, 60, 50, 150); f1(2250, 220, 300); c1(2350, 220, 50, 50, 120); cm(450, 0, 34, 50, 60, 'b'); lm(750, 0, 220);
  }
  const sy = (x) => { let y = GY; for (const q of CR) if (x > q[0] && x < q[0] + q[2] && q[1] < y) y = q[1]; return y; };
  const lp = PL.slice(0, NB).filter((q) => q[1] < GY && q[0] + q[2] / 2 < MW / 2 - 60).sort((a, b) => a[1] - b[1]);
  const types = ['ak', 'med', 'dual', 'shotgun', 'm4', 'gl', 'mg', 'ammo'];
  lp.forEach((q, i) => { const x = q[0] + q[2] / 2; const t = i === 0 ? 'sniper' : types[i % 8]; IT0.push([x, q[1], t], [MW - x, q[1], t]); });
  [[600, 'med'], [1150, 'ammo'], [1750, 'mg']].forEach(([x, t]) => IT0.push([x, sy(x), t], [MW - x, sy(MW - x), t]));
  IT0.push([MW / 2, sy(MW / 2), 'med']);
  [150, 330, 1250].forEach((x) => SP.push([x, sy(x) - 2], [MW - x, sy(MW - x) - 2]));
  lp.slice(0, 2).forEach((q) => SP.push([q[0] + q[2] / 2, q[1] - 2], [MW - q[0] - q[2] / 2, q[1] - 2]));
  CR.forEach((q, i) => { q.id = i; });
  return { PL, CR, SOLID: PL.concat(CR), IT0, SP, LDR, MW };
}

class GameSimulation {
  constructor({ mapIndex, players, teamASize, teamBSize, startedAt = Date.now(), random = Math.random }) {
    if (!Number.isInteger(mapIndex) || mapIndex < 0 || mapIndex >= MAP_NAMES.length) throw new Error('Invalid map');
    if (!Array.isArray(players) || players.length < 2) throw new Error('At least two real players are required');
    this.mapIndex = mapIndex;
    this.teamASize = teamASize;
    this.teamBSize = teamBSize;
    this.random = random;
    this.now = startedAt;
    this.timeLeft = 300;
    this.status = 'running';
    this.result = null;
    this.events = [];
    this.eventSeq = 0;
    this.nextProjectileId = 1;
    this.map = buildMap(mapIndex);
    this.MW = this.map.MW;
    this.P = players.map((row, id) => this.makePlayer(row, id));
    this.B = [];
    this.GR = [];
    this.LG = [];
    this.IT = this.map.IT0.map(([x, y, t]) => ({ x, y, t, on: true, respawnAt: 0 }));
    for (const player of this.P) this.spawn(player);
  }

  makePlayer(row, id) {
    return {
      id, uid: row.uid, name: row.name, team: row.team === 'B' || row.team === 1 ? 1 : 0,
      connected: true, x: 0, y: 0, vx: 0, vy: 0, hp: 100, k: 0, d: 0, as: 0, tk: 0, sc: 0, ks: 0,
      g: [{ t: 'pistol', m: 12, r: 48 }], c: 0, rl: 0, fire: 0, gn: 2, gcd: 0,
      cr: false, on: false, dir: 1, inv: 0, rt: 0, ph: 0, aa: 0, al: 0, pr: false, lad: 0, rc: 0,
      dmgBy: Object.create(null), input: { l: 0, r: 0, j: 0, f: 0, c: 0, cu: 0, cd: 0, aiming: 0 },
      actions: [], lastSeq: -1, nextRespawn: 0, fl: 0, th: 0, ht: 0, hf: 1, dd: 1,
    };
  }

  emit(type, data = {}) {
    this.events.push({ id: ++this.eventSeq, type, ...data });
    if (this.events.length > 200) this.events.splice(0, this.events.length - 200);
  }

  setInput(uid, input, seq) {
    const p = this.P.find((item) => item.uid === uid && item.connected);
    if (!p || seq <= p.lastSeq || this.status !== 'running') return false;
    p.lastSeq = seq;
    p.input = input;
    if (Number.isFinite(input.aim)) p.aa = Math.max(-1.1, Math.min(1.1, input.aim));
    if (input.dir === -1 || input.dir === 1) p.dir = input.dir;
    p.al = input.aiming ? 1 : 0;
    return true;
  }

  queueAction(uid, action, args = {}) {
    const p = this.P.find((item) => item.uid === uid && item.connected);
    if (!p || this.status !== 'running') return false;
    p.actions.push({ action, ...args });
    if (p.actions.length > 8) p.actions.shift();
    return true;
  }

  disconnect(uid) {
    const p = this.P.find((item) => item.uid === uid);
    if (!p) return;
    p.connected = false;
    p.input = { l: 0, r: 0, j: 0, f: 0, c: 0, cu: 0, cd: 0, aiming: 0 };
    p.actions.length = 0;
    this.emit('disconnect', { uid: p.uid });
  }

  reconnect(uid) {
    const p = this.P.find((item) => item.uid === uid);
    if (!p) return;
    p.connected = true;
    p.lastSeq = -1;
    if (this.status === 'running') {
      p.hp = 100;
      p.dmgBy = Object.create(null);
      this.spawn(p);
      this.emit('respawn', { uid: p.uid, x: p.x, y: p.y, reconnect: true });
    }
  }

  spawn(p) {
    const enemies = this.P.filter((q) => q !== p && q.connected && q.hp > 0 && q.team !== p.team);
    const choices = this.map.SP.map((s) => {
      let d = 9999;
      for (const q of this.P) if (q !== p && q.connected && q.hp > 0 && Math.abs(q.x - s[0]) < 160 && Math.abs(q.y - s[1]) < 150) d = 0;
      if (d) for (const q of enemies) {
        let e = Math.hypot(q.x - s[0], (q.y - s[1]) * 1.5);
        if (e < 1100 && this.los({ x: s[0], y: s[1] }, q)) e *= .35;
        d = Math.min(d, e);
      }
      return { s, d };
    }).sort((a, b) => b.d - a.d);
    const pick = choices[Math.floor(this.random() * Math.min(2, choices.length))]?.s || [150 + p.id * 60, GY - 2];
    Object.assign(p, {
      x: pick[0], y: pick[1], vx: 0, vy: 0, hp: 100, g: [{ t: 'pistol', m: 12, r: 48 }], c: 0, rl: 0,
      fire: 0, gn: 2, gcd: 0, cr: false, on: false, dir: pick[0] < this.MW / 2 ? 1 : -1,
      inv: this.now + 1500, rt: 0, ph: 0, aa: 0, al: 0, pr: false, th: 0, lad: 0, rc: 0,
      nextRespawn: 0, fl: 0, ht: 0, hf: 1, dd: 1, input: { l: 0, r: 0, j: 0, f: 0, c: 0, cu: 0, cd: 0, aiming: 0 },
    });
  }

  applyAction(p, item) {
    if (p.hp <= 0 || !p.connected) return;
    const now = this.now;
    if (item.action === 'swap' && p.g.length > 1) { p.c = (p.c + 1) % p.g.length; p.rl = 0; this.emit('swap', { uid: p.uid, weapon: p.g[p.c].t }); }
    else if (item.action === 'reload') this.reload(p);
    else if (item.action === 'prone') { if (p.on) { p.pr = !p.pr; this.emit('prone', { uid: p.uid, prone: p.pr }); } }
    else if (item.action === 'pick') this.pickup(p);
    else if (item.action === 'grenade') this.throwGrenade(p, item.angle, item.power);
    p.th = now + 280;
  }

  reload(p) {
    const g = p.g[p.c];
    if (!g || p.rl > this.now || g.m >= WP[g.t].m || g.r <= 0) return;
    p.rl = this.now + RELOAD[g.t];
    this.emit('reload', { uid: p.uid, weapon: g.t });
  }

  pickup(p) {
    let best = null;
    let bestDistance = 70;
    for (const item of this.IT) {
      if (!item.on) continue;
      const d = Math.hypot(item.x - p.x, item.y - p.y);
      if (d < bestDistance) { bestDistance = d; best = item; }
    }
    if (!best) return;
    best.on = false;
    best.respawnAt = this.now + 15_000;
    if (best.t === 'med') p.hp = Math.min(100, p.hp + 50);
    else if (best.t === 'ammo') { p.g.forEach((g) => { g.r += WP[g.t].m * 2; }); p.gn = Math.min(4, p.gn + 1); }
    else {
      const existing = p.g.find((g) => g.t === best.t);
      if (existing) existing.r += WP[existing.t].rs / 2;
      else {
        const weapon = { t: best.t, m: WP[best.t].m, r: WP[best.t].rs };
        if (p.g.length < 3) { p.g.push(weapon); p.c = p.g.length - 1; }
        else p.g[p.c] = weapon;
        p.rl = 0;
      }
    }
    this.emit('pickup', { uid: p.uid, item: best.t, x: best.x, y: best.y });
  }

  throwGrenade(p, angle, power) {
    if (p.gn <= 0 || this.now <= p.gcd) return;
    p.gn -= 1;
    p.gcd = this.now + 600;
    const a = Number.isFinite(angle) ? Math.max(-.25, Math.min(1.35, angle)) : .7;
    const pw = Number.isFinite(power) ? Math.max(.5, Math.min(1.1, power)) : .9;
    this.GR.push({ id: this.nextProjectileId++, x: p.x + p.dir * 20 * K, y: p.y - (p.pr ? 16 : 45) * K, vx: p.dir * Math.cos(a) * GSP * pw + p.vx * .3, vy: -Math.sin(a) * GSP * pw, t: 1.8, o: p.uid });
    this.emit('grenadeThrow', { uid: p.uid });
  }

  // World-space muzzle of the drawn weapon: [x, y, barrelAngle]. Same pose maths as the renderer
  // (grip -> arm rotation about the grip -> torso rotation about the pivot), for any stance and aim angle.
  muzzle(p, weapon) {
    const aim = Math.max(-1.1, Math.min(1.1, p.aa || 0));
    const va = -aim;
    let grip = GRIP_STAND; let pivot = [SP_HX[0], SP_SY[0]]; let dx = 0; let dy = 0; let share = AIM_FOLLOW;
    if (p.pr) { grip = GRIP_PRONE; share = 0; }                       // prone: only the weapon/arms rotate
    else if (!p.on) { const n = (Number(p.vy) || 0) < 0 ? 6 : 7; dx = SP_HX[n] - SP_HX[0]; dy = SP_SY[n] - SP_SY[0]; }
    else if (p.cr) { grip = GRIP_CROUCH; pivot = [SP_HX[8], SP_SY[8]]; }
    else if (Math.abs(p.vx) > 4) { dx = RUN_DX; dy = RUN_DY; }
    const ws = REACH[weapon] / WP[weapon].L;
    const far = weapon === 'dual' && p.da;
    const ox = grip[0] + dx; const oy = grip[1] + dy;
    let mx = ox + ws * (WP[weapon].L + (far ? 9 : 0));
    let my = oy + ws * (BARREL_Y[weapon] + (far ? 6 : 0));
    const arm = va * (1 - share); const torso = va * share;
    if (arm) { const rx = mx - ox; const ry = my - oy; const c = Math.cos(arm); const s = Math.sin(arm); mx = ox + rx * c - ry * s; my = oy + rx * s + ry * c; }
    if (torso) { const qx = pivot[0] + dx; const qy = pivot[1] + dy; const rx = mx - qx; const ry = my - qy; const c = Math.cos(torso); const s = Math.sin(torso); mx = qx + rx * c - ry * s; my = qy + rx * s + ry * c; }
    return [
      p.x + p.dir * (mx - 128) * CELL * K,
      Math.min(p.y - 1, p.y + (my - 250) * CELL * K),                  // never spawn below the player's feet line
      Math.atan2(Math.sin(va), p.dir * Math.cos(va)),
    ];
  }

  shoot(p) {
    if (this.now < p.fire || p.rl > this.now || p.hp <= 0 || !p.connected) return;
    const g = p.g[p.c];
    const w = WP[g.t];
    if (g.m <= 0) { if (g.r > 0) this.reload(p); return; }
    g.m -= 1;
    p.fire = this.now + w.r;
    p.fl = this.now + FIRE_DELAY[g.t];
    p.rc = RECOIL[g.t];
    if (g.t === 'dual') { p.dn = !p.dn; p.da = p.dn ? 0 : 1; p.fa = p.da; }
    const M = this.muzzle(p, g.t);
    this.emit('shot', { uid: p.uid, weapon: g.t, x: M[0], y: M[1], angle: M[2] });
    for (let k = 0; k < w.p; k += 1) {
      const spread = w.sp + (p.bot ? .05 : 0);
      const a = M[2] + (this.random() - .5) * 2 * spread;
      this.B.push({ id: this.nextProjectileId++, x: M[0], y: M[1], vx: Math.cos(a) * w.s, vy: Math.sin(a) * w.s, d: w.d, o: p.uid, l: 1.2, weapon: g.t });
    }
    if (g.t === 'gl') this.LG.push({ id: this.nextProjectileId++, x: M[0], y: M[1], vx: Math.cos(M[2]) * w.s + p.vx * .3, vy: Math.sin(M[2]) * w.s, o: p.uid, t: 3, age: 0, sm: 0, tr: [] });
    if (g.m <= 0 && g.r > 0) this.reload(p);
  }

  updatePlayer(p, dt) {
    if (!p.connected) return;
    if (p.hp <= 0) {
      if (this.now >= p.nextRespawn) { this.spawn(p); this.emit('respawn', { uid: p.uid, x: p.x, y: p.y, reconnect: false }); }
      return;
    }
    const i = p.input;
    if (p.pr && !p.on) p.pr = false;
    p.rc = Math.max(0, (p.rc || 0) - dt * 9);
    p.cr = !!i.c && p.on && !p.pr;
    p.vx = ((i.r ? 1 : 0) - (i.l ? 1 : 0)) * (p.pr ? 45 : p.cr ? 90 : 250);
    if (p.vx && !p.al) p.dir = Math.sign(p.vx);
    if (i.j && p.on && !p.cr && !p.pr) { p.vy = -800; p.on = false; this.emit('jump', { uid: p.uid }); }
    const up = i.j || i.cu;
    const down = i.c || i.cd;
    let ladder = null;
    for (const q of this.map.LDR) if (Math.abs(p.x - q[0]) < 18 && p.y > q[1] - 3 && p.y <= q[2] + 2) { ladder = q; break; }
    if (p.lad && (!ladder || p.pr || i.l || i.r)) p.lad = 0;
    if (!p.lad && ladder && !p.pr && !(i.l || i.r) && ((up && p.y > ladder[1] + 6) || (down && p.y < ladder[2] - 6))) p.lad = 1;
    if (p.lad) {
      p.x += (ladder[0] - p.x) * Math.min(1, dt * 12);
      p.vy = up ? -190 : down ? 190 : 0;
      p.vx = 0;
      if (p.vy < 0 && p.y <= ladder[1] + 4) { p.y = ladder[1]; p.lad = 0; p.vy = 0; }
      else if (p.vy > 0 && p.y >= ladder[2] - 4) { p.y = ladder[2]; p.lad = 0; p.vy = 0; }
    }
    if (!p.lad) p.vy += GRAV * dt;
    const ox = p.x;
    p.x = Math.max(20, Math.min(this.MW - 20, p.x + p.vx * dt));
    for (const q of this.map.CR) if (p.y > q[1] + 3 && p.y - 30 < q[1] + q[3] && p.x + 11 > q[0] && p.x - 11 < q[0] + q[2]) p.x = ox < q[0] + q[2] / 2 ? q[0] - 11 : q[0] + q[2] + 11;
    const oy = p.y;
    p.y += p.vy * dt;
    p.on = false;
    for (const q of this.map.SOLID) if (!p.lad && p.vy >= 0 && p.x > q[0] - 8 && p.x < q[0] + q[2] + 8 && oy <= q[1] + 2 && p.y >= q[1]) { p.y = q[1]; p.vy = 0; p.on = true; }
    for (const q of this.map.CR) if (p.vy < 0 && p.x > q[0] - 9 && p.x < q[0] + q[2] + 9 && oy - 62 >= q[1] + q[3] - 3 && p.y - 62 < q[1] + q[3]) { p.y = q[1] + q[3] + 62; p.vy = 0; }
    if (p.vx && p.on) p.ph += dt * (p.pr ? 6 : p.cr ? 8 : 16);
    if (p.rl && this.now >= p.rl) {
      const g = p.g[p.c];
      if (g) { const n = Math.min(WP[g.t].m - g.m, g.r); g.m += n; g.r -= n; }
      p.rl = 0;
    }
    if (i.f && !p.lad) this.shoot(p);
  }

  hitT(p, b) {
    if (p.pr) { const d = (b.x - p.x) * p.dir; return d > -36 * K && d < 34 * K && b.y > p.y - 26 * K && b.y < p.y; }
    return Math.abs(b.x - p.x) < 14 * K && b.y > p.y - (p.cr ? 38 : 58) * K && b.y < p.y;
  }

  material(q) {
    const inCrates = this.map.CR.includes(q);
    const type = q[5];
    if (q === this.map.PL[0]) return 'ground';
    if (!inCrates) return 'metal';
    if (type === 'b') return 'm';
    if (type === 'c') return 'c';
    if (type == null || type === 'k') return 'w';
    return 'c';
  }

  updateBullets(dt) {
    this.B = this.B.filter((b) => {
      b.l -= dt;
      if (b.l <= 0) return false;
      const n = Math.max(4, Math.ceil(Math.hypot(b.vx, b.vy) * dt / 6));
      for (let s = 0; s < n; s += 1) {
        b.x += b.vx * dt / n; b.y += b.vy * dt / n;
        if (b.x < 0 || b.x > this.MW) return false;
        for (const q of this.map.SOLID) if (b.x > q[0] && b.x < q[0] + q[2] && b.y > q[1] && b.y < q[1] + q[3]) {
          const kind = this.material(q);
          if (this.map.CR.includes(q) && q[4] != null) { q[4] -= b.d; if (q[4] <= 0) this.breakCrate(q, b.o); }
          this.emit('impact', { x: b.x, y: b.y, vx: b.vx, vy: b.vy, kind });
          return false;
        }
        for (const p of this.P) {
          if (!p.connected || p.uid === b.o || p.team === this.player(b.o)?.team || p.hp <= 0 || this.now < p.inv) continue;
          if (this.hitT(p, b)) { this.damage(p, b.d, this.player(b.o)); return false; }
        }
      }
      return true;
    });
  }

  updateGrenades(dt) {
    this.GR = this.GR.filter((g) => {
      g.t -= dt;
      const oy = g.y;
      g.vy += 1500 * dt; g.x += g.vx * dt; g.y += g.vy * dt;
      for (const q of this.map.CR) if (g.x > q[0] && g.x < q[0] + q[2] && g.y > q[1] + 5 && g.y < q[1] + q[3] - 2) { g.x = g.x < q[0] + q[2] / 2 ? q[0] - 1 : q[0] + q[2] + 1; g.vx *= -.45; }
      for (const q of this.map.SOLID) if (g.vy > 0 && g.x > q[0] && g.x < q[0] + q[2] && oy <= q[1] + 2 && g.y >= q[1]) { g.y = q[1]; g.vy = Math.abs(g.vy) < 120 ? 0 : -g.vy * .35; g.vx *= .7; }
      g.x = Math.max(0, Math.min(this.MW, g.x));
      if (g.t > 0) return true;
      this.explode(g.x, g.y, g.o, 0);
      return false;
    });
  }

  updateLauncher(dt) {
    this.LG = this.LG.filter((g) => {
      g.age += dt; g.t -= dt; g.vy += 900 * dt;
      let hit = g.t <= 0;
      for (let s = 0; s < 4 && !hit; s += 1) {
        g.x += g.vx * dt / 4; g.y += g.vy * dt / 4;
        if (g.x < 0 || g.x > this.MW || g.y > GY + 300) return false;
        for (const q of this.map.SOLID) if (g.x > q[0] && g.x < q[0] + q[2] && g.y > q[1] && g.y < q[1] + q[3]) { hit = true; break; }
        if (!hit && g.age > .12) for (const p of this.P) if (p.connected && p.hp > 0 && p.team !== this.player(g.o)?.team && this.hitT(p, g)) { hit = true; break; }
      }
      g.tr.push([g.x, g.y]); if (g.tr.length > 14) g.tr.shift();
      if (hit) { this.explode(g.x, g.y, g.o, 1); return false; }
      return true;
    });
  }

  player(uid) { return this.P.find((p) => p.uid === uid) || null; }

  damage(p, amount, owner) {
    if (this.now < p.inv || p.hp <= 0) return;
    if (owner && owner !== p && owner.team !== p.team) owner.dmgBy = owner.dmgBy || Object.create(null), p.dmgBy[owner.uid] = (p.dmgBy[owner.uid] || 0) + Math.min(amount, Math.max(0, p.hp));
    p.hp -= amount;
    p.ht = this.now;
    p.hf = owner && owner !== p && (owner.x - p.x) * p.dir < 0 ? -1 : 1;
    p.dd = owner && owner !== p ? (p.x >= owner.x ? 1 : -1) : -p.dir;
    this.emit('damage', { uid: p.uid, by: owner ? owner.uid : null, amount: round(amount), hp: Math.max(0, round(p.hp)) });
    if (p.hp <= 0) {
      p.hp = 0; p.pr = false; p.nextRespawn = this.now + 3000;
      this.registerDeath(p, owner);
    }
  }

  registerDeath(victim, owner) {
    victim.d += 1;
    let type = 'death';
    if (owner && owner !== victim && owner.team !== victim.team) { type = 'kill'; owner.k += 1; owner.sc += TEAM_SCORE.kill; owner.ks = (owner.ks || 0) + 1; this.killstreak(owner); }
    else if (owner && owner !== victim && owner.team === victim.team) { type = 'teamkill'; owner.tk += 1; owner.sc += TEAM_SCORE.teamkill; owner.ks = 0; }
    const assists = [];
    if (type === 'kill') for (const [uid, damage] of Object.entries(victim.dmgBy)) {
      const assister = this.player(uid);
      if (assister && assister !== owner && assister.team !== victim.team && damage >= ASSIST_DAMAGE) { assister.as += 1; assister.sc += TEAM_SCORE.assist; assists.push(uid); }
    }
    victim.dmgBy = Object.create(null); victim.ks = 0;
    this.emit('death', { uid: victim.uid, killer: owner && owner.uid !== victim.uid ? owner.uid : null, type, assists });
  }

  killstreak(p) {
    if (p.ks === 3) p.hp = Math.min(100, p.hp + 40);
    else if (p.ks === 5) { p.gn = Math.min(4, p.gn + 2); p.g.forEach((g) => { g.r += WP[g.t].m; }); }
    else if (p.ks === 7) { p.hp = 100; p.inv = this.now + 3000; }
  }

  explode(x, y, ownerId, kind) {
    const owner = this.player(ownerId);
    this.emit('explosion', { x, y, kind });
    for (const q of [...this.map.CR]) if (q[4] != null && Math.hypot(q[0] + q[2] / 2 - x, q[1] + q[3] / 2 - y) < 135) this.breakCrate(q, ownerId);
    const radius = kind === 1 ? 125 : kind === 2 ? 130 : 140;
    const damage = kind === 1 ? 95 : 110;
    for (const p of this.P) {
      if (!p.connected || p.hp <= 0 || (owner && p.team === owner.team && p !== owner)) continue;
      const d = Math.hypot(p.x - x, p.y - (p.pr ? 12 : 30) * K - y);
      if (d < radius) this.damage(p, kind === 2 ? 10 + 80 * (1 - d / radius) : damage * (1 - d / radius), owner);
    }
  }

  breakCrate(q, ownerId) {
    const index = this.map.CR.indexOf(q);
    if (index < 0) return;
    const id = q.id;
    this.map.CR.splice(index, 1);
    const solidIndex = this.map.SOLID.indexOf(q);
    if (solidIndex >= 0) this.map.SOLID.splice(solidIndex, 1);
    this.emit('crateBreak', { id, x: q[0] + q[2] / 2, y: q[1] + q[3] / 2, barrel: q[5] === 'b' });
    if (q[5] !== 'b') return;
    const x = q[0] + q[2] / 2; const y = q[1] + q[3] / 2;
    this.explode(x, y, ownerId, 2);
  }

  los(a, b) {
    const x1 = a.x; const y1 = a.y - 45; const x2 = b.x; const y2 = b.y - 45;
    for (let k = 1; k < 12; k += 1) {
      const x = x1 + (x2 - x1) * k / 12; const y = y1 + (y2 - y1) * k / 12;
      for (const q of this.map.SOLID) if (x > q[0] && x < q[0] + q[2] && y > q[1] && y < q[1] + q[3]) return false;
    }
    return true;
  }

  step(dt = 1 / 60) {
    if (this.status !== 'running') return;
    this.now += dt * 1000;
    this.timeLeft = Math.max(0, this.timeLeft - dt);
    for (const p of this.P) {
      if (!p.connected) continue;
      for (const action of p.actions.splice(0, 4)) this.applyAction(p, action);
      this.updatePlayer(p, dt);
    }
    this.updateBullets(dt);
    this.updateGrenades(dt);
    this.updateLauncher(dt);
    for (const item of this.IT) if (!item.on && this.now >= item.respawnAt) item.on = true;
    this.checkMatchEnd();
  }

  checkMatchEnd() {
    const a = this.P.filter((p) => p.team === 0).reduce((sum, p) => sum + p.k, 0);
    const b = this.P.filter((p) => p.team === 1).reduce((sum, p) => sum + p.k, 0);
    if ((Math.max(a, b) >= 30 && a !== b) || this.timeLeft <= 0) this.finish(a === b ? null : a > b ? 0 : 1);
  }

  finish(winner) {
    if (this.status !== 'running') return;
    this.status = 'ended';
    const rows = this.P.map((p) => ({ uid: p.uid, name: p.name, team: p.team, k: p.k, d: p.d, as: p.as, tk: p.tk, sc: p.sc, me: false }))
      .sort((a, b) => b.sc - a.sc || b.k - a.k || a.d - b.d);
    this.result = { draw: winner === null, w: winner, mode: 0, a: this.P.filter((p) => p.team === 0).reduce((s, p) => s + p.k, 0), b: this.P.filter((p) => p.team === 1).reduce((s, p) => s + p.k, 0), rows };
    this.emit('matchEnded', { result: this.result });
  }

  snapshot({ includeEvents = true, drainEvents = true } = {}) {
    const events = includeEvents ? (drainEvents ? this.events.splice(0) : this.events.slice()) : [];
    return {
      mapIndex: this.mapIndex,
      timeLeft: round(this.timeLeft),
      status: this.status,
      result: this.result,
      players: this.P.map((p) => ({
        id: p.id, uid: p.uid, name: p.name, team: p.team, connected: p.connected,
        x: round(p.x), y: round(p.y), vx: round(p.vx), vy: round(p.vy), hp: round(p.hp),
        k: p.k, d: p.d, as: p.as, tk: p.tk, sc: p.sc, ks: p.ks,
        g: p.g.map((g) => ({ ...g })), c: p.c, dir: p.dir, aa: round(p.aa), pr: p.pr, cr: p.cr,
        on: p.on, lad: p.lad, rc: p.rc, ph: p.ph, reloadMs: Math.max(0, p.rl - this.now), flashMs: Math.max(0, p.fl - this.now),
        invMs: Math.max(0, p.inv - this.now), grenadeCooldownMs: Math.max(0, p.gcd - this.now),
        respawnMs: p.hp <= 0 ? Math.max(0, p.nextRespawn - this.now) : 0, hitAgoMs: p.ht ? Math.max(0, this.now - p.ht) : 9999, hf: p.hf, dd: p.dd, gn: p.gn, dead: p.hp <= 0,
      })),
      bullets: this.B.map((b) => ({ id: b.id, x: round(b.x), y: round(b.y), vx: round(b.vx), vy: round(b.vy), weapon: b.weapon })),
      grenades: this.GR.map((g) => ({ id: g.id, x: round(g.x), y: round(g.y), vx: round(g.vx), vy: round(g.vy), t: round(g.t) })),
      launcher: this.LG.map((g) => ({ id: g.id, x: round(g.x), y: round(g.y), vx: round(g.vx), vy: round(g.vy), t: round(g.t), tr: g.tr.map((pt) => pt.map(round)) })),
      items: this.IT.map((it) => ({ x: it.x, y: it.y, t: it.t, on: it.on })),
      crates: this.map.CR.map((q) => ({ id: q.id, box: q.slice(0, 4), hp: q[4], type: q[5] })),
      events,
      sentAt: Date.now(),
    };
  }
}

module.exports = { GameSimulation, MAP_NAMES, WP, buildMap };
