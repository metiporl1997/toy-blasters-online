'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { LobbyManager, RESERVATION_MS, normalizeMaxPlayers } = require('../lobby');

class FakeSocket {
  constructor(id) { this.id = id; this.handlers = new Map(); this.outbox = []; this.joinedRooms = new Set(); }
  on(event, handler) { if (!this.handlers.has(event)) this.handlers.set(event, []); this.handlers.get(event).push(handler); }
  emit(event, payload) { this.outbox.push({ event, payload }); return true; }
  clientEmit(event, payload) { for (const handler of this.handlers.get(event) || []) handler(payload); }
  join(room) { this.joinedRooms.add(room); }
  leave(room) { this.joinedRooms.delete(room); }
  latest(event) { return [...this.outbox].reverse().find((item) => item.event === event); }
  take(event) { const found = this.outbox.filter((item) => item.event === event); this.outbox = this.outbox.filter((item) => item.event !== event); return found; }
}
class FakeIO {
  constructor() { this.sockets = new Map(); }
  register(socket) { this.sockets.set(socket.id, socket); }
  to(room) {
    return { emit: (event, payload) => {
      for (const socket of this.sockets.values()) if (socket.joinedRooms.has(room)) socket.emit(event, structuredClone(payload));
    } };
  }
}
class FakeTimers {
  constructor() { this.tasks = []; this.nextId = 1; }
  setTimeout = (fn, delay) => { const task = { id: this.nextId++, fn, delay, cleared: false }; this.tasks.push(task); return task; };
  clearTimeout = (task) => { if (task) task.cleared = true; };
  run(delay) { for (const task of this.tasks.filter((item) => !item.cleared && item.delay === delay)) { task.cleared = true; task.fn(); } }
}
let sequence = 0;
function makeFixture(maxPlayers = 6) {
  const io = new FakeIO(); const timers = new FakeTimers();
  const manager = new LobbyManager(io, {
    maxPlayers, runLoop: false,
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    randomUUID: () => `server-id-${++sequence}`,
    randomBytes: (length) => Buffer.alloc(length, sequence + 1),
  });
  function connect(id) { const socket = new FakeSocket(id); io.register(socket); manager.attachSocket(socket); return socket; }
  return { io, manager, timers, connect };
}
function create(f, socket, mapIndex = 0, sizes = {}) {
  socket.clientEmit('room:create', { mapIndex, ...sizes });
  const joined = socket.latest('room:joined');
  assert.ok(joined, 'creator receives room:joined');
  return joined.payload;
}
function join(socket, code, playerToken) {
  const payload = { code };
  if (playerToken !== undefined) payload.playerToken = playerToken;
  socket.clientEmit('room:join', payload);
  return socket.latest('room:joined');
}

test('server capacity accepts only integer values within the configured range', () => {
  assert.equal(normalizeMaxPlayers(8), 8);
  assert.equal(normalizeMaxPlayers('12'), 12);
  for (const invalid of ['1', '13', '8.5', '8players', '', null]) assert.throws(() => normalizeMaxPlayers(invalid));
});

test('creates a unique five-character room with a conservative configurable capacity', () => {
  const f = makeFixture(6); const host = f.connect('host');
  const result = create(f, host, 2);
  assert.match(result.room.code, /^[A-HJ-NP-Z2-9]{5}$/);
  assert.equal(result.room.mapIndex, 2);
  assert.equal(result.room.capacity, 6);
  assert.equal(result.room.maxCapacity, 6);
  assert.deepEqual(result.room.teamSizes, { A: 3, B: 3 });
  assert.equal(result.room.playerCount, 1);
  assert.equal(result.room.slots[0].team, 'A');
  assert.equal(result.room.slots[0].isHost, true);
  assert.ok(result.playerToken.length >= 40);
  assert.equal(f.manager.rooms.size, 1);
});

