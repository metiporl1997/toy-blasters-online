'use strict';

const crypto = require('node:crypto');

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAP_NAMES = ['City Ruins', 'Military Base', 'Desert', 'Warehouse'];
const RESERVATION_MS = 30_000;
const TEAM_SLOTS = [
  { team: 'A', position: 1 },
  { team: 'A', position: 2 },
  { team: 'B', position: 1 },
  { team: 'B', position: 2 },
];
const EVENT_LIMITS = {
  'room:create': { max: 5, windowMs: 60_000 },
  'room:join': { max: 12, windowMs: 60_000 },
  'player:ready': { max: 20, windowMs: 10_000 },
  'room:settings': { max: 10, windowMs: 60_000 },
  'match:start': { max: 4, windowMs: 30_000 },
  'room:leave': { max: 10, windowMs: 60_000 },
};

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function normalizeRoomCode(value) {
  if (typeof value !== 'string' || value.length > 16) return null;
  const code = value.trim().toUpperCase();
  return /^[A-HJ-NP-Z2-9]{5}$/.test(code) ? code : null;
}

function tokenDigest(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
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
    this.randomBytes = options.randomBytes || crypto.randomBytes;
    this.randomUUID = options.randomUUID || crypto.randomUUID;
  }

  attachSocket(socket) {
    for (const [event, handler] of Object.entries({
      'room:create': (payload) => this.createRoom(socket, payload),
      'room:join': (payload) => this.joinRoom(socket, payload),
      'player:ready': (payload) => this.setReady(socket, payload),
      'room:settings': (payload) => this.setSettings(socket, payload),
      'match:start': (payload) => this.startMatch(socket, payload),
      'room:leave': (payload) => this.leaveRoom(socket, payload),
    })) {
      socket.on(event, (payload) => {
        if (!this.consumeRate(socket.id, event)) {
          this.fail(socket, 'RATE_LIMITED');
          return;
        }
        try {
          handler(payload);
        } catch (_error) {
          this.fail(socket, 'SERVER_ERROR');
        }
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

  fail(socket, code) {
    socket.emit('room:error', { code });
  }

  generateRoomCode() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const bytes = this.randomBytes(5);
      let code = '';
      for (let i = 0; i < 5; i += 1) {
        code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
      }
      if (!this.rooms.has(code)) return code;
    }
    throw new Error('Unable to allocate a unique room code');
  }

  createRoom(socket, payload) {
    if (!isRecord(payload) || !hasOnlyKeys(payload, ['mapIndex']) || !Number.isInteger(payload.mapIndex) || payload.mapIndex < 0 || payload.mapIndex >= MAP_NAMES.length) {
      this.fail(socket, 'INVALID_SETTINGS');
      return;
    }
    if (this.socketPlayers.has(socket.id)) {
      this.fail(socket, 'ALREADY_IN_ROOM');
      return;
    }
    const code = this.generateRoomCode();
    const room = {
      id: this.randomUUID(),
      code,
      status: 'lobby',
      createdAt: this.now(),
      mapIndex: payload.mapIndex,
      hostId: null,
      match: null,
      slots: TEAM_SLOTS.map((seat, index) => ({
        slotId: this.randomUUID(),
        number: index + 1,
        team: seat.team,
        position: seat.position,
        playerId: null,
        tokenHash: null,
        name: null,
        socketId: null,
        connected: false,
        ready: false,
        reservationTimer: null,
      })),
    };
    this.rooms.set(code, room);
    const first = room.slots[0];
    const token = this.fillSlot(room, first, socket);
    room.hostId = first.playerId;
    socket.join(code);
    this.sendJoined(socket, room, first, token);
    this.broadcast(room);
  }

  joinRoom(socket, payload) {
    if (!isRecord(payload) || !hasOnlyKeys(payload, ['code', 'playerToken'])) {
      this.fail(socket, 'INVALID_REQUEST');
      return;
    }
    const code = normalizeRoomCode(payload.code);
    if (!code) {
      this.fail(socket, 'INVALID_CODE');
      return;
    }
    const room = this.rooms.get(code);
    if (!room) {
      this.fail(socket, 'ROOM_NOT_FOUND');
      return;
    }
    if (this.socketPlayers.has(socket.id)) {
      this.fail(socket, 'ALREADY_IN_ROOM');
      return;
    }

    if (Object.hasOwn(payload, 'playerToken')) {
      if (typeof payload.playerToken !== 'string' || payload.playerToken.length < 20 || payload.playerToken.length > 128) {
        this.fail(socket, 'INVALID_TOKEN');
        return;
      }
      const digest = tokenDigest(payload.playerToken);
      const slot = room.slots.find((seat) => seat.tokenHash === digest);
      if (!slot) {
        this.fail(socket, 'SLOT_EXPIRED');
        return;
      }
      if (slot.connected && slot.socketId !== socket.id) {
        this.fail(socket, 'SLOT_ACTIVE');
        return;
      }
      if (slot.reservationTimer) {
        this.clearTimer(slot.reservationTimer);
        slot.reservationTimer = null;
      }
      slot.connected = true;
      slot.ready = false;
      slot.socketId = socket.id;
      this.socketPlayers.set(socket.id, { roomCode: code, slotId: slot.slotId });
      socket.join(code);
      this.ensureHost(room);
      this.sendJoined(socket, room, slot, payload.playerToken);
      this.broadcast(room);
      return;
    }

    if (room.status !== 'lobby') {
      this.fail(socket, 'MATCH_ALREADY_STARTED');
      return;
    }
    const slot = room.slots.find((seat) => seat.playerId === null);
    if (!slot) {
      this.fail(socket, 'ROOM_FULL');
      return;
    }
    const token = this.fillSlot(room, slot, socket);
    this.ensureHost(room);
    socket.join(code);
    this.sendJoined(socket, room, slot, token);
    this.broadcast(room);
  }

  fillSlot(room, slot, socket) {
    const token = this.randomBytes(32).toString('base64url');
    slot.playerId = this.randomUUID();
    slot.tokenHash = tokenDigest(token);
    slot.name = `Player ${slot.number}`;
    slot.socketId = socket.id;
    slot.connected = true;
    slot.ready = false;
    slot.reservationTimer = null;
    this.socketPlayers.set(socket.id, { roomCode: room.code, slotId: slot.slotId });
    return token;
  }

  sendJoined(socket, room, slot, token) {
    socket.emit('room:joined', {
      room: this.snapshot(room),
      playerId: slot.playerId,
      playerToken: token,
    });
  }

  setReady(socket, payload) {
    const link = this.socketPlayers.get(socket.id);
    if (!link || !isRecord(payload) || !hasOnlyKeys(payload, ['ready']) || typeof payload.ready !== 'boolean') {
      this.fail(socket, link ? 'INVALID_REQUEST' : 'NOT_IN_ROOM');
      return;
    }
    const room = this.rooms.get(link.roomCode);
    const slot = room && room.slots.find((seat) => seat.slotId === link.slotId);
    if (!room || !slot || !slot.connected || slot.socketId !== socket.id) {
      this.fail(socket, 'NOT_IN_ROOM');
      return;
    }
    if (room.status !== 'lobby') {
      this.fail(socket, 'MATCH_ALREADY_STARTED');
      return;
    }
    slot.ready = payload.ready;
    this.broadcast(room);
  }

  setSettings(socket, payload) {
    const link = this.socketPlayers.get(socket.id);
    if (!link || !isRecord(payload) || !hasOnlyKeys(payload, ['mapIndex']) || !Number.isInteger(payload.mapIndex) || payload.mapIndex < 0 || payload.mapIndex >= MAP_NAMES.length) {
      this.fail(socket, link ? 'INVALID_SETTINGS' : 'NOT_IN_ROOM');
      return;
    }
    const room = this.rooms.get(link.roomCode);
    const slot = room && room.slots.find((seat) => seat.slotId === link.slotId);
    if (!room || !slot || !slot.connected || slot.socketId !== socket.id) {
      this.fail(socket, 'NOT_IN_ROOM');
      return;
    }
    if (slot.playerId !== room.hostId) {
      this.fail(socket, 'HOST_ONLY');
      return;
    }
    if (room.status !== 'lobby') {
      this.fail(socket, 'MATCH_ALREADY_STARTED');
      return;
    }
    room.mapIndex = payload.mapIndex;
    room.slots.forEach((seat) => { seat.ready = false; });
    this.broadcast(room);
  }

  startMatch(socket, payload) {
    const link = this.socketPlayers.get(socket.id);
    if (!isRecord(payload) || Object.keys(payload).length !== 0) {
      this.fail(socket, 'INVALID_REQUEST');
      return;
    }
    if (!link) {
      this.fail(socket, 'NOT_IN_ROOM');
      return;
    }
    const room = this.rooms.get(link.roomCode);
    const slot = room && room.slots.find((seat) => seat.slotId === link.slotId);
    if (!room || !slot || !slot.connected || slot.socketId !== socket.id) {
      this.fail(socket, 'NOT_IN_ROOM');
      return;
    }
    if (slot.playerId !== room.hostId) {
      this.fail(socket, 'HOST_ONLY');
      return;
    }
    if (room.status !== 'lobby') {
      this.fail(socket, 'MATCH_ALREADY_STARTED');
      return;
    }
    if (room.slots.length !== 4 || room.slots.some((seat) => !seat.connected || !seat.ready)) {
      this.fail(socket, 'PLAYERS_NOT_READY');
      return;
    }
    const match = {
      roomId: room.id,
      roomCode: room.code,
      mapIndex: room.mapIndex,
      mapName: MAP_NAMES[room.mapIndex],
      settings: {
        mode: 'team',
        teams: { A: 2, B: 2 },
        durationSeconds: 300,
      },
    };
    room.status = 'started';
    room.match = match;
    this.io.to(room.code).emit('match:start', match);
    this.broadcast(room);
  }

  leaveRoom(socket, payload) {
    if (payload !== undefined && (!isRecord(payload) || Object.keys(payload).length !== 0)) {
      this.fail(socket, 'INVALID_REQUEST');
      return;
    }
    const link = this.socketPlayers.get(socket.id);
    if (!link) return;
    this.removePlayer(link.roomCode, link.slotId, socket.id);
    socket.leave(link.roomCode);
    this.socketPlayers.delete(socket.id);
    this.eventWindows.delete(`${socket.id}:room:leave`);
  }

  disconnect(socketId) {
    this.eventWindows.forEach((_value, key) => {
      if (key.startsWith(`${socketId}:`)) this.eventWindows.delete(key);
    });
    const link = this.socketPlayers.get(socketId);
    if (!link) return;
    const room = this.rooms.get(link.roomCode);
    const slot = room && room.slots.find((seat) => seat.slotId === link.slotId);
    this.socketPlayers.delete(socketId);
    if (!room || !slot || slot.socketId !== socketId) return;
    slot.connected = false;
    slot.ready = false;
    slot.socketId = null;
    const expectedPlayerId = slot.playerId;
    slot.reservationTimer = this.setTimer(() => {
      this.expireReservation(room.code, room.id, slot.slotId, expectedPlayerId);
    }, RESERVATION_MS);
    if (slot.reservationTimer && typeof slot.reservationTimer.unref === 'function') slot.reservationTimer.unref();
    this.ensureHost(room);
    this.broadcast(room);
  }

  expireReservation(code, roomId, slotId, expectedPlayerId) {
    const room = this.rooms.get(code);
    if (!room || room.id !== roomId) return;
    const slot = room.slots.find((seat) => seat.slotId === slotId);
    if (!slot || slot.connected || slot.playerId !== expectedPlayerId) return;
    slot.reservationTimer = null;
    this.clearSlot(slot);
    this.ensureHost(room);
    if (room.slots.every((seat) => seat.playerId === null)) {
      this.rooms.delete(code);
      return;
    }
    this.broadcast(room);
  }

  removePlayer(code, slotId, socketId) {
    const room = this.rooms.get(code);
    if (!room) return;
    const slot = room.slots.find((seat) => seat.slotId === slotId);
    if (!slot || slot.socketId !== socketId) return;
    if (slot.reservationTimer) this.clearTimer(slot.reservationTimer);
    this.clearSlot(slot);
    this.ensureHost(room);
    if (room.slots.every((seat) => seat.playerId === null)) {
      this.rooms.delete(code);
      return;
    }
    this.broadcast(room);
  }

  clearSlot(slot) {
    slot.playerId = null;
    slot.tokenHash = null;
    slot.name = null;
    slot.socketId = null;
    slot.connected = false;
    slot.ready = false;
    slot.reservationTimer = null;
  }

  ensureHost(room) {
    if (room.hostId && room.slots.some((seat) => seat.playerId === room.hostId)) return;
    const successor = room.slots.find((seat) => seat.connected && seat.playerId !== null);
    room.hostId = successor ? successor.playerId : null;
  }

  snapshot(room) {
    const slots = room.slots.map((seat) => ({
      slotId: seat.slotId,
      number: seat.number,
      team: seat.team,
      position: seat.position,
      playerId: seat.playerId,
      name: seat.name,
      state: seat.playerId === null ? 'open' : seat.connected ? 'connected' : 'disconnected',
      ready: seat.connected && seat.ready,
      isHost: seat.playerId !== null && seat.playerId === room.hostId,
    }));
    return {
      id: room.id,
      code: room.code,
      status: room.status,
      mapIndex: room.mapIndex,
      mapName: MAP_NAMES[room.mapIndex],
      playerCount: slots.filter((seat) => seat.state === 'connected').length,
      capacity: 4,
      slots,
      match: room.match,
    };
  }

  broadcast(room) {
    this.io.to(room.code).emit('room:update', this.snapshot(room));
  }
}

module.exports = {
  LobbyManager,
  MAP_NAMES,
  RESERVATION_MS,
  normalizeRoomCode,
};
