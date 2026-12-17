'use strict';
// Rules checks for the False Colours engine. Run with: node test/rules.test.js
const assert = require('assert');
const { Game, SITE_CODES, GENERATOR_CODE, QR_PREFIX } = require('../game');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (e) { console.error('✗', name); throw e; }
}

// A started game with 4 players. Returns handy helpers.
function setup(n = 4) {
  const g = new Game('1234', 0);
  const s = [];
  s.push(g.addPlayer('Host', { host: true }).secret);
  for (let i = 1; i < n; i++) s.push(g.addPlayer('P' + i).secret);
  g.handle(s[0], { type: 'start' }, 0);
  const P = (i) => g.players.get(g.sessions.get(s[i]));
  const red = s.filter((x, i) => P(i).team === 'red');
  const blue = s.filter((x, i) => P(i).team === 'blue');
  const who = (sec) => g.players.get(g.sessions.get(sec));
  return { g, s, red, blue, who };
}
// Walk-up arming: scan, hold 5 s, release.
function armAt(g, secret, site, t) {
  const r = g.handle(secret, { type: 'scan', code: QR_PREFIX + SITE_CODES[site - 1] }, t).reply;
  g.handle(secret, { type: 'holdStart', token: r.token }, t);
  g.handle(secret, { type: 'ping', token: r.token }, t + 2000);
  g.handle(secret, { type: 'ping', token: r.token }, t + 4000);
  g.handle(secret, { type: 'holdEnd', token: r.token }, t + 5000);
  return r;
}
const claim = (g, secret, site, t) => { armAt(g, secret, site, t); g.handle(secret, { type: 'trigger' }, t + 5000); };

test('teams are split evenly and each has its own codeword', () => {
  const { g, red, blue } = setup(5);
  assert.ok(Math.abs(red.length - blue.length) === 1);
  assert.notStrictEqual(g.codewords.red, g.codewords.blue);
});

test('team and codeword are hidden after the briefing', () => {
  const { g, s } = setup();
  assert.ok(g.viewFor(s[1], 1).me.team);
  assert.ok(g.viewFor(s[1], 1).me.codeword);
  g.handle(s[1], { type: 'briefed' }, 1);
  const v = g.viewFor(s[1], 2);
  assert.strictEqual(v.me.team, undefined);
  assert.strictEqual(v.me.codeword, undefined);
});

test('living players never receive colours, teams or live scores', () => {
  const { g, s, red } = setup();
  claim(g, red[0], 1, 0);
  for (const sec of s) {
    g.handle(sec, { type: 'briefed' }, 1);
    const json = JSON.stringify(g.viewFor(sec, 10000));
    assert.ok(!/"team"|"owner"|"codewords"|"scores"|"sites"/.test(json), json);
  }
});

test('scanning shows the colour, but a locked site shows only a lock', () => {
  const { g, red, blue } = setup();
  const look = (sec, t) => g.handle(sec, { type: 'scan', code: SITE_CODES[0] }, t).reply.state;
  assert.strictEqual(look(blue[0], 0), 'unclaimed');
  claim(g, red[0], 1, 0);
  assert.strictEqual(look(blue[0], 6000), 'locked');
  assert.strictEqual(look(blue[0], 5000 + 20000), 'red');
});

test('arming needs a full 5 second hold within one site screen', () => {
  const { g, red } = setup();
  const r = g.handle(red[0], { type: 'scan', code: SITE_CODES[2] }, 0).reply;
  g.handle(red[0], { type: 'holdStart', token: r.token }, 0);
  assert.throws(() => g.handle(red[0], { type: 'holdEnd', token: r.token }, 2000), /full 5 seconds/);
  assert.strictEqual(g.viewFor(red[0], 2000).me.arm, null);
});

test('the site screen times out when left untouched', () => {
  const { g, red } = setup();
  const r = g.handle(red[0], { type: 'scan', code: SITE_CODES[2] }, 0).reply;
  assert.throws(() => g.handle(red[0], { type: 'holdStart', token: r.token }, 6000), /timed out/);
  assert.throws(() => g.handle(red[0], { type: 'holdStart', token: 'made-up' }, 6000), /timed out/);
});

test('trigger works from anywhere and sets your colour', () => {
  const { g, blue } = setup();
  armAt(g, blue[0], 4, 0);
  g.handle(blue[0], { type: 'trigger' }, 60000);
  assert.strictEqual(g.sites[3].owner, 'blue');
});