test('supports a 3v2 room, assigns seats server-side, and rejects a sixth player', () => {
  const f = makeFixture(6); const host = f.connect('host');
  const initial = create(f, host, 0, { teamASize: 3, teamBSize: 2 }).room;
  const players = [host];
  for (let i = 1; i < 5; i += 1) { const socket = f.connect(`p${i}`); players.push(socket); assert.ok(join(socket, initial.code)); }
  const room = f.manager.snapshot(f.manager.rooms.get(initial.code));
  assert.deepEqual(room.slots.map((slot) => slot.team), ['A', 'A', 'A', 'B', 'B']);
  assert.equal(room.slots.filter((slot) => slot.team === 'A' && slot.playerId).length, 3);
  assert.equal(room.slots.filter((slot) => slot.team === 'B' && slot.playerId).length, 2);
  assert.equal(room.playerCount, 5);
  const extra = f.connect('extra');
  extra.clientEmit('room:join', { code: initial.code, team: 'A', host: true });
  assert.equal(extra.latest('room:error').payload.code, 'INVALID_REQUEST');
  extra.clientEmit('room:join', { code: initial.code });
  assert.equal(extra.latest('room:error').payload.code, 'ROOM_FULL');
});

test('host may reduce a room only when occupied seats fit and cannot exceed server maximum', () => {
  const f = makeFixture(6); const host = f.connect('host');
  const initial = create(f, host).room;
  host.clientEmit('room:settings', { mapIndex: 1, teamASize: 3, teamBSize: 2 });
  let room = f.manager.snapshot(f.manager.rooms.get(initial.code));
  assert.equal(room.capacity, 5);
  assert.deepEqual(room.teamSizes, { A: 3, B: 2 });
  const guestA = f.connect('a2'); join(guestA, initial.code);
  const guestB = f.connect('b1'); join(guestB, initial.code);
  host.clientEmit('room:settings', { mapIndex: 1, teamASize: 1, teamBSize: 2 });
  assert.equal(host.latest('room:error').payload.code, 'SLOTS_OCCUPIED');
  host.clientEmit('room:settings', { mapIndex: 1, teamASize: 6, teamBSize: 1 });
  assert.equal(host.latest('room:error').payload.code, 'INVALID_SETTINGS');
  room = f.manager.snapshot(f.manager.rooms.get(initial.code));
  assert.equal(room.capacity, 5);
});

test('rejects invalid codes, non-host settings, and duplicate active reconnection tokens', () => {
  const f = makeFixture(6); const host = f.connect('host');
  const { room, playerToken } = create(f, host);
  const outsider = f.connect('outsider');
  outsider.clientEmit('room:join', { code: 'bad!!' });
  assert.equal(outsider.latest('room:error').payload.code, 'INVALID_CODE');
  outsider.clientEmit('room:join', { code: room.code, playerToken });
  assert.equal(outsider.latest('room:error').payload.code, 'SLOT_ACTIVE');
  const guest = f.connect('guest'); join(guest, room.code);
  guest.clientEmit('room:settings', { mapIndex: 1, teamASize: 3, teamBSize: 3 });
  assert.equal(guest.latest('room:error').payload.code, 'HOST_ONLY');
  assert.equal(f.manager.rooms.get(room.code).mapIndex, 0);
});

