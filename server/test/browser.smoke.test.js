'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class ElementStub {
  constructor() {
    this.hidden = false;
    this.textContent = '';
    this.innerHTML = '';
    this.value = '';
    this.dataset = {};
    this.style = {};
    this.handlers = new Map();
    this.classList = {
      add() {}, remove() {}, toggle() {}, contains() { return false; },
    };
  }
  addEventListener(name, fn) {
    if (!this.handlers.has(name)) this.handlers.set(name, []);
    this.handlers.get(name).push(fn);
  }
  setAttribute() {}
  replaceChildren() {}
  appendChild() {}
  append() {}
  click() { for (const fn of this.handlers.get('click') || []) fn({ preventDefault() {}, stopImmediatePropagation() {} }); }
}

test('online browser hooks load, start, exchange a snapshot, and stop with a stub DOM', () => {
  const elements = new Map();
  const getElement = (id) => {
    if (!elements.has(id)) elements.set(id, new ElementStub());
    return elements.get(id);
  };
  const sent = [];
  const body = new ElementStub();
  const context = {
    console,
    performance: { now: () => 200 },
    navigator: {},
    document: {
      body,
      getElementById: getElement,
      createElement: () => new ElementStub(),
      querySelectorAll: () => [],
    },
    window: null,
    $: getElement,
    setTimeout: () => 0,
    clearTimeout() {},
    shown() {},
    buildMap() {},
    sfx() {}, imp() {}, expl() {}, boom() {}, ejc() {}, kn: (p) => p?.name || '?',
    UNI: ['#00f', '#f00'],
    NET: { on: 0, seq: 0, res: 0, command: null, frame: null, final: null },
    G: { mode: 0, map: 0 }, MP: 0, PL: [], CR: [], SOLID: [], IT0: [], IT: [], P: [], me: null,
    B: [], GR: [], LG: [], PT: [], KF: [], CS: [], EF: [], DT: [], RES: null, E: 0,
    paused: false, AIM: 0, I: { l: 0, r: 0, j: 0, f: 0, c: 0, cu: 0, cd: 0 },
    cam: { snap: 0, x: 0, y: 0, ld: 0 }, shake: 0, lastIc: '', lastAm: '',
    timeLeft: 300, st: 'menu', goT: 0, lastCd: 0,
  };
  context.window = context;
  context.toyBlastersPlayerId = 'local-player';
  context.toyBlastersSocket = { connected: true, emit: (event, payload) => sent.push({ event, payload }) };
  vm.createContext(context);
  const base = path.join(__dirname, '../../public');
  vm.runInContext(fs.readFileSync(path.join(base, 'online-lobby.js'), 'utf8'), context, { filename: 'online-lobby.js' });
  vm.runInContext(fs.readFileSync(path.join(base, 'online-play.js'), 'utf8'), context, { filename: 'online-play.js' });

  const match = { roomId: 'test-room', mapIndex: 0, mapName: 'City Ruins', settings: { teams: { A: 1, B: 1 }, durationSeconds: 300 } };
  context.startOnlineMatch(match);
  assert.equal(context.NET.on, 1);
  assert.equal(context.st, 'play');
  context.NET.frame(100);
  assert.equal(sent[0].event, 'game:input');
  assert.equal(sent[0].payload.r, false);

  const player = {
    id: 0, uid: 'local-player', name: 'Player 1', team: 0, connected: true,
    x: 100, y: 100, vx: 0, vy: 0, hp: 100, k: 0, d: 0, as: 0, tk: 0, sc: 0, ks: 0,
    g: [{ t: 'pistol', m: 12, r: 48 }], c: 0, dir: 1, aa: 0, pr: 0, cr: 0,
    on: true, lad: 0, rc: 0, ph: 0, reloadMs: 0, flashMs: 0, invMs: 0,
    grenadeCooldownMs: 0, respawnMs: 0, hitAgoMs: 9999, hf: 1, dd: 1, gn: 0, dead: false,
  };
  context.receiveOnlineSnapshot({ mapIndex: 0, timeLeft: 300, status: 'running', result: null, players: [player], bullets: [], grenades: [], launcher: [], items: [], crates: [], events: [], sentAt: Date.now() });
  context.NET.frame(200);
  assert.equal(context.me.uid, 'local-player');
  context.stopOnlineMatch();
  assert.equal(context.NET.on, 0);
  assert.equal(body.classList.contains('online-active'), false);
});
