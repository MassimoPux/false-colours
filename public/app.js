'use strict';
// False Colours — phone client.

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TEAM = { red: 'Red', blue: 'Blue' };
const flag = (cls = '') => `<svg class="icon flag ${cls}" viewBox="0 0 100 100" aria-hidden="true"><use href="#flag"/></svg>`;
const lock = (cls = '') => `<svg class="icon ${cls}" viewBox="0 0 100 100" aria-hidden="true"><use href="#lock"/></svg>`;
const IDLE_MS = 3000;
const HOLD_MS = 5000;

const S = {
  sess: null, st: null, es: null, offset: 0,
  site: null,          // the open site screen
  sheet: null,         // name of the open bottom sheet
  ghostTab: 'map',
  seenFeed: 0,
  replay: null,
};

const now = () => Date.now() + S.offset;
function mmss(ms) {
  const t = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}
const siteName = (n) => (S.st && S.st.siteNames && S.st.siteNames[n - 1]) || `Site ${n}`;
const hasName = (n) => !!(S.st && S.st.siteNames && S.st.siteNames[n - 1]);
const cd = (until) => `<span data-cd="${until}">${mmss(until - now())}</span>`;
const stamp = (t) => mmss(t).replace(/^(\d+):/, (m, a) => a + ':');

// ---------- session ----------

function loadSess() { try { return JSON.parse(localStorage.getItem('fc-sess')); } catch { return null; } }
function saveSess(s) { S.sess = s; try { s ? localStorage.setItem('fc-sess', JSON.stringify(s)) : localStorage.removeItem('fc-sess'); } catch {} }

const APP_VERSION = document.querySelector('meta[name="app-version"]').content;
function reloadIfOutdated(v) {
  if (!v || v === APP_VERSION || APP_VERSION === '__VERSION__') return false;
  try {
    if (sessionStorage.getItem('fc-reloaded') === v) return false; // don't loop
    sessionStorage.setItem('fc-reloaded', v);
  } catch {}
  location.reload();
  return true;
}

// ---------- network ----------

async function post(path, body) {
  let r;
  try {
    r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error('No connection to the game server.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong.');
  return j;
}

async function act(type, extra = {}, quiet = false) {
  try {
    const j = await post('/api/action', { game: S.sess.game, secret: S.sess.secret, type, ...extra });
    if (j.message && !quiet) toast(j.message, 'good');
    return j;
  } catch (e) {
    if (!quiet) toast(e.message, 'error');
    return null;
  }
}

function connect() {
  if (S.es) S.es.close();
  S.es = null;
  S.st = null;
  if (!S.sess) return render();
  const q = `game=${encodeURIComponent(S.sess.game)}&secret=${encodeURIComponent(S.sess.secret)}`;
  const es = new EventSource('/api/stream?' + q);
  S.es = es;
  es.onopen = () => setConn(true);
  es.onerror = () => setConn(false);
  es.onmessage = (e) => {
    const st = JSON.parse(e.data);
    if (reloadIfOutdated(st.version)) return;
    S.offset = st.now - Date.now();
    const first = !S.st;
    const prev = S.st;
    S.st = st;
    setConn(true);
    handleFeed(st, first);
    if (prev && prev.me.alive && !st.me.alive && st.phase === 'running') {
      buzz([400, 100, 400]);
      closeSite();
      closeSheet();
      closeScanner();
      S.ghostTab = 'map';
    }
    if (prev && prev.phase !== 'over' && st.phase === 'over') { closeSite(); closeSheet(); closeScanner(); S.replay = null; }
    if (prev && prev.phase === 'lobby' && st.phase === 'running') buzz([200]);
    render();
  };
  es.addEventListener('gone', () => {
    es.close();
    S.es = null;
    saveSess(null);
    S.st = null;
    toast('That game is no longer on the server. It ended, or the server restarted.', 'error');
    render();
  });
  render();
}

function setConn(ok) {
  $('#conn').className = 'conn ' + (ok ? 'ok' : 'bad');
  clearTimeout(S.connTimer);
  if (ok) { $('#reconnect')?.remove(); return; }
  S.connTimer = setTimeout(() => {
    if ($('#reconnect') || !S.sess) return;
    document.body.insertAdjacentHTML('beforeend', '<div id="reconnect" class="reconnect">Reconnecting to the game…</div>');
  }, 3000);
}

// Public announcements (deaths, score checks) pop up as toasts.
function handleFeed(st, first) {
  const feed = st.feed || [];
  const max = feed.reduce((m, e) => Math.max(m, e.id), 0);
  if (first || st.phase === 'lobby') { S.seenFeed = max; return; }
  for (const e of feed) {
    if (e.id <= S.seenFeed) continue;
    if (e.kind === 'death') { toast('☠ ' + e.text, 'death'); buzz([300, 80, 300]); }
    else if (e.kind === 'reveal') { toast(e.text, 'good'); buzz([60]); }
  }
  S.seenFeed = Math.max(S.seenFeed, max);
}

function buzz(p) { try { navigator.vibrate?.(p); } catch {} }

function toast(text, kind = 'info') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'death' ? 6000 : 3500);
}