test('requires every configured seat ready and sends the same match start to all real players', () => {
  const f = makeFixture(6); const host = f.connect('host');
  const created = create(f, host, 3, { teamASize: 2, teamBSize: 2 });
  const players = [host];
  for (let i = 1; i < 4; i += 1) { const socket = f.connect(`p${i}`); join(socket, created.room.code); players.push(socket); }
  host.clientEmit('match:start', {});
  assert.equal(host.latest('room:error').payload.code, 'PLAYERS_NOT_READY');
  players.forEach((socket) => socket.clientEmit('player:ready', { ready: true }));
  host.clientEmit('match:start', {});
  const deliveries = players.map((socket) => socket.take('match:start'));
  assert.ok(deliveries.every((events) => events.length === 1));
  const payloads = deliveries.map((events) => events[0].payload);
  assert.ok(payloads.every((payload) => JSON.stringify(payload) === JSON.stringify(payloads[0])));
  assert.equal(payloads[0].mapName, 'Warehouse');
  assert.deepEqual(payloads[0].settings.teams, { A: 2, B: 2 });
  assert.equal(payloads[0].settings.durationSeconds, 300);
  assert.equal(f.manager.rooms.get(created.room.code).status, 'started');
  assert.ok(f.manager.rooms.get(created.room.code).sim.P.every((p) => p.connected));
  players[3].clientEmit('room:leave');
  const lateJoiner = f.connect('late-joiner');
  lateJoiner.clientEmit('room:join', { code: created.room.code });
  assert.equal(lateJoiner.latest('room:error').payload.code, 'MATCH_ALREADY_STARTED');
});

test('game inputs pass through the lobby to identical authoritative snapshots for every client', () => {
  const f = makeFixture(2); const host = f.connect('host');
  const created = create(f, host, 0, { teamASize: 1, teamBSize: 1 });
  const guest = f.connect('guest'); const guestJoin = join(guest, created.room.code);
  host.clientEmit('player:ready', { ready: true }); guest.clientEmit('player:ready', { ready: true });
  host.clientEmit('match:start', {});
  const room = f.manager.rooms.get(created.room.code);
  const player = room.sim.player(created.playerId);
  const startX = player.x;
  host.clientEmit('game:input', {
    seq: 1, l: false, r: true, j: false, f: false, c: false, cu: false, cd: false,
    aim: 0, dir: 1, aiming: false,
  });
  for (let i = 0; i < 30; i += 1) room.sim.step(1 / 60);
  f.manager.broadcastGame(room);
  const hostState = host.latest('game:state').payload;
  const guestState = guest.latest('game:state').payload;
  const hostPlayer = hostState.players.find((row) => row.uid === created.playerId);
  const guestPlayer = guestState.players.find((row) => row.uid === created.playerId);
  assert.ok(hostPlayer.x > startX + 10, 'the input changes server-simulated position');
  assert.equal(guestState.players.find((row) => row.uid === guestJoin.payload.playerId).uid, guestJoin.payload.playerId);
  assert.deepEqual(guestPlayer, hostPlayer, 'both clients receive the same authoritative player state');
});

test('lobby match lifecycle removes a disconnect, restores it before expiry, and broadcasts final results', () => {
  const f = makeFixture(2); const host = f.connect('host');
  const created = create(f, host, 0, { teamASize: 1, teamBSize: 1 });
  const guest = f.connect('guest'); const guestJoin = join(guest, created.room.code);
  host.clientEmit('player:ready', { ready: true }); guest.clientEmit('player:ready', { ready: true });
  host.clientEmit('match:start', {});
  const room = f.manager.rooms.get(created.room.code);
  guest.clientEmit('disconnect');
  assert.equal(room.sim.player(guestJoin.payload.playerId).connected, false);
  assert.equal(room.sim.snapshot().players.find((row) => row.uid === guestJoin.payload.playerId).connected, false);

  const reconnected = f.connect('guest-reconnected');
  const resumed = join(reconnected, created.room.code, guestJoin.payload.playerToken);
  assert.equal(resumed.payload.playerId, guestJoin.payload.playerId);
  assert.ok(reconnected.latest('match:resume'));
  assert.ok(reconnected.latest('match:resume').payload.state.players.some((row) => row.uid === guestJoin.payload.playerId));
  assert.equal(room.sim.player(guestJoin.payload.playerId).connected, true);

  room.sim.player(created.playerId).k = 30;
  room.sim.step(1 / 60);
  f.manager.finishMatch(room);
  assert.equal(room.status, 'lobby');
  assert.equal(room.sim, null);
  assert.equal(room.match, null);
  assert.ok(room.slots.every((slot) => !slot.ready));
  assert.ok(host.latest('match:ended'));
  assert.ok(reconnected.latest('match:ended'));
  assert.equal(reconnected.latest('match:ended').payload.w, 0);
  const firstMatchId = resumed.payload.room.match.matchId;
  host.clientEmit('player:ready', { ready: true });
  reconnected.clientEmit('player:ready', { ready: true });
  host.clientEmit('match:start', {});
  assert.equal(room.status, 'started');
  assert.notEqual(room.match.matchId, firstMatchId);
});

