'use strict';
// False Colours — game rules engine. Pure logic, no networking.
//
// The most important job of this file is deciding WHO MAY KNOW WHAT.
// Living players never receive site colours, teams or scores in their game
// updates. A site's colour is only ever sent as the direct reply to a fresh
// camera scan of that site. Ghosts (eliminated players) see everything.
const crypto = require('crypto');

// Permanent QR codes. The same printed cards work in every game, forever.
// Don't change a code unless you reprint that card.
const SITE_CODES = [
  'S2ZSFHF6', 'SB5TMHSM', 'SYADG7M4', 'S29KT2S3', 'S585KCW6',
  'SZ9GRTQU', 'SR2ZPZ74', 'SBAB8HFH', 'SH7U7VSU', 'SFFM8VPJ',
];
const GENERATOR_CODE = 'G5HTVFB3';
const QR_PREFIX = 'FC:';

// Built-in codewords. The host can add their own in the lobby.
const CODEWORDS = [
  'Dazzle', 'Rat', 'Rose', 'Vile', 'Marrow', 'Ember', 'Gossamer', 'Pickle', 'Thistle', 'Velvet',
  'Hornet', 'Cobalt', 'Lantern', 'Mutiny', 'Biscuit', 'Gravel', 'Orchid', 'Sparrow', 'Tangle', 'Whisker',
  'Juniper', 'Crumpet', 'Falcon', 'Riddle', 'Saffron', 'Static', 'Tundra', 'Wobble', 'Anchor', 'Bramble',
  'Cinder', 'Domino', 'Fable', 'Glacier', 'Harbour', 'Ivory', 'Jigsaw', 'Kettle', 'Lagoon', 'Magpie',
  'Nectar', 'Onyx', 'Parsnip', 'Quarry', 'Rumble', 'Sable', 'Thimble', 'Umbra', 'Voyage', 'Walrus',
  'Zephyr', 'Badger', 'Comet', 'Drizzle', 'Eclipse', 'Fennel', 'Goblet', 'Hollow', 'Mango', 'Pebble',
];

const DEFAULTS = {
  minutes: 30,          // game time limit
  lockSec: 20,          // how long a triggered site stays locked
  armMin: 3,            // how long an arm stays valid
  holdWinSec: 60,       // how long 7+ sites must be held
  territoryTarget: 7,   // sites needed for a territory win
  pointsTarget: 600,    // first team to this many points wins
  bulletSec: 60,        // seconds between bullets
  revealMin: 3,         // minutes between score reveals
};
const LIMITS = {
  minutes: [5, 120], lockSec: [5, 120], armMin: [1, 10], holdWinSec: [10, 300],
  territoryTarget: [6, 9], pointsTarget: [100, 5000], bulletSec: [15, 600], revealMin: [1, 15],
};
const FIXED = {
  holdMs: 5000,          // press-and-hold to arm
  holdToleranceMs: 400,  // allowance for network timing
  idleMs: 3000,          // site screen closes after this long untouched
  idleGraceMs: 1500,     // extra server allowance for slow networks
  pointEveryMs: 10000,   // each owned site earns 1 point this often
  minPlayers: 4,
};

const TEAMS = ['red', 'blue'];
const TEAM_NAMES = { red: 'Red', blue: 'Blue' };
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const other = (t) => (t === 'red' ? 'blue' : 'red');

function randStr(n) {
  const b = crypto.randomBytes(n);
  let s = '';
  for (let i = 0; i < n; i++) s += ALPHA[b[i] % ALPHA.length];
  return s;
}
const newSecret = () => crypto.randomBytes(16).toString('hex');
const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const cleanWord = (w) => String(w || '').trim().replace(/\s+/g, ' ').slice(0, 24);

class GameError extends Error {}
const fail = (msg) => { throw new GameError(msg); };