// ---------- rendering ----------

function render() {
  const app = $('#app');
  // Keep whatever is being typed when the screen redraws.
  const focus = document.activeElement && document.activeElement.id && app.contains(document.activeElement)
    ? { id: document.activeElement.id, value: document.activeElement.value, pos: document.activeElement.selectionStart } : null;
  const st = S.st;
  let html;
  if (!S.sess) html = viewStart();
  else if (!st) html = `<div class="title"><p class="muted">Setting up the board…</p></div>`;
  else if (st.phase === 'lobby') html = viewLobby(st);
  else if (st.phase === 'over') html = viewOver(st);
  else if (st.ghost) html = viewGhost(st);
  else if (st.me.team) html = viewBriefing(st);
  else html = viewHome(st);
  app.innerHTML = html;
  if (focus) {
    const el = document.getElementById(focus.id);
    if (el) { el.value = focus.value; el.focus(); try { el.setSelectionRange(focus.pos, focus.pos); } catch {} }
  }
  if (S.st && S.st.phase === 'lobby') drawInvite();
  const chat = $('.chat');
  if (chat) chat.scrollTop = chat.scrollHeight;
}

function viewStart() {
  const m = location.pathname.match(/\/join\/(\d{4})/);
  const code = m ? m[1] : '';
  return `
  <div class="title"><div class="box"><div class="tokens"><span style="background:var(--red)"></span><span style="background:var(--token)"></span><span style="background:var(--blue)"></span></div><h1>False Colours</h1><div class="tag">Hold the house · Trust no one</div></div></div>
  <div class="card">
    <h2>Join a game</h2>
    <form id="join-form">
      <label>Game code</label><input id="join-code" inputmode="numeric" maxlength="4" value="${esc(code)}" placeholder="1234" autocomplete="off">
      <label>Your name</label><input id="join-name" maxlength="20" placeholder="Name" autocomplete="off">
      <div class="spacer"></div><button>Join</button>
    </form>
  </div>
  <div class="card">
    <h2>Host a game</h2>
    <form id="host-form">
      <label>Your name</label><input id="host-name" maxlength="20" placeholder="Name" autocomplete="off">
      <div class="spacer"></div><button class="ghost">Create game</button>
    </form>
  </div>
  <button class="ghost" data-act="rules">How to play</button>`;
}

function viewLobby(st) {
  const s = st.settings;
  const num = (k, label, unit) => `<div><label>${label}</label><input type="number" inputmode="numeric" data-set="${k}" value="${s[k]}"${st.isHost ? '' : ' disabled'}><span class="small muted">${unit}</span></div>`;
  const players = st.players.map((p) => `<li><span>${esc(p.name)}${p.host ? ' <span class="chip on">host</span>' : ''}${p.bot ? ' <span class="chip">bot</span>' : ''}</span>${
    st.isHost && !p.host ? `<button class="small ghost" data-act="kick" data-id="${p.id}">Remove</button>` : ''}</li>`).join('');
  return `
  <div class="card center" style="margin-top:12px">
    <div class="lbl">False Colours · game code</div>
    <div class="code">${esc(st.game)}</div>
    <div class="invite-qr" id="invite"></div>
    <div class="small muted">Scan to join, or enter the code</div>
  </div>
  <h3>Players (${st.players.length})</h3>
  <div class="card"><ul class="players">${players}</ul></div>
  <h3>Settings</h3>
  <div class="card">
    <div class="settings-grid">
      ${num('minutes', 'Time limit', 'minutes')}
      ${num('lockSec', 'Lock after trigger', 'seconds')}
      ${num('armMin', 'Arm lasts', 'minutes')}
      ${num('bulletSec', 'New bullet every', 'seconds')}
      ${num('territoryTarget', 'Sites to hold', 'of 10')}
      ${num('holdWinSec', 'Hold them for', 'seconds')}
      ${num('pointsTarget', 'Points to win', 'points')}
      ${num('revealMin', 'Score check every', 'minutes')}
    </div>
    <label>Your own codewords (optional, comma separated). Mixed in with the built-in words.</label>
    <textarea data-set="customWords"${st.isHost ? '' : ' disabled'} placeholder="e.g. Dazzle, Rat, Rose">${esc(st.customWords)}</textarea>
  </div>
  <h3>Site names</h3>
  <div class="card">
    <p class="small muted">${st.isHost ? 'Name each site after where its card is. The QR codes never change, so you only need to print them once.' : 'Where each site is.'}</p>
    <div class="settings-grid">${st.siteNames.map((nm, i) => `<div><label>Site ${i + 1}</label><input id="sn-${i + 1}" data-sitename="${i + 1}" maxlength="24" value="${esc(nm)}" placeholder="Site ${i + 1}"${st.isHost ? '' : ' disabled'}></div>`).join('')}</div>
  </div>
  ${st.isHost ? `
  <div class="card">
    <div class="row"><span><b>Debug mode</b> <span class="small muted">(test alone with bots)</span></span>
      <button class="small ${st.debug ? '' : 'ghost'}" style="flex:0 0 auto" data-act="debug">${st.debug ? 'On' : 'Off'}</button></div>
    ${st.debug ? '<div class="spacer"></div><button class="ghost" data-act="addBot">Add a bot</button>' : ''}
  </div>
  <button class="ghost" data-act="cards">Print QR cards</button>
  <div class="spacer"></div>
  <button class="big" data-act="start"${st.players.length < st.minPlayers ? ' disabled' : ''}>Start game</button>
  ${st.players.length < st.minPlayers ? `<p class="small muted center">Needs at least ${st.minPlayers} players.</p>` : ''}
  ` : '<p class="center muted">Waiting for the host to start…</p>'}
  <div class="spacer"></div>
  <button class="ghost" data-act="rules">How to play</button>
  <div class="spacer"></div>
  <button class="ghost" data-act="leave">Leave game</button>`;
}

