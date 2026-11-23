'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
let socketClient = null;
let createServer = null;
try { socketClient = require('socket.io-client').io; } catch (_error) { /* Installed by the project's development dependencies. */ }
try { createServer = require('../index').createServer; } catch (_error) { /* The Socket.IO package is required for this real-server test. */ }

function waitFor(socket, event, predicate = () => true, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(event, handler); reject(new Error(`Timed out waiting for ${event}`)); }, timeoutMs);
    const handler = (value) => {
      if (!predicate(value)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(value);
    };
    socket.on(event, handler);
  });
}

test('real Socket.IO clients create a 3v2 room, ready, start, and receive server movement', {
  skip: socketClient && createServer ? false : 'socket.io and socket.io-client are not installed in this offline environment',
}, async () => {
  const instance = createServer({ maxPlayers: 6 });
  const { server, io } = instance;
  const clients = [];
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    const url = `http://127.0.0.1:${address.port}`;
    for (let i = 0; i < 5; i += 1) {
      const client = socketClient(url, { transports: ['websocket'], reconnection: false, timeout: 5000 });
      clients.push(client);
      await waitFor(client, 'connect');
    }

    const creatorJoined = waitFor(clients[0], 'room:joined');
    clients[0].emit('room:create', { mapIndex: 0, teamASize: 3, teamBSize: 2 });
    const host = await creatorJoined;
    assert.equal(host.room.capacity, 5);
    const members = [host];
    for (let i = 1; i < clients.length; i += 1) {
      const joinedEvent = waitFor(clients[i], 'room:joined');
      clients[i].emit('room:join', { code: host.room.code, ...(i === 1 ? { team: 'A' } : {}) });
      members.push(await joinedEvent);
      if (i === 1) {
        assert.equal(members[i].room.slots.find((slot) => slot.playerId === members[i].playerId).team, 'A');
        const updates = [clients[0], clients[1]].map((client) => waitFor(client, 'room:update', (room) =>
          room.slots.some((slot) => slot.playerId === members[i].playerId && slot.team === 'B')));
        clients[i].emit('player:team', { team: 'B' });
        const changedRooms = await Promise.all(updates);
        assert.ok(changedRooms.every((room) => room.teamCounts.B === 1));
      }
    }
    assert.deepEqual(members[4].room.slots.map((slot) => slot.team), ['A', 'A', 'A', 'B', 'B']);
    assert.equal(members[4].room.teamCounts.A, 3);
    assert.equal(members[4].room.teamCounts.B, 2);

    for (let i = 0; i < clients.length; i += 1) {
      const update = waitFor(clients[0], 'room:update', (room) => room.slots.filter((slot) => slot.ready).length === i + 1);
      clients[i].emit('player:ready', { ready: true });
      await update;
    }
    const starts = clients.map((client) => waitFor(client, 'match:start'));
    clients[0].emit('match:start', {});
    const startPayloads = await Promise.all(starts);
    assert.ok(startPayloads.every((payload) => JSON.stringify(payload) === JSON.stringify(startPayloads[0])));

    const lastStates = new Map();
    for (const client of clients) client.on('game:state', (state) => lastStates.set(client.id, state));
    const initialWaitStart = Date.now();
    while (lastStates.size < clients.length && Date.now() - initialWaitStart < 3000) await new Promise((r) => setTimeout(r, 20));
    const hostUid = host.playerId;
    const initial = lastStates.get(clients[0].id);
    assert.ok(initial, 'initial authoritative snapshot received');
    const before = initial.players.find((player) => player.uid === hostUid);
    assert.ok(before);

    const movedPromise = new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('No movement snapshot received')), 4000);
      for (const client of clients) {
        client.on('game:state', (state) => {
          const player = state.players.find((row) => row.uid === hostUid);
          if (player && (Math.abs(player.x - before.x) > 10 || Math.abs(player.y - before.y) > 10)) {
            clearTimeout(deadline);
            resolve(state);
          }
        });
      }
    });
    clients[0].emit('game:input', {
      seq: 1, l: false, r: true, j: true, f: false, c: false, cu: false, cd: false,
      aim: 0, dir: 1, aiming: false,
    });
    const moved = await movedPromise;
    assert.ok(Math.abs(moved.players.find((player) => player.uid === hostUid).x - before.x) > 10
      || Math.abs(moved.players.find((player) => player.uid === hostUid).y - before.y) > 10);
  } finally {
    for (const client of clients) client.disconnect();
    await new Promise((resolve) => io.close(resolve));
  }
});
