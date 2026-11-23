'use strict';

const crypto = require('node:crypto');
const { GameSimulation, MAP_NAMES } = require('./sim/game');

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RESERVATION_MS = 30_000;
const MIN_ROOM_PLAYERS = 2;
const MAX_ALLOWED_PLAYERS = 12;
const DEFAULT_MAX_ROOM_PLAYERS = 8;
const EVENT_LIMITS = {
  'room:create': { max: 5, windowMs: 60_000 },
  'room:join': { max: 12, windowMs: 60_000 },
  'player:ready': { max: 20, windowMs: 10_000 },
  'player:team': { max: 20, windowMs: 10_000 },
  'room:chat:send': { max: 6, windowMs: 10_000 },
  'room:settings': { max: 10, windowMs: 60_000 },
  'match:start': { max: 4, windowMs: 30_000 },
  'room:leave': { max: 10, windowMs: 60_000 },
  'game:input': { max: 30, windowMs: 1_000 },
  'game:action': { max: 12, windowMs: 1_000 },
};
const CLIENT_INPUT_KEYS = ['seq', 'l', 'r', 'j', 'f', 'c', 'cu', 'cd', 'aim', 'dir', 'aiming'];
const ACTION_KEYS = {
  swap: ['seq', 'action'],
  reload: ['seq', 'action'],
  pick: ['seq', 'action'],
  prone: ['seq', 'action'],
  grenade: ['seq', 'action', 'angle', 'power'],
};

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function hasOnlyKeys(value, allowed) { return Object.keys(value).every((key) => allowed.includes(key)); }
function normalizeRoomCode(value) {
  if (typeof value !== 'string' || value.length > 16) return null;
  const code = value.trim().toUpperCase();
  return /^[A-HJ-NP-Z2-9]{5}$/.test(code) ? code : null;
}
function tokenDigest(token) { return crypto.createHash('sha256').update(token).digest('hex'); }
function isBool01(value) { return typeof value === 'boolean' || value === 0 || value === 1; }
function asBool(value) { return value === true || value === 1; }
function normalizeMaxPlayers(value) {
  const text = String(value).trim();
  const parsed = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < MIN_ROOM_PLAYERS || parsed > MAX_ALLOWED_PLAYERS) {
    throw new Error(`MAX_ROOM_PLAYERS must be an integer from ${MIN_ROOM_PLAYERS} to ${MAX_ALLOWED_PLAYERS}`);
  }
  return parsed;
}

class LobbyManager {
  constructor(io, options = {}) {
    this.io = io;
    this.rooms = new Map();
    this.socketPlayers = new Map();
    this.eventWindows = new Map();
    this.now = options.now || (() => Date.now());
    this.setTimer = options.setTimeout || setTimeout;
    this.clearTimer = options.clearTimeout || clearTimeout;
    this.setInterval = options.setInterval || setInterval;
    this.clearInterval = options.clearInterval || clearInterval;
    this.randomBytes = options.randomBytes || crypto.randomBytes;
    this.randomUUID = options.randomUUID || crypto.randomUUID;
    this.maxPlayers = normalizeMaxPlayers(options.maxPlayers ?? process.env.MAX_ROOM_PLAYERS ?? String(DEFAULT_MAX_ROOM_PLAYERS));
    this.runLoop = options.runLoop !== false;
  }

  attachSocket(socket) {
    const handlers = {
      'room:create': (payload) => this.createRoom(socket, payload),
      'room:join': (payload) => this.joinRoom(socket, payload),
      'player:ready': (payload) => this.setReady(socket, payload),
      'player:team': (payload) => this.setTeam(socket, payload),
      'room:chat:send': (payload) => this.sendChat(socket, payload),
      'room:settings': (payload) => this.setSettings(socket, payload),
      'match:start': (payload) => this.startMatch(socket, payload),
      'room:leave': (payload) => this.leaveRoom(socket, payload),
      'game:input': (payload) => this.gameInput(socket, payload),
      'game:action': (payload) => this.gameAction(socket, payload),
    };
    for (const [event, handler] of Object.entries(handlers)) {
      socket.on(event, (payload) => {
        if (!this.consumeRate(socket.id, event)) { this.fail(socket, 'RATE_LIMITED'); return; }
        try { handler(payload); } catch (_error) { this.fail(socket, 'SERVER_ERROR'); }
      });
    }
    socket.on('disconnect', () => this.disconnect(socket.id));
  }