function drawInvite() {
  const el = $('#invite');
  if (!el || !window.qrcode) { if (el) el.hidden = true; return; }
  const q = qrcode(0, 'M');
  q.addData(location.origin + '/join/' + S.st.game);
  q.make();
  el.innerHTML = q.createSvgTag({ cellSize: 4, margin: 0 });
}

function viewBriefing(st) {
  return `<div class="brief">
    <h2 style="color:#fff;text-shadow:0 3px 0 var(--ink)">Your secret card</h2>
    <div class="deck">
      <div class="playing-card back"></div>
      <div class="playing-card face">
        <div class="lbl">Allegiance</div>
        <div class="team ${st.me.team}">${TEAM[st.me.team]}</div>
        <div class="lbl">Watchword</div>
        <div class="word">${esc(st.me.codeword)}</div>
        <div class="small muted">Keep this card secret</div>
      </div>
    </div>
    <div class="card" style="text-align:left">
      <p><b>Memorise both.</b> Once you tap the button the card goes back in the box for good. Nobody can ever see your team on your phone, not even you.</p>
      <p class="small muted">Slip your watchword into conversation without making it obvious, and watch for a reaction. Anyone can repeat a word they've overheard.</p>
    </div>
    <div class="spacer"></div>
    <button class="big" data-act="briefed">Got it</button>
  </div>`;
}

function topbar(st) {
  const r = st.reveal;
  return `<div class="topbar">
    <div class="clock">${cd(st.endsAt)}</div>
    <div class="scores">${r ? `Score check: <b>Red ${r.red}</b> · <b>Blue ${r.blue}</b>` : 'First score check soon'}<br>
      <span class="small">Next check in ${cd(st.nextRevealAt)}</span></div>
  </div>
  ${st.hold ? `<div class="hold-banner">⚠ A team holds ${st.settings.territoryTarget}+ sites. They win in ${cd(st.hold.endsAt)}</div>` : ''}`;
}

function feedList(feed, start) {
  if (!feed.length) return '<p class="muted small">Nothing yet.</p>';
  return `<ul class="feed">${feed.slice().reverse().map((e) => `<li class="${e.kind}"><span class="t">${stamp(e.at - start)}</span>${esc(e.text)}</li>`).join('')}</ul>`;
}

function viewHome(st) {
  const a = st.me.arm;
  const armedCard = a ? `
    <div class="card brass">
      <div class="lbl">Your move</div>
      <div class="move">
        <div class="token">${a.site}</div>
        <div style="flex:1"><div class="site-n">${esc(siteName(a.site))}</div>
          <div class="small muted">Armed · expires in ${cd(a.expiresAt)}</div></div>
        ${a.locked ? `<span class="chip warn">${lock()} Locked</span>` : '<span class="chip on">Open</span>'}
      </div>
      <button class="big" data-act="trigger"${a.locked ? ' disabled' : ''}>${a.locked ? 'Locked' : 'Trigger'}</button>
    </div>` : `
    <div class="card"><div class="lbl">Your move</div>
      <p>Scan a site and hold for 5 seconds to arm it. Then trigger it from anywhere.</p></div>`;
  const bulletCard = st.me.bullet
    ? `<div class="card"><div class="row"><div class="token gold" style="flex:0 0 auto"><span class="bullet-icon" style="margin:0"></span></div><b>Bullet token</b>
        <button class="danger small" style="flex:0 0 auto" data-act="shoot">Shoot</button></div></div>`
    : `<div class="card"><div class="row"><div class="token sm" style="flex:0 0 auto;background:#d8c9a4;box-shadow:0 0 0 2px #b9a47a"></div><span class="muted small">No bullet. Find the generator: it makes a new one every so often.</span></div></div>`;
  const players = st.players.map((p) => `<li class="${p.alive ? '' : 'dead'}"><span>${esc(p.name)}${p.id === st.me.id ? ' <span class="chip">you</span>' : ''}</span></li>`).join('');
  return `${topbar(st)}
  ${armedCard}
  ${bulletCard}
  <button class="big" data-act="scan">Scan a site</button>
  ${st.bots ? debugPanel(st) : st.debug && st.isHost ? debugPanel(st) : ''}
  <h3>Announcements</h3>
  <div class="card">${feedList(st.feed, st.startedAt)}</div>
  <h3>Players</h3>
  <div class="card"><ul class="players">${players}</ul></div>
  <div class="spacer"></div>
  <button class="ghost" data-act="rules">How to play</button>
  ${st.isHost ? '<div class="spacer"></div><button class="ghost" data-act="end">End game</button>' : ''}`;
}