class Game {
  constructor(code, now = Date.now()) {
    this.code = code;
    this.phase = 'lobby'; // lobby | running | over
    this.settings = { ...DEFAULTS };
    this.customWords = [];
    this.siteNames = SITE_CODES.map(() => ''); // host-chosen names, e.g. "Kitchen"; kept between games
    this.players = new Map();
    this.sessions = new Map(); // secret -> player id
    this.hostId = null;
    this.debug = false;
    this.botCount = 0;
    this.sites = SITE_CODES.map((code, i) => ({ n: i + 1, code, owner: null, lockedUntil: 0 }));
    this.generatorReadyAt = 0;
    this.scores = { red: 0, blue: 0 };
    this.reveal = null;      // last revealed scores { red, blue, at }
    this.nextRevealAt = 0;
    this.nextPointAt = 0;
    this.hold = null;        // { team, since } while a team holds the territory target
    this.codewords = null;   // { red, blue }
    this.events = [];        // full timeline { id, t, kind, text, pub, ... }
    this.chat = [];          // ghost chat
    this.nextEventId = 1;
    this.startedAt = null;
    this.endsAt = null;
    this.result = null;
    this.touched = now;
  }

  // ---------- lobby ----------

  addPlayer(name, { bot = false, host = false } = {}) {
    if (this.phase !== 'lobby') fail('This game has already started.');
    name = String(name || '').trim().slice(0, 20);
    if (!name) fail('Enter a name.');
    for (const p of this.players.values()) {
      if (p.name.toLowerCase() === name.toLowerCase()) fail('That name is taken in this game.');
    }
    if (this.players.size >= 30) fail('This game is full.');
    let id;
    do { id = randStr(6); } while (this.players.has(id));
    const player = {
      id, name, bot, team: null, alive: true, briefed: false,
      arm: null, bullet: false, view: null, diedAt: null,
    };
    this.players.set(id, player);
    if (host) this.hostId = id;
    const secret = newSecret();
    this.sessions.set(secret, id);
    return { secret, player };
  }

