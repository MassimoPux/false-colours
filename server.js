'use strict';
// False Colours — HTTP server. No dependencies: plain Node http + Server-Sent Events.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Game, GameError } = require('./game');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const IDLE_LIMIT_MS = 8 * 60 * 60 * 1000;

// A fingerprint of the app files. Phones still running an older copy of the
// page see a different value in their game updates and reload themselves.
const crypto = require('crypto');
const VERSION = (() => {
  const h = crypto.createHash('sha1');
  for (const f of fs.readdirSync(PUBLIC).sort()) h.update(f).update(fs.readFileSync(path.join(PUBLIC, f)));
  h.update(fs.readFileSync(path.join(__dirname, 'game.js')));
  return h.digest('hex').slice(0, 10);
})();
const INDEX = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8').replace(/__VERSION__/g, VERSION);
const stamp = (view) => JSON.stringify({ ...view, version: VERSION });

const games = new Map();   // code -> Game
const streams = new Map(); // code -> Set<{ res, secret }>

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};

function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 20000) { reject(new GameError('Request too large.')); req.destroy(); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new GameError('Bad request.')); } });
    req.on('error', reject);
  });
}

function newGameCode() {
  for (let i = 0; i < 1000; i++) {
    const c = String(Math.floor(1000 + Math.random() * 9000));
    if (!games.has(c)) return c;
  }
  throw new GameError('Server is full. Try again later.');
}

function getGame(code) {
  const g = games.get(String(code || '').trim());
  if (!g) throw new GameError('No game with that code.');
  return g;
}

// scope 'private': only ghosts, the acting phone and a debugging host hear about it,
// so living players can't notice an update arriving when someone scans or arms.
function broadcast(game, scope = true, actor = null, also = []) {
  const set = streams.get(game.code);
  if (!set) return;
  const now = Date.now();
  for (const conn of set) {
    if (scope === 'private' && conn.secret !== actor && !game.seesEverything(conn.secret) && !also.includes(game.playerId(conn.secret))) continue;
    const view = game.viewFor(conn.secret, now);
    if (!view) { conn.res.write('event: gone\ndata: {}\n\n'); conn.res.end(); set.delete(conn); continue; }
    conn.res.write(`data: ${stamp(view)}\n\n`);
  }
}

async function api(req, res, route, query) {
  if (route === '/api/stream') {
    const game = games.get(query.get('game'));
    const secret = query.get('secret');
    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store',
      Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
    });
    const view = game && game.viewFor(secret);
    if (!view) { res.write('event: gone\ndata: {}\n\n'); return res.end(); }
    res.write('retry: 2000\n\n');
    res.write(`data: ${stamp(view)}\n\n`);
    const conn = { res, secret };
    if (!streams.has(game.code)) streams.set(game.code, new Set());
    streams.get(game.code).add(conn);
    req.on('close', () => streams.get(game.code)?.delete(conn));
    return;
  }

  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' });
  const body = await readBody(req);
  const now = Date.now();

  if (route === '/api/create') {
    const code = newGameCode();
    const game = new Game(code, now);
    const { secret } = game.addPlayer(body.name, { host: true }); // the host always plays
    games.set(code, game);
    return send(res, 200, { game: code, secret });
  }
  if (route === '/api/join') {
    const game = getGame(body.game);
    if (game.debug) throw new GameError('This is a debug test game. Ask the host to turn debug mode off.');
    const { secret } = game.addPlayer(body.name);
    broadcast(game);
    return send(res, 200, { game: game.code, secret });
  }
  if (route === '/api/action') {
    const game = getGame(body.game);
    const out = game.handle(body.secret, body, now) || {};
    if (out.broadcast) broadcast(game, out.broadcast, body.secret, out.also || []);
    // `reply` goes to this phone only: it is how a scanned site's colour is shown.
    return send(res, 200, { ok: true, message: out.message || null, reply: out.reply || null });
  }
  if (route === '/api/cards') {
    const game = getGame(body.game);
    const p = game.players.get(game.sessions.get(body.secret));
    if (!p || p.id !== game.hostId) throw new GameError('Only the host can print the cards.');
    return send(res, 200, game.printCards());
  }
  send(res, 404, { error: 'Not found.' });
}

function sendIndex(res) {
  res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' });
  res.end(INDEX);
}

function serveStatic(req, res, pathname) {
  if (pathname === '/' || pathname === '/index.html') return sendIndex(res);
  const file = path.normalize(path.join(PUBLIC, pathname));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) {
      // Unknown paths fall back to the app so links like /join/1234 still work.
      return sendIndex(res);
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  // Marks responses as really coming from the game, not from Render's
  // "service waking up" page that sits in front of a sleeping free server.
  res.setHeader('X-FC', '1');
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url.pathname, url.searchParams);
    if (url.pathname === '/healthz') return send(res, 200, { ok: true, app: 'false-colours', games: games.size });
    serveStatic(req, res, url.pathname);
  } catch (err) {
    if (err instanceof GameError) return send(res, 400, { error: err.message });
    console.error(err);
    send(res, 500, { error: 'Something went wrong on the server.' });
  }
});

// Game clock: points, score reveals, hold timers, time limit.
setInterval(() => {
  const now = Date.now();
  for (const game of games.values()) {
    try { const b = game.tick(now); if (b) broadcast(game, b); } catch (e) { console.error(e); }
  }
}, 250);

// Keep streams alive through proxies, and clear out idle games.
setInterval(() => {
  const now = Date.now();
  for (const [code, set] of streams) for (const c of set) c.res.write(': ping\n\n');
  for (const [code, game] of games) {
    if (now - game.touched > IDLE_LIMIT_MS && game.phase !== 'running') {
      games.delete(code);
      for (const c of streams.get(code) || []) c.res.end();
      streams.delete(code);
    }
  }
}, 20000);

server.listen(PORT, () => console.log(`False Colours running on http://localhost:${PORT}`));