test('you cannot trigger a locked site, and your arm survives', () => {
  const { g, red, blue } = setup();
  armAt(g, blue[0], 2, 0);
  claim(g, red[0], 2, 0);
  assert.strictEqual(g.viewFor(blue[0], 6000).me.arm.locked, true);
  assert.throws(() => g.handle(blue[0], { type: 'trigger' }, 6000), /locked/);
  assert.ok(g.viewFor(blue[0], 6000).me.arm);
  g.handle(blue[0], { type: 'trigger' }, 26000);
  assert.strictEqual(g.sites[1].owner, 'blue');
});

test('arms can be made on locked sites, expire, and a new arm replaces the old', () => {
  const { g, red, blue } = setup();
  claim(g, red[0], 3, 0);
  armAt(g, blue[0], 3, 6000); // locked, still armable
  armAt(g, blue[0], 5, 7000);
  assert.strictEqual(g.viewFor(blue[0], 13000).me.arm.site, 5);
  g.tick(12000 + 3 * 60000);
  assert.strictEqual(g.viewFor(blue[0], 12000 + 3 * 60000).me.arm, null);
});

test('bullets: one at a time, generator refills every 60 s', () => {
  const { g, red, blue } = setup();
  const gen = (sec, t) => g.handle(sec, { type: 'scan', code: GENERATOR_CODE }, t).reply.result;
  assert.strictEqual(gen(red[0], 0), 'taken');
  assert.strictEqual(gen(red[0], 1000), 'full');
  assert.strictEqual(gen(blue[0], 1000), 'empty');
  assert.strictEqual(gen(blue[0], 61000), 'taken');
});

test('shooting an enemy eliminates only them, without revealing teams', () => {
  const { g, red, blue, who } = setup();
  g.handle(red[0], { type: 'scan', code: GENERATOR_CODE }, 0);
  g.handle(red[0], { type: 'shoot', target: who(blue[0]).id }, 1000);
  assert.strictEqual(who(blue[0]).alive, false);
  assert.strictEqual(who(red[0]).alive, true);
  const feed = g.viewFor(red[0], 1000).feed;
  assert.ok(!/red|blue/i.test(JSON.stringify(feed.at(-1))));
});

test('a team-kill eliminates both, announced together', () => {
  const { g, red, who } = setup();
  g.handle(red[0], { type: 'scan', code: GENERATOR_CODE }, 0);
  g.handle(red[0], { type: 'shoot', target: who(red[1]).id }, 1000);
  assert.strictEqual(who(red[0]).alive, false);
  assert.strictEqual(who(red[1]).alive, false);
  assert.strictEqual(g.phase, 'over'); // that was the whole red team
  assert.strictEqual(g.result.winner, 'blue');
  assert.ok(g.events.some((e) => e.pub && e.kind === 'death' && e.names.length === 2));
});

test('eliminated players cannot act, and see everything in Ghost Mode', () => {
  const { g, red, blue, who } = setup(6);
  g.handle(red[0], { type: 'scan', code: GENERATOR_CODE }, 0);
  g.handle(red[0], { type: 'shoot', target: who(blue[0]).id }, 1000);
  assert.throws(() => g.handle(blue[0], { type: 'scan', code: SITE_CODES[0] }, 2000), /eliminated/);
  const v = g.viewFor(blue[0], 2000);
  assert.strictEqual(v.ghost, true);
  assert.strictEqual(v.teams.length, 6);
  assert.strictEqual(v.sites.length, 10);
  g.handle(blue[0], { type: 'chat', text: 'boo' }, 3000);
  assert.strictEqual(g.viewFor(blue[0], 3000).chat[0].text, 'boo');
  assert.throws(() => g.handle(red[0], { type: 'chat', text: 'hi' }, 3000), /Only ghosts/);
  assert.strictEqual(g.viewFor(red[0], 3000).chat, undefined);
});

test('holding all 10 sites wins instantly', () => {
  const { g, red } = setup();
  for (let i = 1; i <= 10; i++) claim(g, red[0], i, i * 100000);
  assert.strictEqual(g.phase, 'over');
  assert.strictEqual(g.result.winner, 'red');
  assert.match(g.result.how, /clean sweep/);
});