  consumeRate(socketId, event) {
    const limit = EVENT_LIMITS[event];
    if (!limit) return false;
    const key = `${socketId}:${event}`;
    const now = this.now();
    let window = this.eventWindows.get(key);
    if (!window || now >= window.resetAt) {
      window = { count: 0, resetAt: now + limit.windowMs };
      this.eventWindows.set(key, window);
    }
    window.count += 1;
    return window.count <= limit.max;
  }

  fail(socket, code) { socket.emit('room:error', { code }); }

  generateRoomCode() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const bytes = this.randomBytes(5);
      let code = '';
      for (let i = 0; i < 5; i += 1) code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
      if (!this.rooms.has(code)) return code;
    }
    throw new Error('Unable to allocate a unique room code');
  }

  defaultComposition() {
    return { teamASize: Math.ceil(this.maxPlayers / 2), teamBSize: Math.floor(this.maxPlayers / 2) };
  }

  validateComposition(teamASize, teamBSize) {
    return Number.isInteger(teamASize) && Number.isInteger(teamBSize)
      && teamASize >= 1 && teamBSize >= 1
      && teamASize + teamBSize <= this.maxPlayers;
  }

  newSeat(team, position, number) {
    return {
      slotId: this.randomUUID(), number, team, position,
      playerId: null, tokenHash: null, name: null, socketId: null,
      connected: false, ready: false, reservationTimer: null,
      lastActionSeq: -1,
    };
  }

  createRoom(socket, payload) {
    const valid = isRecord(payload) && hasOnlyKeys(payload, ['mapIndex', 'teamASize', 'teamBSize']);
    if (!valid || !Number.isInteger(payload.mapIndex) || payload.mapIndex < 0 || payload.mapIndex >= MAP_NAMES.length) {
      this.fail(socket, 'INVALID_SETTINGS'); return;
    }
    if (this.socketPlayers.has(socket.id)) { this.fail(socket, 'ALREADY_IN_ROOM'); return; }
    const defaults = this.defaultComposition();
    const teamASize = payload.teamASize ?? defaults.teamASize;
    const teamBSize = payload.teamBSize ?? defaults.teamBSize;
    if (!this.validateComposition(teamASize, teamBSize)) { this.fail(socket, 'INVALID_COMPOSITION'); return; }

    const code = this.generateRoomCode();
    const room = {
      id: this.randomUUID(), code, status: 'lobby', createdAt: this.now(), mapIndex: payload.mapIndex,
      teamASize, teamBSize, capacity: teamASize + teamBSize, hostId: null, match: null, sim: null,
      ticker: null, tickTime: 0, accumulator: 0, simSteps: 0,
      chatMessages: [], slots: [],
    };
    this.rebuildSeats(room, teamASize, teamBSize);
    this.rooms.set(code, room);
    const first = room.slots[0];
    const token = this.fillSlot(room, first, socket);
    room.hostId = first.playerId;
    socket.join(code);
    this.sendJoined(socket, room, first, token);
    this.broadcast(room);
  }

  rebuildSeats(room, teamASize, teamBSize) {
    const desired = [['A', teamASize], ['B', teamBSize]];
    const occupiedByTeam = new Map([
      ['A', room.slots.filter((seat) => seat.team === 'A' && seat.playerId !== null).sort((a, b) => a.position - b.position)],
      ['B', room.slots.filter((seat) => seat.team === 'B' && seat.playerId !== null).sort((a, b) => a.position - b.position)],
    ]);
    const next = [];
    let number = 1;
    for (const [team, count] of desired) {
      const occupied = occupiedByTeam.get(team);
      for (let position = 1; position <= count; position += 1) {
        let seat = occupied[position - 1];
        if (!seat) seat = this.newSeat(team, position, number);
        seat.team = team;
        seat.position = position;
        seat.number = number;
        next.push(seat);
        number += 1;
      }
    }
    for (const seat of room.slots) {
      if (seat.playerId === null && seat.reservationTimer) this.clearTimer(seat.reservationTimer);
    }
    room.slots = next;
    room.teamASize = teamASize;
    room.teamBSize = teamBSize;
    room.capacity = teamASize + teamBSize;
  }

  joinRoom(socket, payload) {
    if (!isRecord(payload) || !hasOnlyKeys(payload, ['code', 'playerToken', 'team'])
      || (Object.hasOwn(payload, 'team') && payload.team !== 'A' && payload.team !== 'B')) { this.fail(socket, 'INVALID_REQUEST'); return; }
    const code = normalizeRoomCode(payload.code);
    if (!code) { this.fail(socket, 'INVALID_CODE'); return; }
    const room = this.rooms.get(code);
    if (!room) { this.fail(socket, 'ROOM_NOT_FOUND'); return; }
    if (this.socketPlayers.has(socket.id)) { this.fail(socket, 'ALREADY_IN_ROOM'); return; }

    if (Object.hasOwn(payload, 'playerToken')) {
      if (typeof payload.playerToken !== 'string' || payload.playerToken.length < 20 || payload.playerToken.length > 128) { this.fail(socket, 'INVALID_TOKEN'); return; }
      const digest = tokenDigest(payload.playerToken);
      const slot = room.slots.find((seat) => seat.tokenHash === digest);
      if (!slot) { this.fail(socket, 'SLOT_EXPIRED'); return; }
      if (slot.connected && slot.socketId !== socket.id) { this.fail(socket, 'SLOT_ACTIVE'); return; }
      if (slot.reservationTimer) { this.clearTimer(slot.reservationTimer); slot.reservationTimer = null; }
      slot.connected = true;
      slot.ready = false;
      slot.socketId = socket.id;
      slot.lastActionSeq = -1;
      this.socketPlayers.set(socket.id, { roomCode: code, slotId: slot.slotId });
      socket.join(code);
      this.ensureHost(room);
      if (room.sim && room.sim.status === 'running') room.sim.reconnect(slot.playerId);
      this.sendJoined(socket, room, slot, payload.playerToken);
      this.broadcast(room);
      if (room.sim) socket.emit('match:resume', { match: room.match, state: room.sim.snapshot({ includeEvents: false, drainEvents: false }) });
      return;
    }

    if (room.status !== 'lobby') { this.fail(socket, 'MATCH_ALREADY_STARTED'); return; }
    if (!room.slots.some((seat) => seat.playerId === null)) { this.fail(socket, 'ROOM_FULL'); return; }
    const slot = this.pickSeat(room, payload.team);
    if (!slot) { this.fail(socket, 'TEAM_FULL'); return; }
    const token = this.fillSlot(room, slot, socket);
    this.ensureHost(room);
    socket.join(code);
    this.sendJoined(socket, room, slot, token);
    this.broadcast(room);
  }

  teamCount(room, team) {
    return room.slots.filter((seat) => seat.team === team && seat.playerId !== null).length;
  }

  // Chooses an open seat. A requested team is honoured only when it has room;
  // otherwise the team with fewer players is used so rooms fill evenly.
  pickSeat(room, preferredTeam) {
    const open = (team) => room.slots.find((seat) => seat.team === team && seat.playerId === null);
    if (preferredTeam === 'A' || preferredTeam === 'B') return open(preferredTeam) || null;
    const order = this.teamCount(room, 'B') < this.teamCount(room, 'A') ? ['B', 'A'] : ['A', 'B'];
    return open(order[0]) || open(order[1]) || null;
  }

  nextPlayerName(room) {
    const used = new Set(room.slots.map((seat) => seat.name).filter(Boolean));
    for (let number = 1; number <= MAX_ALLOWED_PLAYERS + 1; number += 1) {
      if (!used.has(`Player ${number}`)) return `Player ${number}`;
    }
    return 'Player';
  }

  setTeam(socket, payload) {
    const link = this.socketPlayers.get(socket.id);
    if (!link || !isRecord(payload) || !hasOnlyKeys(payload, ['team']) || (payload.team !== 'A' && payload.team !== 'B')) {
      this.fail(socket, link ? 'INVALID_REQUEST' : 'NOT_IN_ROOM'); return;
    }
    const { room, slot } = this.getLinked(link);
    if (!room || !slot || !slot.connected || slot.socketId !== socket.id) { this.fail(socket, 'NOT_IN_ROOM'); return; }
    if (room.status !== 'lobby') { this.fail(socket, 'MATCH_ALREADY_STARTED'); return; }
    if (slot.team === payload.team) { this.broadcast(room); return; }
    const target = room.slots.find((seat) => seat.team === payload.team && seat.playerId === null);
    if (!target) { this.fail(socket, 'TEAM_FULL'); return; }
    // The two seat records trade places, so the player's record (token, socket,
    // reservation timer and host identity) is untouched by the move.
    for (const key of ['team', 'position', 'number']) {
      const value = slot[key]; slot[key] = target[key]; target[key] = value;
    }
    room.slots.sort((a, b) => a.number - b.number);
    slot.ready = false;
    this.broadcast(room);
  }

  fillSlot(room, slot, socket) {
    const token = this.randomBytes(32).toString('base64url');
    slot.playerId = this.randomUUID();
    slot.tokenHash = tokenDigest(token);
    slot.name = this.nextPlayerName(room);
    slot.socketId = socket.id;
    slot.connected = true;
    slot.ready = false;
    slot.reservationTimer = null;
    slot.lastActionSeq = -1;
    this.socketPlayers.set(socket.id, { roomCode: room.code, slotId: slot.slotId });
    return token;
  }

  sendJoined(socket, room, slot, token) {
    socket.emit('room:joined', { room: this.snapshot(room), playerId: slot.playerId, playerToken: token });
    socket.emit('room:chat:history', { roomCode: room.code, messages: room.chatMessages.slice(-100) });
  }

  sendChat(socket, payload) {
    const link = this.socketPlayers.get(socket.id);
    if (!link || !isRecord(payload) || !hasOnlyKeys(payload, ['message']) || typeof payload.message !== 'string') {
      this.fail(socket, link ? 'CHAT_INVALID' : 'NOT_IN_ROOM'); return;
    }
    const { room, slot } = this.getLinked(link);
    if (!room || !slot || !slot.connected || slot.socketId !== socket.id) { this.fail(socket, 'NOT_IN_ROOM'); return; }
    if (room.status !== 'lobby') { this.fail(socket, 'CHAT_CLOSED'); return; }

    const message = payload.message
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!message) { this.fail(socket, 'CHAT_EMPTY'); return; }
    if ([...message].length > 240) { this.fail(socket, 'CHAT_TOO_LONG'); return; }
    // Chat is plain text. Reject markup-shaped tags server-side as an extra
    // guard; the browser also renders names and messages only with textContent.
    if (/<\/?[a-z][^>]*>/i.test(message)) { this.fail(socket, 'CHAT_INVALID'); return; }

    const entry = {
      id: this.randomUUID(), roomCode: room.code, playerId: slot.playerId,
      name: slot.name, team: slot.team, message, sentAt: this.now(),
    };
    room.chatMessages.push(entry);
    if (room.chatMessages.length > 100) room.chatMessages.splice(0, room.chatMessages.length - 100);
    this.io.to(room.code).emit('room:chat:message', entry);
  }

  setReady(socket, payload) {
    const link = this.socketPlayers.get(socket.id);
    if (!link || !isRecord(payload) || !hasOnlyKeys(payload, ['ready']) || typeof payload.ready !== 'boolean') {
      this.fail(socket, link ? 'INVALID_REQUEST' : 'NOT_IN_ROOM'); return;
    }
    const { room, slot } = this.getLinked(link);
    if (!room || !slot || !slot.connected || slot.socketId !== socket.id) { this.fail(socket, 'NOT_IN_ROOM'); return; }
    if (room.status !== 'lobby') { this.fail(socket, 'MATCH_ALREADY_STARTED'); return; }
    slot.ready = payload.ready;
    this.broadcast(room);
  }

  setSettings(socket, payload) {
    const link = this.socketPlayers.get(socket.id);
    const allowed = ['mapIndex', 'teamASize', 'teamBSize'];
    if (!link || !isRecord(payload) || !hasOnlyKeys(payload, allowed)
      || !Number.isInteger(payload.mapIndex) || payload.mapIndex < 0 || payload.mapIndex >= MAP_NAMES.length
      || !this.validateComposition(payload.teamASize, payload.teamBSize)) {
      this.fail(socket, link ? 'INVALID_SETTINGS' : 'NOT_IN_ROOM'); return;
    }
    const { room, slot } = this.getLinked(link);
    if (!room || !slot || !slot.connected || slot.socketId !== socket.id) { this.fail(socket, 'NOT_IN_ROOM'); return; }
    if (slot.playerId !== room.hostId) { this.fail(socket, 'HOST_ONLY'); return; }
    if (room.status !== 'lobby') { this.fail(socket, 'MATCH_ALREADY_STARTED'); return; }
    const countA = room.slots.filter((seat) => seat.team === 'A' && seat.playerId !== null).length;
    const countB = room.slots.filter((seat) => seat.team === 'B' && seat.playerId !== null).length;
    if (countA > payload.teamASize || countB > payload.teamBSize) { this.fail(socket, 'SLOTS_OCCUPIED'); return; }
    room.mapIndex = payload.mapIndex;
    this.rebuildSeats(room, payload.teamASize, payload.teamBSize);
    room.slots.forEach((seat) => { seat.ready = false; });
    this.broadcast(room);
  }

  startMatch(socket, payload) {
    const link = this.socketPlayers.get(socket.id);
    if (!isRecord(payload) || Object.keys(payload).length !== 0) { this.fail(socket, 'INVALID_REQUEST'); return; }
    if (!link) { this.fail(socket, 'NOT_IN_ROOM'); return; }
    const { room, slot } = this.getLinked(link);
    if (!room || !slot || !slot.connected || slot.socketId !== socket.id) { this.fail(socket, 'NOT_IN_ROOM'); return; }
    if (slot.playerId !== room.hostId) { this.fail(socket, 'HOST_ONLY'); return; }
    if (room.status !== 'lobby') { this.fail(socket, 'MATCH_ALREADY_STARTED'); return; }
    const present = room.slots.filter((seat) => seat.playerId !== null);
    const countA = present.filter((seat) => seat.team === 'A').length;
    const countB = present.filter((seat) => seat.team === 'B').length;
    if (countA < 1 || countB < 1) { this.fail(socket, 'TEAM_EMPTY'); return; }
    if (present.some((seat) => !seat.connected || !seat.ready)) { this.fail(socket, 'PLAYERS_NOT_READY'); return; }
    const match = {
      matchId: this.randomUUID(), roomId: room.id, roomCode: room.code, mapIndex: room.mapIndex, mapName: MAP_NAMES[room.mapIndex],
      capacity: room.capacity, teamSizes: { A: room.teamASize, B: room.teamBSize },
      settings: { mode: 'team', teams: { A: countA, B: countB }, durationSeconds: 300, killLimit: 30 },
    };
    room.status = 'started';
    room.match = match;
    room.sim = new GameSimulation({
      mapIndex: room.mapIndex, teamASize: countA, teamBSize: countB,
      players: present.map((seat) => ({ uid: seat.playerId, name: seat.name, team: seat.team })), startedAt: this.now(),
    });
    room.tickTime = performance.now();
    room.accumulator = 0;
    room.simSteps = 0;
    this.io.to(room.code).emit('match:start', match);
    this.broadcast(room);
    this.broadcastGame(room);
    if (this.runLoop) this.startLoop(room);
  }

  startLoop(room) {
    if (room.ticker) return;
    const fixedStep = 1 / 60;
    room.ticker = this.setInterval(() => {
      const now = performance.now();
      const elapsed = Math.max(0, Math.min(.25, (now - room.tickTime) / 1000));
      room.tickTime = now;
      room.accumulator = Math.min(.25, room.accumulator + elapsed);
      let count = 0;
      while (room.accumulator >= fixedStep && count < 6 && room.sim && room.sim.status === 'running') {
        room.sim.step(fixedStep);
        room.accumulator -= fixedStep;
        room.simSteps += 1;
        count += 1;
        if (room.simSteps % 3 === 0) this.broadcastGame(room);
      }
      if (room.sim && room.sim.status === 'ended') this.finishMatch(room);
    }, 5);
    if (room.ticker && typeof room.ticker.unref === 'function') room.ticker.unref();
  }

  finishMatch(room) {
    if (room.status !== 'started' || !room.sim) return;
    if (room.ticker) { this.clearInterval(room.ticker); room.ticker = null; }
    this.broadcastGame(room);
    this.io.to(room.code).emit('match:ended', room.sim.result);
    // The room goes back to the lobby with the same players and teams, so the
    // host can start a rematch after everyone marks Ready again.
    room.lastResult = room.sim.result;
    room.status = 'lobby';
    room.sim = null;
    room.match = null;
    room.slots.forEach((seat) => { seat.ready = false; seat.lastActionSeq = -1; });
    this.broadcast(room);
  }

  // A running match is forfeited when a team has no players left in the room
  // (everyone left or their 30-second reservations expired).
  checkForfeit(room) {
    if (room.status !== 'started' || !room.sim || room.sim.status !== 'running') return;
    const countA = this.teamCount(room, 'A');
    const countB = this.teamCount(room, 'B');
    if (countA > 0 && countB > 0) return;
    if (countA === 0 && countB === 0) return;
    room.sim.finish(countA > 0 ? 0 : 1);
    if (room.sim.result) room.sim.result.forfeit = true;
    this.finishMatch(room);
  }

  broadcastGame(room) {
    if (room.sim) this.io.to(room.code).emit('game:state', room.sim.snapshot());
  }

  gameInput(socket, payload) {
    const link = this.socketPlayers.get(socket.id);
    if (!link || !isRecord(payload) || !hasOnlyKeys(payload, CLIENT_INPUT_KEYS)
      || !Number.isSafeInteger(payload.seq) || payload.seq < 0
      || !['l', 'r', 'j', 'f', 'c', 'cu', 'cd', 'aiming'].every((key) => isBool01(payload[key]))
      || !Number.isFinite(payload.aim) || payload.aim < -1.1 || payload.aim > 1.1
      || (payload.dir !== -1 && payload.dir !== 1)) {
      this.fail(socket, link ? 'INVALID_INPUT' : 'NOT_IN_ROOM'); return;
    }
    const { room, slot } = this.getLinked(link);
    if (!room || !slot || !slot.connected || slot.socketId !== socket.id || room.status !== 'started' || !room.sim || room.sim.status !== 'running') {
      this.fail(socket, 'MATCH_NOT_RUNNING'); return;
    }
    const input = {
      l: asBool(payload.l) ? 1 : 0, r: asBool(payload.r) ? 1 : 0,
      j: asBool(payload.j) ? 1 : 0, f: asBool(payload.f) ? 1 : 0, c: asBool(payload.c) ? 1 : 0,
      cu: asBool(payload.cu) ? 1 : 0, cd: asBool(payload.cd) ? 1 : 0,
      aim: payload.aim, dir: payload.dir, aiming: asBool(payload.aiming) ? 1 : 0,
    };
    if (!room.sim.setInput(slot.playerId, input, payload.seq)) this.fail(socket, 'STALE_INPUT');
  }

  gameAction(socket, payload) {
    const link = this.socketPlayers.get(socket.id);
    if (!link || !isRecord(payload) || typeof payload.action !== 'string' || !ACTION_KEYS[payload.action]
      || !hasOnlyKeys(payload, ACTION_KEYS[payload.action]) || !Number.isSafeInteger(payload.seq) || payload.seq < 0
      || (payload.action === 'grenade' && (!Number.isFinite(payload.angle) || payload.angle < -.25 || payload.angle > 1.35 || !Number.isFinite(payload.power) || payload.power < .5 || payload.power > 1.1))) {
      this.fail(socket, link ? 'INVALID_ACTION' : 'NOT_IN_ROOM'); return;
    }
    const { room, slot } = this.getLinked(link);
    if (!room || !slot || !slot.connected || slot.socketId !== socket.id || room.status !== 'started' || !room.sim || room.sim.status !== 'running') {
      this.fail(socket, 'MATCH_NOT_RUNNING'); return;
    }
    if (payload.seq <= slot.lastActionSeq) { this.fail(socket, 'STALE_ACTION'); return; }
    slot.lastActionSeq = payload.seq;
    const args = payload.action === 'grenade' ? { angle: payload.angle, power: payload.power } : {};
    if (!room.sim.queueAction(slot.playerId, payload.action, args)) this.fail(socket, 'INVALID_ACTION');
  }

  getLinked(link) {
    const room = this.rooms.get(link.roomCode);
    const slot = room && room.slots.find((seat) => seat.slotId === link.slotId);
    return { room, slot };
  }

  leaveRoom(socket, payload) {
    if (payload !== undefined && (!isRecord(payload) || Object.keys(payload).length !== 0)) { this.fail(socket, 'INVALID_REQUEST'); return; }
    const link = this.socketPlayers.get(socket.id);
    if (!link) return;
    this.removePlayer(link.roomCode, link.slotId, socket.id);
    socket.leave(link.roomCode);
    this.socketPlayers.delete(socket.id);
    this.eventWindows.delete(`${socket.id}:room:leave`);
  }

  disconnect(socketId) {
    this.eventWindows.forEach((_value, key) => { if (key.startsWith(`${socketId}:`)) this.eventWindows.delete(key); });
    const link = this.socketPlayers.get(socketId);
    if (!link) return;
    const { room, slot } = this.getLinked(link);
    this.socketPlayers.delete(socketId);
    if (!room || !slot || slot.socketId !== socketId) return;
    slot.connected = false;
    slot.ready = false;
    slot.socketId = null;
    if (room.sim && room.status === 'started') room.sim.disconnect(slot.playerId);
    const expectedPlayerId = slot.playerId;
    slot.reservationTimer = this.setTimer(() => this.expireReservation(room.code, room.id, slot.slotId, expectedPlayerId), RESERVATION_MS);
    if (slot.reservationTimer && typeof slot.reservationTimer.unref === 'function') slot.reservationTimer.unref();
    this.ensureHost(room);
    this.broadcast(room);
    if (room.sim) this.broadcastGame(room);
  }

  expireReservation(code, roomId, slotId, expectedPlayerId) {
    const room = this.rooms.get(code);
    if (!room || room.id !== roomId) return;
    const slot = room.slots.find((seat) => seat.slotId === slotId);
    if (!slot || slot.connected || slot.playerId !== expectedPlayerId) return;
    slot.reservationTimer = null;
    this.clearSlot(slot);
    this.ensureHost(room);
    if (room.slots.every((seat) => seat.playerId === null)) { this.deleteRoom(room); return; }
    this.broadcast(room);
    this.checkForfeit(room);
  }

  removePlayer(code, slotId, socketId) {
    const room = this.rooms.get(code);
    if (!room) return;
    const slot = room.slots.find((seat) => seat.slotId === slotId);
    if (!slot || slot.socketId !== socketId) return;
    if (slot.reservationTimer) this.clearTimer(slot.reservationTimer);
    if (room.sim && slot.connected) room.sim.disconnect(slot.playerId);
    this.clearSlot(slot);
    this.ensureHost(room);
    if (room.slots.every((seat) => seat.playerId === null)) { this.deleteRoom(room); return; }
    this.broadcast(room);
    if (room.sim) this.broadcastGame(room);
    this.checkForfeit(room);
  }

  clearSlot(slot) {
    slot.playerId = null; slot.tokenHash = null; slot.name = null; slot.socketId = null;
    slot.connected = false; slot.ready = false; slot.reservationTimer = null; slot.lastActionSeq = -1;
  }

  ensureHost(room) {
    if (room.hostId && room.slots.some((seat) => seat.playerId === room.hostId)) return;
    const successor = room.slots.find((seat) => seat.connected && seat.playerId !== null);
    room.hostId = successor ? successor.playerId : null;
  }

  deleteRoom(room) {
    if (room.ticker) { this.clearInterval(room.ticker); room.ticker = null; }
    for (const seat of room.slots) if (seat.reservationTimer) this.clearTimer(seat.reservationTimer);
    this.rooms.delete(room.code);
  }

  snapshot(room) {
    const slots = room.slots.map((seat) => ({
      slotId: seat.slotId, number: seat.number, team: seat.team, position: seat.position,
      playerId: seat.playerId, name: seat.name,
      state: seat.playerId === null ? 'open' : seat.connected ? 'connected' : 'disconnected',
      ready: seat.connected && seat.ready, isHost: seat.playerId !== null && seat.playerId === room.hostId,
    }));
    return {
      id: room.id, code: room.code, status: room.status, mapIndex: room.mapIndex, mapName: MAP_NAMES[room.mapIndex],
      playerCount: slots.filter((seat) => seat.state === 'connected').length, capacity: room.capacity,
      maxCapacity: this.maxPlayers, teamSizes: { A: room.teamASize, B: room.teamBSize },
      teamCounts: {
        A: slots.filter((seat) => seat.team === 'A' && seat.state === 'connected').length,
        B: slots.filter((seat) => seat.team === 'B' && seat.state === 'connected').length,
      },
      teamOccupied: {
        A: slots.filter((seat) => seat.team === 'A' && seat.state !== 'open').length,
        B: slots.filter((seat) => seat.team === 'B' && seat.state !== 'open').length,
      },
      slots,
      match: room.match,
    };
  }

  broadcast(room) { this.io.to(room.code).emit('room:update', this.snapshot(room)); }
}

module.exports = {
  LobbyManager, MAP_NAMES, RESERVATION_MS, normalizeRoomCode, normalizeMaxPlayers,
  MIN_ROOM_PLAYERS, MAX_ALLOWED_PLAYERS, DEFAULT_MAX_ROOM_PLAYERS,
};
