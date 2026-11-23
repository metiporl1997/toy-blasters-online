'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { GameSimulation, MAP_NAMES, WP, buildMap } = require('../sim/game');

function makeGame(playerCount = 2, startedAt = 1000) {
  const players = Array.from({ length: playerCount }, (_, index) => ({
    uid: `p${index + 1}`, name: `Player ${index + 1}`, team: index % 2 === 0 ? 'A' : 'B',
  }));
  return new GameSimulation({ mapIndex: 0, players, teamASize: Math.ceil(playerCount / 2), teamBSize: Math.floor(playerCount / 2), startedAt, random: () => .15 });
}

test('server simulation preserves all maps and all eight weapon definitions', () => {
  assert.deepEqual(MAP_NAMES, ['City Ruins', 'Military Base', 'Desert', 'Warehouse']);
  assert.deepEqual(Object.keys(WP).sort(), ['ak', 'dual', 'gl', 'm4', 'mg', 'pistol', 'shotgun', 'sniper']);
  for (let mapIndex = 0; mapIndex < 4; mapIndex += 1) {
    const map = buildMap(mapIndex);
    assert.ok(map.PL.length > 1);
    assert.ok(map.CR.length > 0);
    assert.ok(map.LDR.length > 0);
    assert.ok(map.SP.length >= 2);
  }
  assert.ok(buildMap(0).IT0.some((item) => item[2] === 'gl'));
});

test('a reconnect snapshot does not consume events before the room broadcast', () => {
  const game = makeGame();
  game.emit('shot', { uid: 'p1', weapon: 'pistol' });
  assert.deepEqual(game.snapshot({ includeEvents: false, drainEvents: false }).events, []);
  assert.equal(game.snapshot().events[0].type, 'shot');
});

test('movement is simulated by the server from validated inputs and bounded by map physics', () => {
  const game = makeGame(); const player = game.player('p1');
  player.x = 3500; player.y = 1100; player.on = true;
  assert.equal(game.setInput(player.uid, { r: 1, l: 0, j: 0, f: 0, c: 0, cu: 0, cd: 0, aim: 0, dir: 1, aiming: 0 }, 1), true);
  const before = player.x;
  for (let i = 0; i < 30; i += 1) game.step(1 / 60);
  assert.ok(player.x > before + 50, `server player x moved from ${before} to ${player.x}`);
  assert.ok(player.x <= 4800);
  assert.equal(game.setInput(player.uid, { r: 0 }, 1), false, 'replayed sequence is rejected');
});

test('server-owned bullets apply damage and create deaths, kills and assists', () => {
  const game = makeGame(4); const shooter = game.player('p1'); const victim = game.player('p2'); const assister = game.player('p3');
  shooter.x = 1000; shooter.y = 1100; shooter.dir = 1; shooter.aa = 0; shooter.on = true; shooter.inv = 0;
  victim.x = 1100; victim.y = 1100; victim.hp = 30; victim.inv = 0;
  assister.team = 0; assister.x = 900; assister.y = 1100;
  game.damage(victim, 20, assister);
  game.shoot(shooter);
  for (let i = 0; i < 20; i += 1) game.step(1 / 60);
  assert.equal(victim.hp, 0);
  assert.equal(victim.d, 1);
  assert.equal(shooter.k, 1);
  assert.equal(assister.as, 1);
  assert.equal(shooter.sc, 100);
  assert.equal(assister.sc, 50);
});

test('dead players respawn after three server seconds with reset health and weapon state', () => {
  const game = makeGame(2, 5000); const attacker = game.player('p1'); const victim = game.player('p2');
  attacker.team = 0; victim.team = 1; victim.hp = 15; victim.inv = 0;
  game.damage(victim, 20, attacker);
  assert.equal(victim.hp, 0);
  assert.equal(victim.nextRespawn, 8000);
  for (let i = 0; i < 180; i += 1) game.step(1 / 60);
  assert.equal(victim.hp, 100);
  assert.equal(victim.d, 1);
  assert.equal(victim.g[0].t, 'pistol');
  assert.ok(game.events.some((event) => event.type === 'respawn' && event.uid === victim.uid));
});

test('server match lifecycle ends on kill limit and returns authoritative team results', () => {
  const game = makeGame(2); game.player('p1').k = 30; game.checkMatchEnd();
  assert.equal(game.status, 'ended');
  assert.equal(game.result.w, 0);
  assert.equal(game.result.a, 30);
  assert.equal(game.result.rows.length, 2);
});