function debugPanel(st) {
  const sites = Array.from({ length: 10 }, (_, i) => `<button class="small ghost" data-act="dscan" data-site="${i + 1}" title="${esc(siteName(i + 1))}">${i + 1}</button>`).join(' ');
  const targets = (st.players || []).filter((p) => p.alive);
  const bots = (st.bots || []).map((b) => `
    <div class="card white">
      <b>${esc(b.name)}</b> ${b.alive ? '' : '<span class="chip">out</span>'} ${b.bullet ? '<span class="chip on">bullet</span>' : ''} ${b.arm ? `<span class="chip">armed ${esc(siteName(b.arm))}</span>` : ''}
      ${b.alive ? `<div class="row" style="margin-top:8px">
        <select data-botsite="${b.id}">${Array.from({ length: 10 }, (_, i) => `<option value="${i + 1}">${esc(siteName(i + 1))}</option>`).join('')}</select>
        <button class="small" data-act="bot" data-bot="${b.id}" data-do="arm">Arm</button>
        <button class="small" data-act="bot" data-bot="${b.id}" data-do="trigger">Trigger</button>
      </div>
      <div class="row" style="margin-top:8px">
        <button class="small ghost" data-act="bot" data-bot="${b.id}" data-do="bullet">Take bullet</button>
        <select data-botshoot="${b.id}">${targets.filter((p) => p.id !== b.id).map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select>
        <button class="small danger" data-act="bot" data-bot="${b.id}" data-do="shoot">Shoot</button>
      </div>` : ''}
    </div>`).join('');
  return `<h3>Debug</h3><div class="card">
    <div class="small muted">Pretend to scan without the camera:</div>
    <div style="margin:8px 0">${sites} <button class="small ghost" data-act="dscan" data-site="0">Generator</button></div>
    ${bots}
  </div>`;
}

// The game board: one space per site, with its number token and name.
// `here` highlights one space without showing any colours (site screen).
function siteBoard(sites, t, here = 0) {
  return `<div class="card"><div class="board">${sites.map((s) => {
    const locked = s.lockedUntil && s.lockedUntil > t;
    const cls = here ? (s.n === here ? 'here' : '') : (s.owner || '');
    return `<div class="space ${cls}"><span class="n">${s.n}</span>${esc(siteName(s.n))}${locked ? `<span class="lk">${lock()} <span data-cd="${s.lockedUntil}">${mmss(s.lockedUntil - t)}</span></span>` : ''}</div>`;
  }).join('')}</div></div>`;
}

function viewGhost(st) {
  const t = now();
  const tabs = ['map', 'players', 'events', 'chat'].map((k) => `<button class="${S.ghostTab === k ? 'on' : ''}" data-act="tab" data-tab="${k}">${k[0].toUpperCase() + k.slice(1)}${k === 'chat' && st.chat.length ? ` (${st.chat.length})` : ''}</button>`).join('');
  let body = '';
  if (S.ghostTab === 'map') {
    body = `
      <div class="score-row"><div class="r">Red<b>${st.scores.red}</b></div><div class="b">Blue<b>${st.scores.blue}</b></div></div>
      ${st.hold ? `<div class="hold-banner">${TEAM[st.hold.team]} holds ${st.settings.territoryTarget}+ sites. Wins in ${cd(st.hold.endsAt)}</div>` : ''}
      ${siteBoard(st.sites, t)}
      <p class="small muted">Generator: ${st.generatorReadyAt <= t ? 'bullet waiting' : `next bullet in ${cd(st.generatorReadyAt)}`} · Points target ${st.settings.pointsTarget}</p>`;
  } else if (S.ghostTab === 'players') {
    const col = (team) => `<div class="card ${team}"><h2>${TEAM[team]}</h2><div class="w">Watchword: <b>${esc(st.codewords[team])}</b></div>
      <ul class="players">${st.teams.filter((p) => p.team === team).map((p) => `<li class="${p.alive ? '' : 'dead'}"><span>${esc(p.name)}</span><span class="small">${p.bullet ? '<span class="bullet-icon" style="height:16px;width:8px"></span>' : ''}${p.arm ? esc(siteName(p.arm.site)) : ''}</span></li>`).join('')}</ul></div>`;
    body = `<div class="teams">${col('red')}${col('blue')}</div><p class="small muted">Bullet icon = holding a bullet. A site name = what they've armed.</p>`;
  } else if (S.ghostTab === 'events') {
    body = `<div class="card">${feedList(st.events, st.startedAt)}</div>`;
  } else {
    body = `<div class="card chat">${st.chat.length ? st.chat.map((m) => `<div class="msg"><span class="dot ${m.team}"></span><b>${esc(m.name)}</b> ${esc(m.text)}</div>`).join('') : '<p class="muted small">No messages yet. Only other ghosts can read this.</p>'}</div>
      <form id="chat-form" class="row"><input id="chat-input" maxlength="200" placeholder="Say something to the ghosts" autocomplete="off"><button style="flex:0 0 auto;width:auto">Send</button></form>`;
  }
  return `<div class="ghost-head"><h2>☠ Ghost Mode</h2><div class="clock">${cd(st.endsAt)}</div>
    <p class="warn">You're out of the game. Don't talk to living players or react to anything they do.</p></div>
    <div class="tabs">${tabs}</div>${body}`;
}

function viewOver(st) {
  const r = st.result || {};
  const col = (team) => `<div class="card ${team}"><h2>${TEAM[team]}</h2><div class="w">Watchword: <b>${esc(st.codewords?.[team] || '')}</b></div>
    <ul class="players">${st.teams.filter((p) => p.team === team).map((p) => `<li class="${p.alive ? '' : 'dead'}">${esc(p.name)}</li>`).join('')}</ul></div>`;
  const rp = S.replay;
  const shown = rp ? st.timeline.slice(0, rp.i) : st.timeline;
  // The board, rebuilt from the timeline up to the replay point.
  const board = Array.from({ length: 10 }, (_, i) => ({ n: i + 1, owner: null }));
  for (const e of shown) if (e.kind === 'trigger') board[e.site - 1].owner = e.owner;
  const sites = rp ? board : st.sites;
  const list = shown.slice().reverse().map((e, i) => `<li class="${e.kind}${rp && i === 0 ? ' now' : ''}"><span class="t">${stamp(e.at - st.startedAt)}</span>${esc(e.text)}</li>`).join('');
  return `<div class="over-head ${r.winner || ''}">
      <div class="lbl">Game over</div>
      <h1>${r.winner ? TEAM[r.winner] + ' wins!' : 'Draw'}</h1>
      <p class="muted">${esc(r.how || '')}</p>
    </div>
    <div class="score-row"><div class="r">Red points<b>${st.scores.red}</b></div><div class="b">Blue points<b>${st.scores.blue}</b></div></div>
    <h3>Who was who</h3>
    <div class="teams">${col('red')}${col('blue')}</div>
    <h3>The final board${rp ? ' (replay)' : ''}</h3>
    ${siteBoard(sites, 0)}
    <div class="spacer"></div>
    <button class="ghost" data-act="replay">${rp ? (rp.timer ? 'Pause' : 'Resume') : 'Play replay'}</button>
    <div class="spacer"></div>
    <div class="card"><ul class="feed">${list}</ul></div>
    ${st.chat && st.chat.length ? `<h3>Ghost chat</h3><div class="card chat">${st.chat.map((m) => `<div class="msg"><span class="dot ${m.team}"></span><b>${esc(m.name)}</b> ${esc(m.text)}</div>`).join('')}</div>` : ''}
    <div class="spacer"></div>
    ${st.isHost ? '<button class="big" data-act="again">Play again</button><div class="spacer"></div>' : '<p class="center muted">Waiting for the host to start another round…</p>'}
    <button class="ghost" data-act="leave">Leave game</button>`;
}

// ---------- sheets (pop-ups) ----------

function openSheet(name, html) {
  S.sheet = name;
  const el = $('#sheet');
  el.hidden = false;
  el.innerHTML = `<div class="sheet">${html}</div>`;
}
function closeSheet() {
  S.sheet = null;
  const el = $('#sheet');
  el.hidden = true;
  el.classList.remove('solid');
  el.innerHTML = '';
}

function showRules() {
  openSheet('rules', `<h2>How to play</h2>
    <p>Two secret teams, <b>Red</b> and <b>Blue</b>, fight over 10 sites hidden around the house. Nobody knows who is on which team.</p>
    <h3>Your orders</h3><p>At the start you see your team and your team's <b>watchword</b> once. Memorise them: they're never shown again.</p>
    <h3>Claiming sites</h3>
    <p><b>Scan</b> a site's code to see its colour (or a lock). The screen closes if you don't touch it for 3 seconds.</p>
    <p><b>Hold</b> the button for 5 seconds to <b>arm</b> the site. You can hold one arm at a time.</p>
    <p><b>Trigger</b> your arm from anywhere. The site turns your colour and locks for a while. Nobody can see or change a locked site, and you can't trigger one.</p>
    <h3>Bullets</h3><p>The generator makes a bullet every minute or so. Shoot anyone from anywhere, but <b>if they're on your team, you die too</b>.</p>
    <h3>Winning</h3>
    <p>• Hold <b>all 10</b> sites at once: instant win.<br>• Hold <b>7+</b> sites for a full minute.<br>• Reach the points target first (each site earns points).<br>• Eliminate the whole other team.<br>• Time up: most sites held wins.</p>
    <h3>Ghosts</h3><p>If you're eliminated you see everything. Don't talk to the living.</p>
    <h3>House rules</h3><p>No looking at other people's screens. No photos of the codes. No running.</p>
    <div class="spacer"></div><button data-act="closeSheet">Close</button>`);
}

function showShoot() {
  const st = S.st;
  const targets = st.players.filter((p) => p.alive && p.id !== st.me.id);
  openSheet('shoot', `<h2>Shoot someone</h2>
    <p class="muted">If they're on your team, you're eliminated too.</p>
    <ul class="players">${targets.map((p) => `<li><span>${esc(p.name)}</span><button class="small danger" data-act="aim" data-id="${p.id}" data-name="${esc(p.name)}">Aim</button></li>`).join('')}</ul>
    <div class="spacer"></div><button class="ghost" data-act="closeSheet">Cancel</button>`);
}

function confirmShoot(id, name) {
  openSheet('confirm', `<h2>Shoot ${esc(name)}?</h2>
    <p>Are you <b>sure</b> they're on the other team? If not, you both die.</p>
    <div class="spacer"></div><button class="danger big" data-act="fire" data-id="${id}">Fire</button>
    <div class="spacer"></div><button class="ghost" data-act="closeSheet">Cancel</button>`);
}

async function showCards() {
  let c;
  try { c = await post('/api/cards', { game: S.sess.game, secret: S.sess.secret }); } catch (e) { return toast(e.message, 'error'); }
  const qr = (txt) => {
    if (!window.qrcode) return '<p>QR library failed to load.</p>';
    const q = qrcode(0, 'M'); q.addData(txt); q.make();
    return q.createSvgTag({ cellSize: 6, margin: 2 });
  };
  const card = (title, sub, code) => `<div class="print-card"><div class="t">${title}</div><div class="s">${sub}</div>${qr(c.prefix + code)}</div>`;
  openSheet('cards', `<div class="no-print"><h2>QR cards</h2>
    <p class="muted small">Print once: the same cards work in every game. Put one card at each site and the generator somewhere central.</p>
    <button data-act="print">Print</button><div class="spacer"></div><button class="ghost" data-act="closeSheet">Close</button><div class="spacer"></div></div>
    <div class="print-grid">${c.sites.map((s) => card('Site ' + s.n, 'False Colours', s.code)).join('')}${card('Generator', 'False Colours · bullets', c.generator)}</div>`);
}

// ---------- scanner ----------

function openScanner() {
  const ov = $('#scanner');
  ov.hidden = false;
  ov.innerHTML = `<div class="sheet">
    <h2>Scan</h2>
    <div id="reader"></div>
    <p class="muted small">Point at a site or the generator.</p>
    <div class="spacer"></div>
    <button class="ghost" data-act="closeScan">Cancel</button>
  </div>`;
  if (!window.Html5Qrcode) { $('#reader').innerHTML = '<p class="muted center" style="padding:40px 10px">The camera scanner failed to load. Check your connection and try again.</p>'; return; }
  S.scanner = new Html5Qrcode('reader', { verbose: false });
  S.scanner.start({ facingMode: 'environment' }, { fps: 12, qrbox: { width: 230, height: 230 } }, (txt) => submitScan(txt), () => {})
    .catch(() => {
      S.scanner = null;
      $('#reader').innerHTML = '<p class="muted center" style="padding:40px 10px">Camera unavailable. Allow camera access for this site in your browser settings.</p>';
    });
}

async function closeScanner() {
  const sc = S.scanner;
  S.scanner = null;
  if (sc) { try { await sc.stop(); } catch {} try { sc.clear(); } catch {} }
  const ov = $('#scanner');
  ov.hidden = true;
  ov.innerHTML = '';
}

async function submitScan(txt) {
  if (S.scanBusy || !String(txt).trim()) return;
  S.scanBusy = true;
  buzz(30);
  await closeScanner();
  const j = await act('scan', { code: txt }, true).catch(() => null);
  S.scanBusy = false;
  if (!j) return toast("That's not a False Colours code.", 'error');
  showScan(j.reply);
}

function showScan(r) {
  if (!r) return;
  if (r.kind === 'site') return openSite(r);
  const msg = {
    taken: ['Bullet collected', 'You can now shoot anyone from the home screen. Choose carefully.'],
    full: ['Already loaded', 'You can only carry one bullet.'],
    empty: ['Generator empty', 'Someone took the last bullet. Another is on its way.'],
  }[r.result];
  if (r.result === 'taken') buzz([80, 40, 80]);
  openSheet('gen', `<div class="center" style="padding-top:30px">
    <div class="token gold" style="width:110px;height:110px;margin:0 auto 20px;${r.result === 'taken' ? '' : 'opacity:.35'}"><span class="bullet-icon" style="width:22px;height:50px;margin:0"></span></div>
    <div class="card"><h2>${msg[0]}</h2><p class="muted">${msg[1]}</p></div><div class="spacer"></div><button data-act="closeSheet">OK</button></div>`);
}

// ---------- site screen ----------
// Opens only from a scan. Closes after 3 seconds untouched, so it can't be
// left open while walking away. The server checks the timing too.

function openSite(r) {
  closeSheet();
  S.site = { token: r.token, n: r.site, state: r.state, lastTouch: Date.now(), lastPing: Date.now(), holding: false, holdAt: 0, busy: false };
  const ov = $('#sheet');
  ov.hidden = false;
  ov.classList.add('solid');
  const label = { unclaimed: 'Unclaimed', red: 'Red', blue: 'Blue', locked: lock() }[r.state];
  const sub = { unclaimed: 'nobody holds this space yet', red: 'holds this space', blue: 'holds this space', locked: "Locked. You can still arm it, and trigger once it unlocks." }[r.state];
  const spaces = Array.from({ length: 10 }, (_, i) => ({ n: i + 1 }));
  ov.innerHTML = `<div class="sheet site-screen">
    ${siteBoard(spaces, 0, r.site)}
    <div class="result">
      <div class="lbl">${esc(siteName(r.site))}${hasName(r.site) ? ` · space ${r.site}` : ''}</div>
      <div class="big ${r.state}">${label}</div>
      <div class="small muted">${sub}</div>
    </div>
    <div class="hold-btn" id="hold">
      <svg class="ring" viewBox="0 0 100 100"><circle id="ring" cx="50" cy="50" r="46" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/></svg>
      <span id="hold-label">Hold</span>
    </div>
    <div class="idle-bar"><div id="idle"></div></div>
    <p class="hint">Hold for 5 seconds to arm. Closes if you stop touching the screen.</p>
    <div class="spacer"></div><button class="ghost" data-act="closeSite">Close</button>
  </div>`;
  const hold = $('#hold');
  hold.addEventListener('pointerdown', (e) => { e.preventDefault(); try { hold.setPointerCapture(e.pointerId); } catch {} startHold(); });
  hold.addEventListener('pointerup', () => stopHold());
  hold.addEventListener('pointercancel', () => stopHold());
  hold.addEventListener('contextmenu', (e) => e.preventDefault());
}

function siteTouch() {
  if (!S.site) return;
  S.site.lastTouch = Date.now();
  sitePing();
}
function sitePing() {
  const s = S.site;
  if (!s || Date.now() - s.lastPing < 800) return;
  s.lastPing = Date.now();
  act('ping', { token: s.token }, true);
}

async function startHold() {
  const s = S.site;
  if (!s || s.holding || s.busy) return;
  s.holding = true;
  s.holdAt = Date.now();
  s.lastTouch = Date.now();
  s.lastPing = Date.now();
  $('#hold')?.classList.add('holding');
  $('#hold-label').textContent = 'Arming';
  buzz(20);
  const j = await act('holdStart', { token: s.token }, true);
  if (!j && S.site === s) { closeSite(); toast('The site screen timed out. Scan the code again.', 'error'); }
}

function stopHold() {
  const s = S.site;
  if (!s || !s.holding || s.busy) return;
  s.holding = false;
  s.lastTouch = Date.now();
  $('#hold')?.classList.remove('holding');
  if ($('#hold-label')) $('#hold-label').textContent = 'Hold';
  if ($('#ring')) $('#ring').setAttribute('stroke-dashoffset', 100);
}

async function finishHold() {
  const s = S.site;
  s.busy = true;
  const j = await act('holdEnd', { token: s.token }, true);
  if (S.site !== s) return;
  closeSite(true);
  if (j) { buzz([60, 40, 160]); toast(`${siteName(s.n)} armed. Trigger it from anywhere.`, 'good'); }
  else toast("Couldn't arm. Scan the code and try again.", 'error');
}

function closeSite(silent) {
  const s = S.site;
  if (!s) return;
  S.site = null;
  if (!silent) act('leave', {}, true);
  closeSheet();
}

// ---------- clock ----------

setInterval(() => {
  const t = now();
  for (const el of document.querySelectorAll('[data-cd]')) el.textContent = mmss(Number(el.dataset.cd) - t);

  const s = S.site;
  if (s) {
    if (s.holding) {
      const p = Math.min(1, (Date.now() - s.holdAt) / HOLD_MS);
      $('#ring')?.setAttribute('stroke-dashoffset', String(100 - p * 100));
      $('#idle') && ($('#idle').style.width = '100%');
      sitePing();
      if (p >= 1 && !s.busy) { s.busy = true; setTimeout(() => { s.busy = false; finishHold(); }, 150); }
    } else {
      const left = IDLE_MS - (Date.now() - s.lastTouch);
      if ($('#idle')) $('#idle').style.width = Math.max(0, left / IDLE_MS * 100) + '%';
      if (left <= 0 && !s.busy) { closeSite(); toast('Site screen closed.', 'info'); }
    }
  }

  // Redraw when the armed site unlocks or the arm runs out.
  const a = S.st?.me?.arm;
  if (a && S.st.phase === 'running' && !S.site && !S.sheet) {
    const locked = a.lockedUntil > t;
    if (a.locked !== locked || t >= a.expiresAt) {
      a.locked = locked;
      if (t >= a.expiresAt) S.st.me.arm = null;
      render();
    }
  }
}, 100);

// The site screen counts any touch as activity.
['pointerdown', 'pointermove', 'touchstart', 'touchmove', 'keydown'].forEach((ev) =>
  document.addEventListener(ev, () => { if (S.site) siteTouch(); }, { passive: true }));
document.addEventListener('visibilitychange', () => { if (document.hidden && S.site) closeSite(); });

// ---------- replay ----------

function toggleReplay() {
  const st = S.st;
  if (!S.replay) S.replay = { i: 0, timer: null };
  const rp = S.replay;
  if (rp.timer) { clearInterval(rp.timer); rp.timer = null; return render(); }
  if (rp.i >= st.timeline.length) rp.i = 0;
  rp.timer = setInterval(() => {
    rp.i++;
    if (rp.i >= st.timeline.length) { clearInterval(rp.timer); rp.timer = null; }
    render();
  }, 900);
  render();
}

// ---------- clicks & forms ----------

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const a = b.dataset.act;
  switch (a) {
    case 'rules': return showRules();
    case 'closeSheet': return closeSheet();
    case 'closeScan': return closeScanner();
    case 'closeSite': return closeSite();
    case 'leave':
      if (!confirm('Leave this game?')) return;
      saveSess(null); return connect();
    case 'kick': return act('kick', { id: b.dataset.id });
    case 'debug': return act('debug', { on: !S.st.debug });
    case 'addBot': return act('addBot');
    case 'cards': return showCards();
    case 'print': return window.print();
    case 'start': return act('start');
    case 'briefed': return act('briefed');
    case 'scan': return openScanner();
    case 'trigger': b.disabled = true; await act('trigger'); buzz([40]); return;
    case 'shoot': return showShoot();
    case 'aim': return confirmShoot(b.dataset.id, b.dataset.name);
    case 'fire': closeSheet(); return act('shoot', { target: b.dataset.id });
    case 'end': if (confirm('End the game for everyone?')) act('end'); return;
    case 'again': S.replay = null; return act('again');
    case 'tab': S.ghostTab = b.dataset.tab; return render();
    case 'replay': return toggleReplay();
    case 'dscan': {
      const j = await act('debugScan', { site: Number(b.dataset.site) });
      if (j) showScan(j.reply);
      return;
    }
    case 'bot': {
      const id = b.dataset.bot, what = b.dataset.do;
      const arg = what === 'arm' ? $(`[data-botsite="${id}"]`).value : what === 'shoot' ? $(`[data-botshoot="${id}"]`).value : null;
      return act('botAct', { bot: id, act: what, arg });
    }
  }
});

document.addEventListener('change', (e) => {
  const sn = e.target.dataset && e.target.dataset.sitename;
  if (sn && S.st?.isHost) return act('siteName', { site: Number(sn), name: e.target.value }, true);
  const k = e.target.dataset && e.target.dataset.set;
  if (!k || !S.st?.isHost) return;
  act('settings', { [k]: e.target.value }, true);
});

document.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = e.target.id;
  try {
    if (id === 'join-form') {
      const r = await post('/api/join', { game: $('#join-code').value.trim(), name: $('#join-name').value });
      saveSess(r); history.replaceState(null, '', '/'); connect();
    } else if (id === 'host-form') {
      const r = await post('/api/create', { name: $('#host-name').value });
      saveSess(r); connect();
    } else if (id === 'chat-form') {
      const inp = $('#chat-input');
      const text = inp.value.trim();
      if (!text) return;
      inp.value = '';
      await act('chat', { text }, true);
    }
  } catch (err) { toast(err.message, 'error'); }
});

// ---------- start ----------

S.sess = loadSess();
connect();
// Keep a free Render server awake during a game.
setInterval(() => { if (S.sess && !document.hidden) fetch('/healthz', { cache: 'no-store' }).catch(() => {}); }, 4 * 60 * 1000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