test('players choose or switch teams, server enforces seats, and all clients receive the change', () => {
  const f = makeFixture(6); const host = f.connect('host');
  const created = create(f, host, 0, { teamASize: 2, teamBSize: 2 });
  const first = f.connect('first');
  first.clientEmit('room:join', { code: created.room.code, team: 'A' });
  const firstJoin = first.latest('room:joined').payload;
  assert.equal(firstJoin.room.slots.find((seat) => seat.playerId === firstJoin.playerId).team, 'A');
  const second = f.connect('second');
  second.clientEmit('room:join', { code: created.room.code, team: 'B' });
  const secondJoin = second.latest('room:joined').payload;
  first.clientEmit('player:ready', { ready: true });
  first.clientEmit('player:team', { team: 'B' });
  let room = f.manager.snapshot(f.manager.rooms.get(created.room.code));
  const moved = room.slots.find((seat) => seat.playerId === firstJoin.playerId);
  assert.equal(moved.team, 'B');
  assert.equal(moved.ready, false, "a team change clears that player's ready state");
  assert.equal(room.teamCounts.A, 1);
  assert.equal(room.teamCounts.B, 2);
  for (const socket of [host, first, second]) {
    const update = socket.latest('room:update');
    assert.ok(update, 'team changes are broadcast to every lobby client');
    assert.equal(update.payload.slots.find((seat) => seat.playerId === firstJoin.playerId).team, 'B');
  }
  const fullTeamAttempt = f.connect('full-team');
  fullTeamAttempt.clientEmit('room:join', { code: created.room.code, team: 'B' });
  assert.equal(fullTeamAttempt.latest('room:error').payload.code, 'TEAM_FULL');
  fullTeamAttempt.clientEmit('room:join', { code: created.room.code });
  assert.equal(fullTeamAttempt.latest('room:joined').payload.room.slots.find((seat) => seat.playerId === fullTeamAttempt.latest('room:joined').payload.playerId).team, 'A');
  room = f.manager.snapshot(f.manager.rooms.get(created.room.code));
  assert.deepEqual(room.teamCounts, { A: 2, B: 2 });
  assert.equal(room.playerCount, 4);
});

test('host can start with partial capacity only when both teams are represented and all present players are ready', () => {
  const f = makeFixture(8); const host = f.connect('host');
  const created = create(f, host, 0, { teamASize: 4, teamBSize: 4 });
  assert.equal(created.room.capacity, 8);
  const guest = f.connect('guest');
  guest.clientEmit('room:join', { code: created.room.code, team: 'A' });
  host.clientEmit('player:ready', { ready: true });
  guest.clientEmit('player:ready', { ready: true });
  host.clientEmit('match:start', {});
  assert.equal(host.latest('room:error').payload.code, 'TEAM_EMPTY');
  guest.clientEmit('player:team', { team: 'B' });
  host.clientEmit('match:start', {});
  assert.equal(host.latest('room:error').payload.code, 'PLAYERS_NOT_READY');
  guest.clientEmit('player:ready', { ready: true });
  guest.clientEmit('match:start', {});
  assert.equal(guest.latest('room:error').payload.code, 'HOST_ONLY');
  host.clientEmit('match:start', {});
  const room = f.manager.rooms.get(created.room.code);
  assert.equal(room.status, 'started');
  assert.equal(room.capacity, 8);
  assert.deepEqual(room.match.settings.teams, { A: 1, B: 1 });
  assert.equal(room.sim.P.length, 2, 'empty seats do not create bots');
});

