'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class ElementStub {
  constructor() {
    this.hidden = false;
    this.disabled = false;
    this.textContent = '';
    this.innerHTML = '';
    this.value = '';
    this.dataset = {};
    this.style = {};
    this.children = [];
    this.handlers = new Map();
    const classes = new Set();
    this.classList = {
      add: (...items) => items.forEach((item) => classes.add(item)),
      remove: (...items) => items.forEach((item) => classes.delete(item)),
      toggle: (item, force) => {
        const shouldAdd = force === undefined ? !classes.has(item) : !!force;
        if (shouldAdd) classes.add(item); else classes.delete(item);
        return shouldAdd;
      },
      contains: (item) => classes.has(item),
    };
  }
  addEventListener(name, fn) {
    if (!this.handlers.has(name)) this.handlers.set(name, []);
    this.handlers.get(name).push(fn);
  }
  setAttribute() {}
  replaceChildren(...children) { this.children = children; }
  appendChild(child) { this.children.push(child); return child; }
  append(...children) { this.children.push(...children); }
  click() { for (const fn of this.handlers.get('click') || []) fn({ preventDefault() {}, stopImmediatePropagation() {} }); }
}

test('online lobby controls and browser hooks work with a stub DOM and Socket.IO client', async () => {
  const elements = new Map();
  const getElement = (id) => {
    if (!elements.has(id)) elements.set(id, new ElementStub());
    return elements.get(id);
  };
  const sent = [];
  const socketHandlers = new Map();
  const socket = {
    connected: true,
    on(name, fn) { if (!socketHandlers.has(name)) socketHandlers.set(name, []); socketHandlers.get(name).push(fn); },
    once(name, fn) { this.on(name, fn); },
    emit(event, payload) { sent.push({ event, payload }); },
  };
  const body = new ElementStub();
  const context = {
    console,
    performance: { now: () => 200 },
    navigator: {},
    document: {
      body,
      head: new ElementStub(),
      getElementById: getElement,
      createElement: () => new ElementStub(),
      querySelectorAll: () => [],
    },
    window: null,
    $: getElement,
    io: () => socket,
    setTimeout: () => 0,
    clearTimeout() {},
    shown() {}, showSB() {},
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
  context.toyBlastersSocket = null;
  vm.createContext(context);
  const base = path.join(__dirname, '../../public');
  vm.runInContext(fs.readFileSync(path.join(base, 'online-lobby.js'), 'utf8'), context, { filename: 'online-lobby.js' });
  vm.runInContext(fs.readFileSync(path.join(base, 'online-play.js'), 'utf8'), context, { filename: 'online-play.js' });

  getElement('openOnline').click();
  await new Promise((resolve) => setImmediate(resolve));
  const joined = {
    playerId: 'local-player', playerToken: 'test-token',
    room: {
      code: 'ABCDE', status: 'lobby', mapIndex: 0, mapName: 'City Ruins',
      capacity: 8, maxCapacity: 8, playerCount: 1, teamSizes: { A: 4, B: 4 },
      teamCounts: { A: 1, B: 0 }, teamOccupied: { A: 1, B: 0 },
      slots: [
        { slotId: 'a1', number: 1, position: 1, team: 'A', playerId: 'local-player', name: 'Player 1', state: 'connected', ready: false, isHost: true },
        ...Array.from({ length: 3 }, (_, i) => ({ slotId: `a${i + 2}`, number: i + 2, position: i + 2, team: 'A', playerId: null, name: null, state: 'open', ready: false, isHost: false })),
        ...Array.from({ length: 4 }, (_, i) => ({ slotId: `b${i + 1}`, number: i + 5, position: i + 1, team: 'B', playerId: null, name: null, state: 'open', ready: false, isHost: false })),
      ],
    },
  };
  for (const handler of socketHandlers.get('room:joined') || []) handler(joined);
  assert.equal(getElement('playerCount').textContent, '1/8');
  assert.equal(getElement('teamACount').textContent, '1/4');
  assert.equal(getElement('teamBCount').textContent, '0/4');
  assert.equal(getElement('startMatch').hidden, false, 'host sees Start match');
  assert.equal(getElement('teamPresets').children.length, 4);
  getElement('joinTeamB').click();
  getElement('readyToggle').click();
  assert.ok(sent.some((event) => event.event === 'player:team' && event.payload.team === 'B'));
  assert.ok(sent.some((event) => event.event === 'player:ready' && event.payload.ready === true));
  const fourByFour = getElement('teamPresets').children.find((button) => button.textContent === '4v4');
  assert.equal(fourByFour.disabled, false);
  fourByFour.click();
  assert.ok(sent.some((event) => event.event === 'room:settings' && event.payload.teamASize === 4 && event.payload.teamBSize === 4));

  const match = { roomId: 'test-room', matchId: 'test-match', mapIndex: 0, mapName: 'City Ruins', settings: { teams: { A: 1, B: 1 }, durationSeconds: 300 } };
  context.startOnlineMatch(match);
  assert.equal(context.NET.on, 1);
  assert.equal(context.st, 'play');
  context.NET.frame(100);
  assert.ok(sent.some((event) => event.event === 'game:input' && event.payload.r === false));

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
  context.finishOnlineMatch({ draw: false, w: 0, mode: 0, a: 1, b: 0, rows: [{ uid: 'local-player', name: 'Player 1', team: 0, k: 1, d: 0, as: 0, sc: 100 }] });
  assert.equal(getElement('end').classList.contains('on'), true);
  getElement('again').onclick();
  assert.equal(context.NET.on, 0);
  assert.equal(getElement('end').classList.contains('on'), false);
  assert.equal(getElement('onlineLobby').classList.contains('on'), true);
  assert.equal(getElement('onlineRoomPanel').hidden, false);
  assert.equal(body.classList.contains('online-active'), true);
});