  setSettings(input) {
    for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
      if (input[k] === undefined) continue;
      const v = Math.round(Number(input[k]));
      if (!Number.isFinite(v)) fail('Settings must be numbers.');
      this.settings[k] = Math.min(hi, Math.max(lo, v));
    }
    if (input.customWords !== undefined) {
      const words = String(input.customWords).split(/[,\n]/).map(cleanWord).filter(Boolean);
      this.customWords = [...new Set(words.map((w) => w[0].toUpperCase() + w.slice(1)))].slice(0, 100);
    }
  }

  start(now) {
    if (this.phase !== 'lobby') fail('The game has already started.');
    const humans = [...this.players.values()];
    const min = this.debug ? 2 : FIXED.minPlayers;
    if (humans.length < min) fail(`You need at least ${min} players.`);
    // Random, even split. With an odd count, a random team gets the extra player.
    const order = shuffle([...this.players.values()]);
    const first = TEAMS[crypto.randomInt(2)];
    order.forEach((p, i) => { p.team = i % 2 === 0 ? first : other(first); });
    const pool = shuffle([...new Set([...CODEWORDS, ...this.customWords])]);
    this.codewords = { red: pool[0], blue: pool[1] };
    this.phase = 'running';
    this.startedAt = now;
    this.endsAt = now + this.settings.minutes * 60000;
    this.generatorReadyAt = now;
    this.nextPointAt = now + FIXED.pointEveryMs;
    this.nextRevealAt = now + this.settings.revealMin * 60000;
    this.reveal = null;
    this.event(now, 'start', 'The game began. All 10 sites are unclaimed.', true);
    const teams = TEAMS.map((t) => `${TEAM_NAMES[t]} (${this.codewords[t]}): ${this.teamOf(t).map((p) => p.name).join(', ')}`);
    this.event(now, 'teams', teams.join(' · '), false);
  }

  // Back to the lobby with the same players and settings.
  reset() {
    if (this.phase !== 'over') fail('The game is still running.');
    this.phase = 'lobby';
    for (const p of this.players.values()) Object.assign(p, { team: null, alive: true, briefed: false, arm: null, bullet: false, view: null, diedAt: null });
    for (const s of this.sites) { s.owner = null; s.lockedUntil = 0; }
    Object.assign(this, { scores: { red: 0, blue: 0 }, reveal: null, hold: null, codewords: null, events: [], chat: [], startedAt: null, endsAt: null, result: null });
  }

  // ---------- helpers ----------

  teamOf(team) { return [...this.players.values()].filter((p) => p.team === team); }
  alive(team) { return this.teamOf(team).filter((p) => p.alive); }
  tag(p) { return `${p.name} (${TEAM_NAMES[p.team]})`; }
  label(n) { return this.siteNames[n - 1] || `Site ${n}`; }

  setSiteName(n, name) {
    n = Number(n);
    if (!(n >= 1 && n <= SITE_CODES.length)) fail('No such site.');
    this.siteNames[n - 1] = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 24);
  }

  event(now, kind, text, pub, extra = {}) {
    const e = { id: this.nextEventId++, t: now - (this.startedAt || now), at: now, kind, text, pub, ...extra };
    this.events.push(e);
    if (this.events.length > 2000) this.events.shift();
    return e;
  }

  siteCounts() {
    const c = { red: 0, blue: 0 };
    for (const s of this.sites) if (s.owner) c[s.owner]++;
    return c;
  }

  requireLiving(p) {
    if (this.phase !== 'running') fail('The game is not running.');
    if (!p.alive) fail('You have been eliminated.');
  }

  // ---------- scanning (only from the camera) ----------

  parseCode(raw) {
    let code = String(raw || '').trim().toUpperCase();
    if (code.startsWith(QR_PREFIX)) code = code.slice(QR_PREFIX.length);
    if (code === GENERATOR_CODE) return { kind: 'generator' };
    const idx = SITE_CODES.indexOf(code);
    if (idx >= 0) return { kind: 'site', site: this.sites[idx] };
    fail('That is not a False Colours code.');
  }

  // Returns what this one player sees on the screen they just opened.
  scan(p, raw, now) {
    this.requireLiving(p);
    const found = this.parseCode(raw);
    if (found.kind === 'generator') {
      p.view = null;
      if (p.bullet) return { kind: 'generator', result: 'full' };
      if (now < this.generatorReadyAt) return { kind: 'generator', result: 'empty' };
      p.bullet = true;
      this.generatorReadyAt = now + this.settings.bulletSec * 1000;
      this.event(now, 'bullet', `${this.tag(p)} took a bullet.`, false);
      return { kind: 'generator', result: 'taken', broadcast: 'private' };
    }
    const s = found.site;
    const token = newSecret();
    p.view = { token, site: s.n, lastPing: now, holdStart: null };
    this.event(now, 'look', `${this.tag(p)} scanned ${this.label(s.n)}.`, false);
    const locked = now < s.lockedUntil;
    return { kind: 'site', token, site: s.n, state: locked ? 'locked' : (s.owner || 'unclaimed'), broadcast: 'private' };
  }

  activeView(p, token, now) {
    const v = p.view;
    if (!v || v.token !== token || now - v.lastPing > FIXED.idleMs + FIXED.idleGraceMs) {
      p.view = null;
      fail('The site screen timed out. Scan the code again.');
    }
    return v;
  }

  ping(p, token, now) {
    this.requireLiving(p);
    this.activeView(p, token, now).lastPing = now;
  }

  holdStart(p, token, now) {
    this.requireLiving(p);
    const v = this.activeView(p, token, now);
    v.lastPing = now;
    v.holdStart = now;
  }

  holdEnd(p, token, now) {
    this.requireLiving(p);
    const v = this.activeView(p, token, now);
    if (v.holdStart === null || now - v.holdStart < FIXED.holdMs - FIXED.holdToleranceMs) {
      v.holdStart = null;
      fail('Hold the button for the full 5 seconds.');
    }
    this.arm(p, v.site, now);
    p.view = null;
  }

  leave(p) { p.view = null; }

  // ---------- arm & trigger ----------

  arm(p, siteN, now) {
    this.requireLiving(p);
    const replaced = p.arm && p.arm.site !== siteN ? p.arm.site : null;
    p.arm = { site: siteN, expiresAt: now + this.settings.armMin * 60000 };
    this.event(now, 'arm', `${this.tag(p)} armed ${this.label(siteN)}${replaced ? ` (dropping ${this.label(replaced)})` : ''}.`, false);
  }

  trigger(p, now) {
    this.requireLiving(p);
    if (!p.arm) fail('You have no armed site. Scan a site and hold to arm it.');
    if (now >= p.arm.expiresAt) { p.arm = null; fail('Your arm expired.'); }
    const s = this.sites[p.arm.site - 1];
    if (now < s.lockedUntil) fail(`${this.label(s.n)} is locked. Try again when it unlocks.`);
    const before = s.owner;
    s.owner = p.team;
    s.lockedUntil = now + this.settings.lockSec * 1000;
    p.arm = null;
    const change = before === p.team ? 'kept' : before ? 'flipped' : 'claimed';
    this.event(now, 'trigger', `${this.tag(p)} triggered ${this.label(s.n)}: ${change} for ${TEAM_NAMES[p.team]}.`, false,
      { site: s.n, owner: p.team });
    this.checkSweep(now);
  }

  // ---------- bullets ----------

  shoot(p, targetId, now) {
    this.requireLiving(p);
    if (!p.bullet) fail("You don't have a bullet.");
    const target = this.players.get(targetId);
    if (!target || !target.alive) fail('That player is not in the game.');
    if (target.id === p.id) fail("You can't shoot yourself.");
    p.bullet = false;
    const teamKill = target.team === p.team;
    this.eliminate(target, now);
    if (teamKill) {
      this.eliminate(p, now);
      this.event(now, 'death', `${target.name} and ${p.name} were eliminated.`, true,
        { names: [target.name, p.name] });
      this.event(now, 'shot', `${this.tag(p)} shot their own teammate ${this.tag(target)}, and died too.`, false);
    } else {
      this.event(now, 'death', `${target.name} was eliminated.`, true, { names: [target.name] });
      this.event(now, 'shot', `${this.tag(p)} shot ${this.tag(target)}.`, false);
    }
    this.checkWipeout(now);
  }

  eliminate(p, now) {
    p.alive = false;
    p.diedAt = now;
    p.arm = null;
    p.bullet = false;
    p.view = null;
  }

  // ---------- ghosts ----------

  ghostChat(p, text, now) {
    if (this.phase !== 'running' && this.phase !== 'over') fail('The game is not running.');
    if (p.alive && this.phase === 'running') fail('Only ghosts can use the ghost chat.');
    text = String(text || '').trim().slice(0, 200);
    if (!text) return;
    this.chat.push({ id: this.nextEventId++, name: p.name, team: p.team, text, at: now });
    if (this.chat.length > 300) this.chat.shift();
  }

  // ---------- winning ----------

  finish(now, winner, how) {
    if (this.phase !== 'running') return;
    this.phase = 'over';
    const counts = this.siteCounts();
    this.result = { winner, how, at: now, counts, scores: { ...this.scores } };
    for (const p of this.players.values()) p.view = null;
    const text = winner ? `${TEAM_NAMES[winner]} won by ${how}.` : `The game ended in a draw (${how}).`;
    this.event(now, 'end', text, true);
  }

  checkSweep(now) {
    const c = this.siteCounts();
    for (const t of TEAMS) if (c[t] === this.sites.length) this.finish(now, t, 'clean sweep: holding all 10 sites');
  }

  checkWipeout(now) {
    for (const t of TEAMS) {
      if (this.phase === 'running' && this.alive(t).length === 0) {
        this.finish(now, other(t), `elimination: every ${TEAM_NAMES[t]} player was eliminated`);
      }
    }
  }

  // Runs often. Returns true when something everyone should hear about changed,
  // 'private' when only ghosts need an update, or false.
  tick(now) {
    if (this.phase !== 'running') return false;
    let changed = false;

    // Expire arms and idle site screens.
    for (const p of this.players.values()) {
      if (p.arm && now >= p.arm.expiresAt) p.arm = null; // phones count this down themselves
      if (p.view && now - p.view.lastPing > FIXED.idleMs + FIXED.idleGraceMs) p.view = null;
    }

    // Points: each owned site earns 1 point every 10 seconds.
    while (now >= this.nextPointAt) {
      const c = this.siteCounts();
      this.scores.red += c.red;
      this.scores.blue += c.blue;
      this.nextPointAt += FIXED.pointEveryMs;
      if (!changed) changed = 'private'; // only ghosts see live scores
    }

    // Periodic score reveal for everyone.
    if (now >= this.nextRevealAt) {
      this.reveal = { ...this.scores, at: now };
      this.nextRevealAt = now + this.settings.revealMin * 60000;
      this.event(now, 'reveal', `Score check: Red ${this.scores.red}, Blue ${this.scores.blue}.`, true);
      changed = true;
    }

    // Territory hold.
    const c = this.siteCounts();
    const holder = TEAMS.find((t) => c[t] >= this.settings.territoryTarget) || null;
    if (!holder) {
      if (this.hold) {
        this.hold = null;
        changed = true;
        this.event(now, 'hold', 'The hold clock stopped.', false);
      }
    } else if (!this.hold || this.hold.team !== holder) {
      this.hold = { team: holder, since: now };
      this.event(now, 'hold', `${TEAM_NAMES[holder]} reached ${c[holder]} sites and started the hold clock.`, false);
      changed = true;
    } else if (now - this.hold.since >= this.settings.holdWinSec * 1000) {
      this.finish(now, holder, `territory: holding ${this.settings.territoryTarget}+ sites for ${this.settings.holdWinSec} seconds`);
      return true;
    }

    // Points target.
    const t = this.settings.pointsTarget;
    if (this.scores.red >= t || this.scores.blue >= t) {
      const w = this.scores.red === this.scores.blue ? null : this.scores.red > this.scores.blue ? 'red' : 'blue';
      this.finish(now, w, `points: first to ${t}`);
      return true;
    }

    // Time limit: most sites held, then points.
    if (now >= this.endsAt) {
      let w = null;
      if (c.red !== c.blue) w = c.red > c.blue ? 'red' : 'blue';
      else if (this.scores.red !== this.scores.blue) w = this.scores.red > this.scores.blue ? 'red' : 'blue';
      this.finish(now, w, w ? (c.red !== c.blue ? 'time limit: most sites held' : 'time limit: sites tied, most points') : 'time limit');
      return true;
    }
    return changed;
  }

  // ---------- host & debug ----------

  hostOnly(p) { if (!p || p.id !== this.hostId) fail('Only the host can do that.'); }

  addBot() {
    if (!this.debug) fail('Turn on debug mode first.');
    this.botCount++;
    this.addPlayer(`Bot ${this.botCount}`, { bot: true });
  }

  botAct(botId, act, arg, now) {
    if (!this.debug) fail('Debug mode is off.');
    const b = this.players.get(botId);
    if (!b || !b.bot) fail('No such bot.');
    if (act === 'arm') return this.arm(b, Math.min(10, Math.max(1, Number(arg) || 1)), now), null;
    if (act === 'trigger') return this.trigger(b, now), null;
    if (act === 'bullet') return this.scan(b, GENERATOR_CODE, now);
    if (act === 'shoot') return this.shoot(b, arg, now), null;
    fail('Unknown bot action.');
  }

  // ---------- one entry point for every action ----------

  handle(secret, a, now = Date.now()) {
    const p = this.players.get(this.sessions.get(secret));
    if (!p) fail('You are not in this game.');
    this.touched = now;
    switch (a.type) {
      case 'settings':
        this.hostOnly(p);
        if (this.phase !== 'lobby') fail('Settings are locked once the game starts.');
        this.setSettings(a);
        return { broadcast: true };
      case 'siteName':
        this.hostOnly(p);
        if (this.phase !== 'lobby') fail('Site names are locked once the game starts.');
        this.setSiteName(a.site, a.name);
        return { broadcast: true };
      case 'debug':
        this.hostOnly(p);
        if (this.phase !== 'lobby') fail('Debug mode can only change in the lobby.');
        this.debug = !!a.on;
        if (!this.debug) for (const [id, q] of this.players) if (q.bot) this.players.delete(id);
        return { broadcast: true };
      case 'addBot': this.hostOnly(p); this.addBot(); return { broadcast: true };
      case 'kick': {
        this.hostOnly(p);
        if (this.phase !== 'lobby') fail('You can only remove players in the lobby.');
        if (a.id === this.hostId) fail("You can't remove yourself.");
        this.players.delete(a.id);
        for (const [s, id] of this.sessions) if (id === a.id) this.sessions.delete(s);
        return { broadcast: true };
      }
      case 'start': this.hostOnly(p); this.start(now); return { broadcast: true };
      case 'end': this.hostOnly(p); this.finish(now, null, 'ended by the host'); return { broadcast: true };
      case 'again': this.hostOnly(p); this.reset(); return { broadcast: true };
      case 'briefed': p.briefed = true; return { broadcast: 'private' };
      case 'scan': {
        const r = this.scan(p, a.code, now);
        return { broadcast: r.broadcast || false, reply: { ...r, broadcast: undefined } };
      }
      case 'debugScan': {
        if (!this.debug) fail('Debug mode is off.');
        const n = Number(a.site);
        const code = n === 0 ? GENERATOR_CODE : SITE_CODES[n - 1];
        if (!code) fail('No such site.');
        const r = this.scan(p, code, now);
        return { broadcast: r.broadcast || false, reply: { ...r, broadcast: undefined } };
      }
      case 'ping': this.ping(p, a.token, now); return {};
      case 'holdStart': this.holdStart(p, a.token, now); return {};
      case 'holdEnd': this.holdEnd(p, a.token, now); return { broadcast: 'private', message: 'Site armed. Trigger it from anywhere.' };
      case 'leave': this.leave(p); return {};
      case 'trigger': {
        const site = p.arm && p.arm.site;
        this.trigger(p, now);
        // Players armed on this site need to see it lock. Nobody else hears about it.
        const also = [...this.players.values()].filter((q) => q.arm && q.arm.site === site).map((q) => q.id);
        return { broadcast: this.phase === 'over' ? true : 'private', also, message: 'Triggered.' };
      }
      case 'shoot': this.shoot(p, a.target, now); return { broadcast: true };
      case 'chat': this.ghostChat(p, a.text, now); return { broadcast: this.phase === 'over' ? true : 'private' };
      case 'botAct': {
        this.hostOnly(p);
        const r = this.botAct(a.bot, a.act, a.arg, now);
        return { broadcast: true, message: r && r.kind === 'generator' ? `Bot generator scan: ${r.result}` : null };
      }
      default: fail('Unknown action.');
    }
  }

  // ---------- what each phone is allowed to see ----------

  viewFor(secret, now = Date.now()) {
    const p = this.players.get(this.sessions.get(secret));
    if (!p) return null;
    const isHost = p.id === this.hostId;
    const base = {
      game: this.code, phase: this.phase, now, isHost, debug: this.debug,
      siteNames: this.siteNames,
      me: { id: p.id, name: p.name, alive: p.alive },
      players: [...this.players.values()].map((q) => ({ id: q.id, name: q.name, alive: q.alive, bot: q.bot || undefined, host: q.id === this.hostId || undefined })),
    };

    if (this.phase === 'lobby') {
      return { ...base, settings: this.settings, customWords: this.customWords.join(', '), minPlayers: this.debug ? 2 : FIXED.minPlayers };
    }

    if (this.phase === 'over') {
      return {
        ...base,
        result: this.result,
        teams: [...this.players.values()].map((q) => ({ id: q.id, name: q.name, team: q.team, alive: q.alive })),
        codewords: this.codewords,
        timeline: this.events.filter((e) => e.kind !== 'look' && e.kind !== 'teams'),
        sites: this.sites.map((s) => ({ n: s.n, owner: s.owner })),
        scores: this.scores,
        chat: this.chat,
        startedAt: this.startedAt,
      };
    }

    // Running.
    const hold = this.hold ? { endsAt: this.hold.since + this.settings.holdWinSec * 1000 } : null;
    const common = {
      ...base,
      startedAt: this.startedAt, endsAt: this.endsAt,
      reveal: this.reveal, nextRevealAt: this.nextRevealAt,
      hold,
      feed: this.events.filter((e) => e.pub).slice(-30),
      settings: { lockSec: this.settings.lockSec, armMin: this.settings.armMin, territoryTarget: this.settings.territoryTarget, holdWinSec: this.settings.holdWinSec, pointsTarget: this.settings.pointsTarget },
    };

    if (!p.alive) {
      // Ghost Mode: everything.
      return {
        ...common,
        ghost: true,
        hold: this.hold ? { ...hold, team: this.hold.team } : null,
        teams: [...this.players.values()].map((q) => ({
          id: q.id, name: q.name, team: q.team, alive: q.alive, bullet: q.bullet,
          arm: q.arm ? { site: q.arm.site, expiresAt: q.arm.expiresAt } : null,
        })),
        codewords: this.codewords,
        sites: this.sites.map((s) => ({ n: s.n, owner: s.owner, lockedUntil: s.lockedUntil })),
        scores: this.scores,
        generatorReadyAt: this.generatorReadyAt,
        events: this.events.filter((e) => e.kind !== 'teams').slice(-150),
        chat: this.chat,
      };
    }

    const me = {
      ...base.me,
      bullet: p.bullet,
      arm: p.arm ? {
        site: p.arm.site, expiresAt: p.arm.expiresAt,
        locked: now < this.sites[p.arm.site - 1].lockedUntil,
        lockedUntil: now < this.sites[p.arm.site - 1].lockedUntil ? this.sites[p.arm.site - 1].lockedUntil : 0,
      } : null,
    };
    // Team and codeword: only until the player taps "Got it" on the briefing.
    if (!p.briefed) { me.team = p.team; me.codeword = this.codewords[p.team]; }
    const out = { ...common, me };
    if (isHost && this.debug) {
      // Debug games are tests, so the host gets the bot controls (and can see bots' arms).
      out.bots = [...this.players.values()].filter((q) => q.bot).map((q) => ({
        id: q.id, name: q.name, alive: q.alive, bullet: q.bullet, arm: q.arm && q.arm.site,
      }));
    }
    return out;
  }

  playerId(secret) { return this.sessions.get(secret) || null; }

  // Ghosts, and the host of a debug test game, get every update.
  seesEverything(secret) {
    const p = this.players.get(this.sessions.get(secret));
    return !!p && (!p.alive || (this.debug && p.id === this.hostId));
  }

  // Host-only data for printing the QR cards.
  printCards() {
    return {
      prefix: QR_PREFIX,
      sites: SITE_CODES.map((code, i) => ({ n: i + 1, code })),
      generator: GENERATOR_CODE,
    };
  }
}

module.exports = { Game, GameError, DEFAULTS, LIMITS, FIXED, SITE_CODES, GENERATOR_CODE, QR_PREFIX, CODEWORDS };
