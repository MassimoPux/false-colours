'use strict';
// End-to-end check: starts the real server and plays a short game over HTTP.
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const { SITE_CODES, GENERATOR_CODE } = require('../game');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(p, body) {
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
}

// Reads the first state message from the event stream.
async function view(game, secret) {
  const r = await fetch(`${BASE}/api/stream?game=${game}&secret=${secret}`);
  const reader = r.body.getReader();
  let buf = '';
  while (!buf.includes('data: {"game"')) buf += new TextDecoder().decode((await reader.read()).value);
  reader.cancel();
  return JSON.parse(buf.slice(buf.indexOf('data: {"game"') + 6).split('\n')[0]);
}

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT } });
  srv.stderr.pipe(process.stderr);
  await new Promise((r) => srv.stdout.once('data', r));
  try {
    const page = await (await fetch(BASE + '/')).text();
    assert.ok(page.includes('False Colours'));
    const version = (page.match(/name="app-version" content="(\w+)"/) || [])[1];
    assert.ok(version && version !== '__VERSION__', 'page carries the app version');

    const host = await post('/api/create', { name: 'Host' });
    const g = host.game;
    const others = [];
    for (const n of ['Ana', 'Ben', 'Cy']) others.push(await post('/api/join', { game: g, name: n }));
    await assert.rejects(post('/api/join', { game: g, name: 'ana' }), /taken/);
    await assert.rejects(post('/api/action', { game: g, secret: others[0].secret, type: 'start' }), /Only the host/);
    await assert.rejects(post('/api/cards', { game: g, secret: others[0].secret }), /Only the host/);
    const cards = await post('/api/cards', { game: g, secret: host.secret });
    assert.strictEqual(cards.sites.length, 10);

    await post('/api/action', { game: g, secret: host.secret, type: 'start' });
    const all = [host, ...others];
    const views = [];
    for (const p of all) views.push(await view(g, p.secret));
    assert.ok(views.every((v) => v.me.team && v.me.codeword), 'briefing shows team + codeword');
    for (const p of all) await post('/api/action', { game: g, secret: p.secret, type: 'briefed' });
    const after = await view(g, others[0].secret);
    assert.strictEqual(after.me.team, undefined, 'team hidden after briefing');

    // Arm and trigger a site by walking up to it.
    const a = all[0];
    const scan = await post('/api/action', { game: g, secret: a.secret, type: 'scan', code: 'FC:' + SITE_CODES[0] });
    assert.strictEqual(scan.reply.state, 'unclaimed');
    await post('/api/action', { game: g, secret: a.secret, type: 'holdStart', token: scan.reply.token });
    await assert.rejects(post('/api/action', { game: g, secret: a.secret, type: 'holdEnd', token: scan.reply.token }), /5 seconds/);
    const scan2 = await post('/api/action', { game: g, secret: a.secret, type: 'scan', code: 'FC:' + SITE_CODES[0] });
    await post('/api/action', { game: g, secret: a.secret, type: 'holdStart', token: scan2.reply.token });
    for (let i = 0; i < 5; i++) { await sleep(1000); await post('/api/action', { game: g, secret: a.secret, type: 'ping', token: scan2.reply.token }); }
    await post('/api/action', { game: g, secret: a.secret, type: 'holdEnd', token: scan2.reply.token });
    assert.strictEqual((await view(g, a.secret)).me.arm.site, 1);
    await post('/api/action', { game: g, secret: a.secret, type: 'trigger' });
    const look = await post('/api/action', { game: g, secret: others[1].secret, type: 'scan', code: SITE_CODES[0] });
    assert.strictEqual(look.reply.state, 'locked');

    // Living players' updates carry no hidden information.
    const leak = JSON.stringify(await view(g, others[1].secret));
    assert.ok(!/"owner"|"team"|"scores"|"codewords"/.test(leak), leak);

    // Bullet, shot, ghost.
    const gen = await post('/api/action', { game: g, secret: a.secret, type: 'scan', code: GENERATOR_CODE });
    assert.strictEqual(gen.reply.result, 'taken');
    const target = views.find((v, i) => i > 0);
    await post('/api/action', { game: g, secret: a.secret, type: 'shoot', target: target.me.id });
    const ghostSecret = all[views.indexOf(target)].secret;
    const ghost = await view(g, ghostSecret);
    if (ghost.phase === 'running') {
      assert.strictEqual(ghost.ghost, true);
      assert.ok(ghost.sites[0].owner, 'ghosts see site colours');
    }

    await post('/api/action', { game: g, secret: host.secret, type: 'end' }).catch(() => {});
    const end = await view(g, others[2].secret);
    assert.strictEqual(end.phase, 'over');
    assert.ok(end.teams.every((t) => t.team), 'game over reveals teams');
    console.log('Server end-to-end: ✓ create, join, cards, briefing, arm, trigger, lock, no leaks, bullet, ghost, end');
  } catch (e) {
    console.error('Server end-to-end: ✗', e);
    process.exitCode = 1;
  } finally {
    srv.kill();
  }
})();