test('7 sites held for 60 s wins; dropping below resets the clock', () => {
  const { g, red, blue } = setup();
  g.settings.pointsTarget = 5000;
  g.endsAt = Infinity;
  let t = 0;
  for (let i = 1; i <= 7; i++) { t += 1000; claim(g, red[0], i, t); }
  g.tick(t + 5000);
  assert.ok(g.hold && g.hold.team === 'red');
  g.tick(t + 40000);
  claim(g, blue[0], 1, t + 40000);
  g.tick(t + 46000);
  assert.strictEqual(g.hold, null);
  claim(g, red[0], 1, t + 100000);
  g.tick(t + 106000);
  g.tick(t + 106000 + 59000);
  assert.strictEqual(g.phase, 'running');
  g.tick(t + 106000 + 61000);
  assert.strictEqual(g.phase, 'over');
  assert.match(g.result.how, /territory/);
});

test('points build up, are revealed periodically, and can win', () => {
  const { g, red, blue } = setup();
  g.settings.pointsTarget = 100;
  claim(g, red[0], 1, 0);
  claim(g, red[0], 2, 0);
  claim(g, blue[0], 3, 0);
  g.tick(60000);
  assert.strictEqual(g.reveal, null);
  g.tick(3 * 60000);
  assert.ok(g.viewFor(blue[0], 3 * 60000).reveal.red > 0);
  g.tick(10 * 60000);
  assert.strictEqual(g.phase, 'over');
  assert.strictEqual(g.result.winner, 'red');
});

test('time limit: most sites held wins', () => {
  const { g, red, blue } = setup();
  claim(g, blue[0], 1, 0);
  claim(g, blue[0], 2, 30000);
  claim(g, red[0], 3, 30000);
  g.settings.pointsTarget = 5000;
  g.tick(g.endsAt);
  assert.strictEqual(g.result.winner, 'blue');
  assert.match(g.result.how, /most sites/);
});

test('game over reveals every team; play again returns to the lobby', () => {
  const { g, s } = setup();
  g.handle(s[0], { type: 'end' }, 1000);
  const v = g.viewFor(s[1], 1000);
  assert.strictEqual(v.teams.length, 4);
  assert.ok(v.teams.every((x) => x.team));
  g.handle(s[0], { type: 'again' }, 2000);
  assert.strictEqual(g.phase, 'lobby');
  assert.strictEqual(g.players.size, 4);
});

test('only the host can start; debug bots work', () => {
  const g = new Game('1', 0);
  const h = g.addPlayer('Host', { host: true }).secret;
  const p = g.addPlayer('Al').secret;
  assert.throws(() => g.handle(p, { type: 'start' }, 0), /Only the host/);
  assert.throws(() => g.handle(h, { type: 'start' }, 0), /at least 4/);
  g.handle(h, { type: 'debug', on: true }, 0);
  g.handle(h, { type: 'addBot' }, 0);
  g.handle(h, { type: 'start' }, 0);
  const bot = g.viewFor(h, 0).bots[0];
  g.handle(h, { type: 'botAct', bot: bot.id, act: 'arm', arg: 4 }, 0);
  g.handle(h, { type: 'botAct', bot: bot.id, act: 'trigger' }, 0);
  assert.ok(g.sites[3].owner);
});

test('host can name sites; codes never change; names show in events', () => {
  const g = new Game('1', 0);
  const h = g.addPlayer('Host', { host: true }).secret;
  const others = [1, 2, 3].map((i) => g.addPlayer('P' + i).secret);
  assert.throws(() => g.handle(others[0], { type: 'siteName', site: 3, name: 'Kitchen' }, 0), /Only the host/);
  g.handle(h, { type: 'siteName', site: 3, name: '  Kitchen  ' }, 0);
  assert.strictEqual(g.viewFor(others[0], 0).siteNames[2], 'Kitchen');
  g.handle(h, { type: 'start' }, 0);
  assert.throws(() => g.handle(h, { type: 'siteName', site: 3, name: 'Den' }, 0), /locked/);
  const r = g.handle(others[0], { type: 'scan', code: SITE_CODES[2] }, 0).reply;
  assert.strictEqual(r.site, 3);
  assert.ok(g.events.some((e) => /Kitchen/.test(e.text)));
  g.handle(h, { type: 'end' }, 1);
  g.handle(h, { type: 'again' }, 2);
  assert.strictEqual(g.siteNames[2], 'Kitchen', 'names are kept for the next game');
});

console.log(`Rules: ✓ ${passed} checks passed`);