test('match is forfeited if a reserved disconnect expires and empties a team', () => {
  const f = makeFixture(2); const host = f.connect('host');
  const created = create(f, host, 0, { teamASize: 1, teamBSize: 1 });
  const guest = f.connect('guest');
  guest.clientEmit('room:join', { code: created.room.code, team: 'B' });
  host.clientEmit('player:ready', { ready: true }); guest.clientEmit('player:ready', { ready: true });
  host.clientEmit('match:start', {});
  guest.clientEmit('disconnect');
  assert.equal(f.manager.rooms.get(created.room.code).status, 'started', 'reserved seat remains during reconnect window');
  f.timers.run(RESERVATION_MS);
  const room = f.manager.rooms.get(created.room.code);
  assert.equal(room.status, 'lobby');
  assert.equal(room.sim, null);
  assert.ok(host.latest('match:ended'));
  assert.equal(host.latest('match:ended').payload.forfeit, true);
});

test('reconnects to the same reserved slot before 30 seconds and clears readiness', () => {
  const f = makeFixture(2); const host = f.connect('host');
  const created = create(f, host, 0, { teamASize: 1, teamBSize: 1 });
  host.clientEmit('player:ready', { ready: true });
  host.clientEmit('disconnect');
  assert.equal(f.manager.rooms.get(created.room.code).slots[0].connected, false);
  const reconnect = f.connect('host-reconnected');
  const joined = join(reconnect, created.room.code, created.playerToken);
  assert.equal(joined.payload.playerId, created.playerId);
  assert.equal(joined.payload.room.slots[0].team, 'A');
  assert.equal(joined.payload.room.slots[0].isHost, true);
  assert.equal(joined.payload.room.slots[0].ready, false);
  f.timers.run(RESERVATION_MS);
  assert.equal(f.manager.rooms.get(created.room.code).slots[0].playerId, created.playerId);
});

test('releases the slot at 30 seconds and removes a room after its final reservation expires', () => {
  const f = makeFixture(2); const host = f.connect('host');
  const created = create(f, host, 0, { teamASize: 1, teamBSize: 1 });
  host.clientEmit('disconnect');
  assert.equal(f.manager.rooms.has(created.room.code), true);
  f.timers.run(RESERVATION_MS);
  assert.equal(f.manager.rooms.has(created.room.code), false);
  const reconnect = f.connect('late-reconnect');
  reconnect.clientEmit('room:join', { code: created.room.code, playerToken: created.playerToken });
  assert.equal(reconnect.latest('room:error').payload.code, 'ROOM_NOT_FOUND');
});

test('promotes a connected host after the original host reservation expires', () => {
  const f = makeFixture(2); const host = f.connect('host');
  const created = create(f, host, 0, { teamASize: 1, teamBSize: 1 });
  const guest = f.connect('guest'); join(guest, created.room.code);
  host.clientEmit('disconnect'); f.timers.run(RESERVATION_MS);
  const room = f.manager.rooms.get(created.room.code);
  assert.equal(room.hostId, room.slots[1].playerId);
  assert.equal(room.slots[1].team, 'B');
  assert.equal(f.manager.snapshot(room).slots[1].isHost, true);
});

test('removes explicitly empty rooms and rate limits room creation events', () => {
  const f = makeFixture(2); const host = f.connect('host');
  const created = create(f, host, 0, { teamASize: 1, teamBSize: 1 });
  host.clientEmit('room:leave');
  assert.equal(f.manager.rooms.has(created.room.code), false);
  const limited = f.connect('limited');
  for (let i = 0; i < 6; i += 1) limited.clientEmit('room:create', { mapIndex: 0 });
  assert.equal(limited.latest('room:error').payload.code, 'RATE_LIMITED');
});
