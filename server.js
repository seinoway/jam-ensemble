import { createServer } from 'node:http';
import { randomBytes, randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { MAX_LIST, Playback } from './lib/playback.js';
import { SyncDriver } from './extension/sync-driver.js';
import { SpotifyBackend, finishLogin, spotifyClientId, startLogin } from './lib/spotify.js';
import { extensionZip } from './lib/extension-zip.js';
import { checked, spotifyLibrary, appleKeysReady, appleToken, itunesAlbum, itunesAlbums, lookup, parseLink, resolve, searchApple, searchSpotifyAll } from './lib/catalog.js';
import { withoutRepeats } from './lib/match.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
const FIXED_URL = (process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 10; // ~8·10^14 possibilités : impossible à deviner
const TOKEN_IDLE_MS = 30 * 60e3; // connexion Spotify sans jam : oubliée après ce délai
const MAX_ROOMS = 200;
const MAX_MEMBERS = 12;
const ROOM_IDLE_MS = 2 * 3600e3;
const MAX_SESSIONS = 5000;
const LIST_PAGE = 50; // titres par envoi quand on ajoute une playlist
const MAX_SOCKETS = 6; // onglets par personne
const LINK_MS = 60e3; // validité du jeton qui relie Spotify à l'extension
const MEMBER_GRACE_MS = 60e3; // temps laissé pour revenir après une coupure

// ---------- Limites de débit ----------

// Seau à jetons : `burst` d'un coup, puis `perSecond` en continu.
function limiter(burst, perSecond) {
  let left = burst;
  let at = Date.now();
  return () => {
    const now = Date.now();
    left = Math.min(burst, left + ((now - at) / 1000) * perSecond);
    at = now;
    if (left < 1) return false;
    left--;
    return true;
  };
}

// ---------- Sessions (un navigateur = une session) ----------

const sessions = new Map(); // sid -> { id, spotify, login, seen }

// Préfixe __Host- : un autre site hébergé au même endroit ne peut pas poser ce cookie.
const isHttps = (req) => baseUrl(req).startsWith('https:');
const COOKIE = /(?:^|;\s*)jam_sid=([\w-]{32})(?:;|$)/;
const HOST_COOKIE = /(?:^|;\s*)__Host-jam_sid=([\w-]{32})(?:;|$)/;

function sessionFrom(req) {
  const sid = (isHttps(req) ? HOST_COOKIE : COOKIE).exec(req.headers.cookie ?? '')?.[1];
  const s = sid && sessions.get(sid);
  if (s) s.seen = Date.now();
  return s || null;
}

function newSession(sid) {
  const s = {
    id: randomBytes(6).toString('base64url'), spotify: null, spotifyAt: 0, login: null, loginEpoch: 0, flash: null, sockets: 0, seen: Date.now(),
    allowRoom: limiter(5, 1 / 30), allowSearch: limiter(25, 1), allowAdd: limiter(20, 0.5),
  };
  if (sessions.size >= MAX_SESSIONS) {
    const idle = [...sessions].find(([, x]) => !x.spotify && !x.sockets);
    if (idle) sessions.delete(idle[0]);
  }
  sessions.set(sid, s);
  return s;
}

// L'extension rejoint un jam sans page ouverte. Elle n'utilise jamais le cookie
// du site : une autre extension ne peut donc pas agir au nom de la personne.
// Sa clé, tirée au hasard, sert seulement à retrouver sa place après une coupure.
function extensionSession(req) {
  if (!/^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.origin ?? '')) return null;
  const key = /^jam\.([\w-]{32})$/.exec(req.headers['sec-websocket-protocol'] ?? '')?.[1];
  if (!key) return null;
  const sid = `ext:${key}`; // « : » est impossible dans un cookie de session
  const s = sessions.get(sid) ?? newSession(sid);
  s.extension = true;
  s.seen = Date.now();
  return s;
}

// Compte Spotify connecté sur le site, à confier à l'extension du même navigateur.
// Le jeton ne sert qu'une fois, et seule la page de la personne peut l'obtenir.
const links = new Map(); // jeton -> { from, at }
function createLink(from) {
  for (const [token, l] of links) if (l.from === from || Date.now() - l.at > LINK_MS) links.delete(token);
  const token = randomBytes(24).toString('base64url');
  links.set(token, { from, at: Date.now() });
  return token;
}
function claimLink(token, session) {
  const link = links.get(token);
  if (!session.extension || !link) return false;
  links.delete(token);
  if (Date.now() - link.at > LINK_MS || !link.from.spotify) return false;
  session.spotify = link.from.spotify;
  session.spotifyAt = Date.now();
  if (!inAnyRoom(link.from)) link.from.spotify = null; // le site n'en a plus besoin
  return true;
}

function openSession(req, res) {
  let s = sessionFrom(req);
  if (!s) {
    const sid = randomBytes(24).toString('base64url');
    s = newSession(sid);
    res.setHeader('set-cookie', `${isHttps(req) ? '__Host-' : ''}jam_sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${isHttps(req) ? '; Secure' : ''}`);
  }
  return s;
}

function baseUrl(req) {
  if (FIXED_URL) return FIXED_URL;
  const proto = String(req.headers['x-forwarded-proto'] ?? 'http').split(',')[0].trim();
  return `${proto === 'https' ? 'https' : 'http'}://${req.headers.host}`;
}

// ---------- Jams ----------

const rooms = new Map();

// Résultats de recherche récents, propres à chaque jam : les titres peuvent
// venir du navigateur d'un membre, ils ne doivent pas fuiter ailleurs.
function remember({ trackCache }, tracks) {
  for (const t of tracks) {
    trackCache.delete(t.key);
    trackCache.set(t.key, t);
  }
  while (trackCache.size > 2000) trackCache.delete(trackCache.keys().next().value);
  return tracks;
}

const newCode = () => Array.from({ length: CODE_LENGTH }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');

function createRoom(owner) {
  if (rooms.size >= MAX_ROOMS) {
    // Des jams vides créés en masse ne doivent bloquer personne.
    const empty = [...rooms.values()].find((r) => !r.members.size);
    if (!empty) return null;
    rooms.delete(empty.code);
  }
  const code = newCode();
  const room = { code, owner, oldCodes: new Set(), playback: new Playback(), members: new Map(), trackCache: new Map(), touched: Date.now(), pushed: -1 };
  rooms.set(code, room);
  return room;
}

// Après une exclusion, l'ancien code ne sert plus qu'aux membres déjà présents.
function findRoom(code, session) {
  return rooms.get(code) ?? [...rooms.values()].find((r) => r.oldCodes.has(code) && r.members.has(session.id)) ?? null;
}

// Son propre compte, sinon celui d'un membre qui a choisi d'écouter sur Spotify,
// et dans une limite raisonnable.
function spotifyAccount(room, preferred) {
  if (preferred?.spotify) return preferred.spotify;
  const lender = [...room.members.values()].find((m) => m.service === 'spotify' && m.session.spotify);
  return lender?.allowLend() ? lender.session.spotify : null;
}

// Passe par le navigateur d'une personne sur Apple Music pour chercher un titre.
let nextLookup = 1;
function appleRemote(room, preferred) {
  // Son propre navigateur, sinon celui du créateur du jam. Jamais celui d'un
  // autre membre, qui pourrait répondre n'importe quoi.
  const members = [...room.members.values()].filter((m) => m.appleSocket);
  return askBrowser(members.find((x) => x.session === preferred) ?? members.find((x) => x.id === room.owner));
}
// Dernier recours pour retrouver un titre déjà choisi : un autre membre sur Apple Music.
// Sa réponse est contrôlée, et ne change que ce qu'entendent les personnes sur Apple Music.
const appleGuest = (room, preferred) => (appleRemote(room, preferred) ? null : askBrowser([...room.members.values()].find((m) => m.appleSocket)));

function askBrowser(m) {
  if (!m) return null;
  return (query) => new Promise((done, fail) => {
    const id = nextLookup++;
    const timer = setTimeout(() => { m.lookups.delete(id); fail(new Error('délai')); }, 6000);
    m.lookups.set(id, (songs) => {
      clearTimeout(timer);
      m.lookups.delete(id);
      if (Array.isArray(songs)) done(songs);
      else fail(new Error('recherche impossible')); // panne du navigateur, pas une liste vide
    });
    send(m.appleSocket, { type: 'lookup', id, query });
  });
}

function memberView(m, recipient) {
  const self = m === recipient;
  return {
    id: m.id, name: m.name, service: m.service, free: m.free, online: m.sockets.size > 0,
    status: m.status, message: self ? m.message : null, driftMs: m.driftMs, offsetMs: m.offsetMs,
    device: self ? m.backend?.devices.find((d) => d.id === m.backend.deviceId)?.name ?? null : null,
  };
}

function snapshot(room, recipient) {
  const p = room.playback;
  const members = [...room.members.values()].map((m) => memberView(m, recipient));
  return { type: 'state', code: room.code, owner: room.owner, target: p.target(), members };
}

const send = (ws, msg) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg)); };

// La file peut être longue : chaque page ne la reçoit que si elle a changé.
function broadcast(room) {
  const queue = room.playback.queue.map(({ id, title, artist, artwork, addedBy, missing }) => ({ id, title, artist, artwork, addedBy, missing }));
  const version = JSON.stringify(queue);
  for (const m of room.members.values()) {
    if (!m.sockets.size) continue;
    const state = snapshot(room, m);
    const light = JSON.stringify(state);
    let full;
    for (const ws of m.sockets) {
      if (ws.readyState !== ws.OPEN) continue;
      if (ws.queueSent === version) { ws.send(light); continue; }
      ws.queueSent = version;
      ws.send(full ??= JSON.stringify({ ...state, queue }));
    }
  }
}

// Regroupe les rafales de mises à jour de statut.
function broadcastSoon(room) {
  room.timer ??= setTimeout(() => { room.timer = null; broadcast(room); }, 150);
}

// Diffuse l'état et, si la lecture a changé, repointe les lecteurs Spotify.
function commit(room) {
  room.touched = Date.now();
  if (room.pushed !== room.playback.rev) {
    room.pushed = room.playback.rev;
    for (const m of room.members.values()) m.driver?.setTarget(room.playback.target());
  }
  broadcast(room);
  fill(room).catch((e) => console.error('fill', e.message));
}

function setStatus(room, m, { status, message = null, driftMs = null }) {
  m.status = status;
  m.message = message;
  m.driftMs = driftMs;
  broadcastSoon(room);
}

// `free` : Spotify sans Premium. Le son sort du lecteur officiel affiché dans la page
// de la personne ; le serveur ne pilote rien et n'a pas besoin de son compte.
async function setService(room, m, service, free = false) {
  if (m.service === service && m.free === free && (service !== 'spotify' || free || m.driver)) return;
  const old = m.driver;
  m.driver = m.backend = null;
  m.appleSocket = m.freeSocket = null;
  m.service = service;
  m.free = free;
  setStatus(room, m, { status: 'idle' });
  await old?.stop();
  // Parti ou exclu entre-temps : ne pas laisser un lecteur tourner dans son dos.
  if (m.service !== service || m.free !== free || room.members.get(m.id) !== m) return;
  if (service === 'spotify' && !free) {
    if (!m.session.spotify) return;
    m.backend = new SpotifyBackend(m.session.spotify);
    m.driver = new SyncDriver({ service: 'spotify', backend: m.backend, calmMs: 10000, onStatus: (s) => m.service === 'spotify' && !m.free && setStatus(room, m, s) });
    m.driver.setOffset(m.offsetMs);
    m.driver.setTarget(room.playback.target());
  }
  if (service) searchAgain(room, service);
}

// ---------- Correspondance entre services ----------

// On ne cherche que le titre en cours et les prochains : une playlist entière
// d'un coup ferait bloquer l'app par Spotify.
const AHEAD = 5;
const MAX_FAILS = 5; // pannes avant de déclarer un titre introuvable
const RETRY_MS = 10e3; // attente après une panne, doublée à chaque fois
const added = new WeakMap(); // titre -> { session, fails, retryAt }
const servicesIn = (room) => new Set([...room.members.values()].map((m) => m.service).filter(Boolean));

// Cherche `t` sur les services utilisés dans le jam. Renvoie true si on a appris
// quelque chose. `t.missing` : services où le titre est vraiment introuvable.
async function complete(room, t, session = added.get(t)?.session) {
  if (Date.now() < (added.get(t)?.retryAt ?? 0)) return false;
  const by = session && room.members.get(session.id)?.session;
  let learned = false;
  for (const s of servicesIn(room)) {
    if (t[s] || t.missing?.includes(s)) continue;
    const account = s === 'spotify' || (!t.isrc && t.spotify) ? spotifyAccount(room, by) : null;
    if (s === 'spotify' && !account) continue;
    let found = false;
    try {
      found = await resolve(t, s, account, appleRemote(room, by), appleGuest(room, by));
    } catch (e) {
      // Panne passagère : on réessaiera, sauf si elle se répète.
      const memo = added.get(t);
      if (e.code === 'busy' || !memo) continue;
      if (++memo.fails < MAX_FAILS) {
        memo.retryAt = Date.now() + RETRY_MS * 2 ** (memo.fails - 1);
        continue;
      }
    }
    if (!found && !t[s] && !t.missing?.includes(s)) t.missing = [...(t.missing ?? []), s];
    learned = true;
  }
  return learned;
}
const atMost = (ms, promise) => Promise.race([promise, new Promise((r) => setTimeout(r, ms))]);

async function fill(room) {
  if (room.filling) { room.refill = true; return; }
  room.filling = true;
  try {
    do {
      room.refill = false;
      const { current, queue } = room.playback;
      for (const t of [current, ...queue.slice(0, AHEAD)]) {
        if (!t || !(await complete(room, t))) continue;
        if (t === room.playback.current) room.playback.rev++;
        commit(room);
      }
    } while (room.refill && rooms.get(room.code) === room);
  } finally {
    room.filling = false;
  }
}

// Un service arrive dans le jam, ou son lecteur est prêt : on retente ce qui manquait.
function searchAgain(room, service) {
  for (const t of [room.playback.current, ...room.playback.queue]) {
    if (t?.missing) t.missing = t.missing.filter((s) => s !== service);
    const memo = t && added.get(t);
    if (memo) memo.fails = memo.retryAt = 0;
  }
  fill(room).catch((e) => console.error('fill', e.message));
}

const inAnyRoom = (session) => [...rooms.values()].some((r) => r.members.has(session.id));

// `cancelLogin` : départ voulu, une connexion Spotify en cours doit aussi être annulée.
function dropMember(room, m, cancelLogin = false) {
  room.members.delete(m.id);
  m.driver?.stop();
  // Plus dans aucun jam : on oublie l'autorisation Spotify.
  if (!inAnyRoom(m.session)) m.session.spotify = null;
  if (cancelLogin) { m.session.login = null; m.session.loginEpoch++; }
  broadcast(room);
}

setInterval(() => {
  for (const room of rooms.values()) if (room.playback.tick()) commit(room);
}, 200).unref();

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    fill(room).catch((e) => console.error('fill', e.message));
    for (const m of [...room.members.values()]) {
      if (m.sockets.size) { room.touched = now; continue; }
      // Un ami Spotify peut fermer la page et verrouiller son téléphone : la
      // musique continue, donc il reste membre tant qu'il écoute vraiment.
      const listening = m.service === 'spotify' && !m.free && !m.driver?.detached && room.playback.playing;
      if (listening) m.leftAt = now;
      else if (now - m.leftAt > (m.service === 'spotify' && !m.free ? 15 * 60e3 : MEMBER_GRACE_MS)) dropMember(room, m);
    }
    const idleLimit = room.members.size ? ROOM_IDLE_MS : 10 * 60e3;
    if (!room.playback.playing && now - room.touched > idleLimit) {
      for (const m of [...room.members.values()]) dropMember(room, m);
      rooms.delete(room.code);
    }
  }
  const inRoom = new Set([...rooms.values()].flatMap((r) => [...r.members.values()].map((m) => m.session)));
  for (const [sid, s] of sessions) {
    if (inRoom.has(s)) continue;
    if (s.spotify && now - s.spotifyAt > TOKEN_IDLE_MS) s.spotify = null;
    if (now - s.seen > 24 * 3600e3) sessions.delete(sid);
  }
}, 10e3).unref();

// ---------- HTTP ----------

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json',
};
// Fichiers partagés entre le serveur, la page et l'extension.
const SHARED = Object.fromEntries(['sync-driver', 'apple-driver', 'apple-command'].map((n) => [`/js/${n}.js`, `extension/${n}.js`]));

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};
const redirect = (res, to) => { res.writeHead(302, { location: to, 'cache-control': 'no-store' }); res.end(); };

async function file(res, path) {
  try {
    const data = await readFile(path);
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Introuvable');
  }
}

// Interdit tout script, cadre ou envoi vers un autre site que le nôtre.
function protect(req, res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  if (isHttps(req)) res.setHeader('strict-transport-security', 'max-age=31536000');
  const host = new URL(baseUrl(req)).host;
  // Avec la clé développeur facultative, le lecteur d'Apple tourne dans la page.
  const apple = appleKeysReady();
  const from = apple ? ' https://*.apple.com' : '';
  res.setHeader('content-security-policy', [
    "default-src 'self'", `script-src 'self'${apple ? ' https://js-cdn.music.apple.com' : ''}`, 'worker-src blob:',
    `style-src 'self'${apple ? " 'unsafe-inline'" : ''}`, 'img-src https: data: \'self\'', `connect-src 'self' ws://${host} wss://${host}${from}`,
    `media-src ${apple ? 'blob: https:' : "'none'"}`, `frame-src 'self'${apple ? ' https://*.apple.com' : ''}`,
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '));
}

// Page qui contient le lecteur officiel de Spotify (« Spotify gratuit »). Son script a besoin
// d'« unsafe-eval » : on l'accorde ici seulement, et cette page ne peut rien envoyer ailleurs.
function allowWidget(res, extensionId = null) {
  if (extensionId) res.removeHeader('x-frame-options'); // origine exacte dans frame-ancestors
  else res.setHeader('x-frame-options', 'SAMEORIGIN');
  res.setHeader('content-security-policy', [
    "default-src 'none'", "script-src 'self' 'unsafe-eval' https://open.spotify.com/embed/iframe-api/ https://embed-cdn.spotifycdn.com/_next/static/",
    "style-src 'self'", 'frame-src https://open.spotify.com/embed/', "base-uri 'none'", "form-action 'none'",
    extensionId ? `frame-ancestors chrome-extension://${extensionId}` : "frame-ancestors 'self'",
  ].join('; '));
}

// Vrai si la navigation part d'une de nos pages, pas d'un lien posé ailleurs.
function fromOurPage(req) {
  const site = req.headers['sec-fetch-site'];
  if (site) return site === 'same-origin';
  try { return new URL(req.headers.referer).host === new URL(baseUrl(req)).host; } catch { return false; }
}

const cleanCode = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);

async function handle(req, res) {
  protect(req, res);
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  const base = baseUrl(req);

  // Spotify refuse « localhost » comme adresse de retour, mais accepte 127.0.0.1.
  if (!FIXED_URL && /^localhost(:|$)/.test(req.headers.host ?? '')) {
    return redirect(res, base.replace('//localhost', '//127.0.0.1') + req.url);
  }
  if (path === '/api/rooms' && req.method === 'POST') {
    const s = openSession(req, res);
    if (!s.allowRoom()) return json(res, 429, { error: 'Trop de jams créés, attends une minute.' });
    const room = createRoom(s.id);
    return room ? json(res, 200, { code: room.code }) : json(res, 503, { error: 'Trop de jams ouverts, réessaie plus tard.' });
  }
  if (path === '/api/extension-link' && req.method === 'POST') {
    const s = fromOurPage(req) ? sessionFrom(req) : null;
    return s?.spotify ? json(res, 200, { token: createLink(s) }) : json(res, 403, { error: 'Connecte d’abord ton compte Spotify.' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Méthode non autorisée' });

  if (path === '/healthz') return json(res, 200, { ok: true });
  if (path === '/api/config') {
    const s = openSession(req, res);
    const flash = s.flash; // résultat de la connexion Spotify, montré une fois
    s.flash = null;
    return json(res, 200, {
      flash,
      spotifyReady: Boolean(spotifyClientId()),
      spotifyConnected: Boolean(s.spotify),
      spotifyName: s.spotify?.name ?? null,
      redirectUri: `${base}/auth/spotify/callback`,
      appleToken: appleKeysReady() ? appleToken(base) : null,
    });
  }
  if (path === '/api/search') return search(req, res, url);
  if (path === '/api/albums') return albums(req, res, url);
  if (path === '/api/library') return library(req, res, url);

  if (path === '/auth/spotify/login') {
    if (!spotifyClientId()) return redirect(res, '/');
    // Sinon un lien piégé pourrait relier ton Spotify au jam d'un inconnu.
    if (!fromOurPage(req)) return redirect(res, '/');
    const s = openSession(req, res);
    const login = startLogin(`${base}/auth/spotify/callback`);
    s.login = { state: login.state, verifier: login.verifier, room: cleanCode(url.searchParams.get('room')), extension: url.searchParams.has('extension') };
    return redirect(res, login.url);
  }
  if (path === '/auth/spotify/callback') {
    const s = sessionFrom(req);
    const login = s?.login;
    const back = (error) => {
      if (s) s.flash = error ? { error } : { spotify: login.room };
      redirect(res, login?.extension ? '/extension-spotify' : login?.room ? `/j/${login.room}` : '/');
    };
    if (!login || url.searchParams.get('state') !== login.state) return back('La connexion a expiré, recommence.');
    s.login = null;
    if (!url.searchParams.get('code')) return back('Connexion Spotify annulée.');
    try {
      const epoch = s.loginEpoch;
      const account = await finishLogin(url.searchParams.get('code'), login.verifier, `${base}/auth/spotify/callback`);
      if (s.loginEpoch !== epoch) return back('Tu as quitté le jam : connexion Spotify annulée.');
      s.spotify = account;
      s.spotifyAt = Date.now();
      // Compte reconnecté en cours de jam : on relance le lecteur avec les nouveaux jetons.
      for (const room of rooms.values()) {
        const m = room.members.get(s.id);
        if (m?.free) searchAgain(room, 'spotify'); // le compte ne sert qu'à trouver les titres
        else if (m?.service === 'spotify') { await setService(room, m, null); await setService(room, m, 'spotify'); }
      }
      return back();
    } catch (e) {
      return back(e.message);
    }
  }

  if (path === '/' || /^\/j\/[A-Za-z0-9-]{1,14}$/.test(path)) return file(res, join(ROOT, 'public/index.html'));
  if (path === '/aide-spotify' || path === '/extension-spotify') return file(res, join(ROOT, `public${path}.html`));
  if (path === '/lecteur-spotify') { allowWidget(res); return file(res, join(ROOT, 'public/lecteur-spotify.html')); }
  const game = /^\/lecteur-spotify-jeu\/([a-p]{32})$/.exec(path);
  if (game) { allowWidget(res, game[1]); return file(res, join(ROOT, 'public/lecteur-spotify.html')); }
  if (path === '/jam-apple-music.zip') {
    const zip = await extensionZip(join(ROOT, 'extension'), base);
    res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="extension-jam.zip"', 'cache-control': 'no-cache' });
    return res.end(zip);
  }
  if (SHARED[path]) return file(res, join(ROOT, SHARED[path]));
  let rel;
  try { rel = normalize(decodeURIComponent(path)); } catch { return json(res, 400, { error: 'Adresse invalide' }); }
  if (rel.includes('..') || rel.includes('\0')) return json(res, 400, { error: 'Adresse invalide' });
  return file(res, join(ROOT, 'public', rel));
}

async function search(req, res, url) {
  const s = sessionFrom(req);
  const room = s && findRoom(cleanCode(url.searchParams.get('room')), s);
  const m = room?.members.get(s.id);
  if (!m) return json(res, 403, { error: 'Rejoins d’abord le jam.' });
  if (!s.allowSearch()) return json(res, 429, { error: 'Doucement, réessaie dans quelques secondes.' });
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 300);
  if (!q) return json(res, 200, { tracks: [] });
  const account = spotifyAccount(room, s);
  try {
    const link = parseLink(q);
    if (link) return json(res, 200, { tracks: remember(room, [await lookup(link, account)].filter(Boolean)) });
    if (m.service === 'spotify' && s.spotify) {
      const { tracks, albums } = await searchSpotifyAll(s.spotify, q);
      return json(res, 200, { tracks: remember(room, withoutRepeats(tracks)), albums });
    }
    return json(res, 200, { tracks: remember(room, withoutRepeats(await searchApple(q, 12, appleRemote(room, s)))) });
  } catch (e) {
    return json(res, 502, { error: e.message });
  }
}

// Albums du catalogue public d'Apple, quand le navigateur de la personne ne sait pas les chercher.
async function albums(req, res, url) {
  const s = sessionFrom(req);
  const room = s && findRoom(cleanCode(url.searchParams.get('room')), s);
  if (!room?.members.get(s.id)) return json(res, 403, { error: 'Rejoins d’abord le jam.' });
  if (!s.allowSearch()) return json(res, 429, { error: 'Doucement, réessaie dans quelques secondes.' });
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 300);
  try {
    return json(res, 200, { albums: q && !parseLink(q) ? await itunesAlbums(q) : [] });
  } catch (e) {
    return json(res, 502, { error: e.message });
  }
}

// Toujours le compte de la personne qui demande, jamais celui d'un autre membre.
async function library(req, res, url) {
  const s = sessionFrom(req);
  const room = s && findRoom(cleanCode(url.searchParams.get('room')), s);
  if (!room?.members.get(s.id)) return json(res, 403, { error: 'Rejoins d’abord le jam.' });
  const [kind, id] = [url.searchParams.get('kind'), url.searchParams.get('id') ?? ''];
  // Un album Apple Music a un numéro ; il se lit sans compte.
  const publicAlbum = kind === 'album' && /^\d{1,20}$/.test(id);
  if (!publicAlbum && !s.spotify) return json(res, 403, { error: 'Connecte d’abord ton compte Spotify.', code: 'auth' });
  if (!s.allowSearch()) return json(res, 429, { error: 'Doucement, réessaie dans quelques secondes.' });
  const offset = Math.min(10000, Math.max(0, Number.parseInt(url.searchParams.get('offset'), 10) || 0));
  try {
    const out = publicAlbum ? await itunesAlbum(id, offset) : await spotifyLibrary(s.spotify, kind, id, offset);
    if (out.tracks) remember(room, out.tracks);
    return json(res, 200, out);
  } catch (e) {
    return json(res, 502, { error: e.message, code: e.code });
  }
}

const server = createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: 'Erreur du serveur' });
    else res.end();
  });
});

// ---------- Temps réel ----------

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

server.on('upgrade', (req, socket, head) => {
  // Node n'écoute plus les erreurs de ce socket : sans ceci, une coupure
  // brutale du client arrêterait tout le serveur.
  const onError = () => socket.destroy();
  socket.on('error', onError);
  let sameSite = false;
  try { sameSite = new URL(req.headers.origin).host === new URL(baseUrl(req)).host; } catch { /* pas d'origine */ }
  let session = null;
  if (req.url === '/ws' && sameSite) session = sessionFrom(req);
  if (req.url === '/ws-extension') session = extensionSession(req);
  if (!session || session.sockets >= MAX_SOCKETS) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  socket.off('error', onError); // « ws » pose sa propre surveillance
  wss.handleUpgrade(req, socket, head, (ws) => connect(ws, session));
});

function connect(ws, session) {
  let room = null;
  let me = null;
  const allowMessage = limiter(200, 30);
  session.sockets++;
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});

  ws.on('message', async (raw) => {
    if (!allowMessage()) return ws.terminate();
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    try {
      if (msg?.type === 'clock') return send(ws, { type: 'clock', t0: msg.t0, server: Date.now() });
      if (msg?.type === 'hello') return hello(msg);
      if (me && room.members.get(me.id) === me) await action(msg);
    } catch (e) {
      send(ws, { type: 'error', message: e.message });
    }
  });

  ws.on('close', () => {
    session.sockets--;
    if (!me) return;
    me.sockets.delete(ws);
    if (me.appleSocket === ws || me.freeSocket === ws) {
      me.appleSocket = me.freeSocket = null;
      setStatus(room, me, { status: 'idle' });
    }
    if (!me.sockets.size) me.leftAt = Date.now();
    broadcastSoon(room);
  });

  function hello(msg) {
    if (me) return;
    const found = findRoom(cleanCode(msg.code), session);
    if (!found) {
      // Un seul essai par connexion.
      send(ws, { type: 'gone' });
      return ws.close();
    }
    let m = found.members.get(session.id);
    if (!m) {
      if (found.members.size >= MAX_MEMBERS) throw new Error('Ce jam est complet.');
      m = { id: session.id, session, service: null, free: false, sockets: new Set(), status: 'idle', message: null, driftMs: null, offsetMs: 0, driver: null, backend: null, appleSocket: null, freeSocket: null, lookups: new Map(), allowLend: limiter(60, 2) };
      found.members.set(m.id, m);
    }
    m.name = String(msg.name ?? '').trim().slice(0, 24) || m.name || session.spotify?.name || 'Invité';
    m.sockets.add(ws);
    room = found;
    me = m;
    room.touched = Date.now();
    send(ws, { type: 'welcome', id: m.id, service: m.service });
    broadcast(room);
  }

  async function action(msg) {
    const p = room.playback;
    let changed = false;
    switch (msg.type) {
      case 'service': {
        const service = ['spotify', 'apple'].includes(msg.service) ? msg.service : null;
        const free = service === 'spotify' && msg.free === true;
        if (service === 'spotify' && !free && !session.spotify) throw new Error('Connecte d’abord ton compte Spotify.');
        await setService(room, me, service, free);
        return broadcast(room);
      }
      // Côté Apple Music, un seul onglet joue : le dernier qui se déclare.
      case 'apple-player': {
        if (me.service !== 'apple') return;
        if (me.appleSocket && me.appleSocket !== ws) send(me.appleSocket, { type: 'apple-elsewhere' });
        me.appleSocket = ws;
        searchAgain(room, 'apple');
        return;
      }
      case 'free-player': {
        if (!me.free) return;
        if (me.freeSocket && me.freeSocket !== ws) send(me.freeSocket, { type: 'free-elsewhere' });
        me.freeSocket = ws;
        return;
      }
      case 'lookup-result':
        if (me.appleSocket === ws) me.lookups.get(msg.id)?.(msg.songs);
        return;
      case 'status': {
        if (me.appleSocket !== ws && me.freeSocket !== ws) return;
        return setStatus(room, me, {
          status: String(msg.status).slice(0, 20),
          message: msg.message ? String(msg.message).slice(0, 200) : null,
          driftMs: Number.isFinite(msg.driftMs) ? Math.round(msg.driftMs) : null,
        });
      }
      case 'offset': {
        me.offsetMs = Math.min(2000, Math.max(-2000, Math.round(Number(msg.ms)) || 0));
        me.driver?.setOffset(me.offsetMs);
        return broadcastSoon(room);
      }
      case 'rejoin':
        me.driver?.rejoin();
        return;
      case 'claim':
        if (!claimLink(msg.token, session)) throw new Error('La connexion a expiré, recommence.');
        await setService(room, me, null);
        await setService(room, me, 'spotify');
        send(ws, { type: 'claimed' });
        return broadcast(room);
      case 'devices':
        if (me.backend) send(ws, { type: 'devices', devices: await me.backend.refreshDevices(), chosen: me.backend.deviceId });
        return;
      case 'device': {
        const d = me.backend?.devices.find((x) => x.id === msg.id);
        if (!d) return;
        me.backend.choose(d.id);
        me.driver.rejoin();
        return broadcastSoon(room);
      }
      case 'add': {
        if (!session.allowAdd()) throw new Error('Doucement, réessaie dans quelques secondes.');
        // Titre de la bibliothèque Apple Music : il vient du navigateur, donc contrôlé.
        const own = me.service === 'apple' && me.appleSocket === ws && msg.song ? checked([msg.song])[0] : null;
        const source = own ?? room.trackCache.get(msg.key);
        if (!source) throw new Error('Recherche expirée, relance-la.');
        const { key, ...track } = source;
        await complete(room, track, session);
        if (room.members.get(me.id) !== me) return;
        const item = p.add(track, me.name);
        if (!item) throw new Error('La file est pleine.');
        added.set(item, { session, fails: 0 });
        const missing = [...servicesIn(room)].filter((x) => item.missing?.includes(x)).map((x) => (x === 'apple' ? 'Apple Music' : 'Spotify'));
        send(ws, { type: 'added', title: item.title, missing });
        changed = true;
        break;
      }
      // Une page de playlist (50 titres au plus) ; la page suivante part après notre réponse.
      case 'add-list': {
        if (!session.allowAdd()) throw new Error('Doucement, réessaie dans quelques secondes.');
        const own = me.service === 'apple' && me.appleSocket === ws && msg.songs ? checked(msg.songs, LIST_PAGE) : null;
        const keys = Array.isArray(msg.keys) ? msg.keys.slice(0, LIST_PAGE) : [];
        const tracks = (own ?? keys.map((k) => room.trackCache.get(k)).filter(Boolean)).map(({ key, ...t }) => t);
        // Rien ne joue : on prépare le premier titre pour que tout le monde parte ensemble.
        if (!p.current && tracks.length) await atMost(6000, complete(room, tracks[0], session));
        if (room.members.get(me.id) !== me) return;
        const items = p.addList(tracks, me.name);
        for (const t of items) added.set(t, { session, fails: 0 });
        send(ws, { type: 'added-list', added: items.length, full: p.queue.length >= MAX_LIST });
        changed = items.length > 0;
        break;
      }
      case 'clear': changed = p.clear(); break;
      case 'remove': changed = p.remove(msg.id); break;
      case 'move': changed = p.move(msg.id, msg.before ?? null); break;
      case 'play-now': {
        const t = p.queue.find((x) => x.id === msg.id);
        if (t) await atMost(4000, complete(room, t));
        if (room.members.get(me.id) !== me) return;
        changed = p.playNow(msg.id);
        break;
      }
      case 'skip': changed = p.skip(msg.id); break;
      case 'pause': changed = p.pause(); break;
      case 'resume': changed = p.resume(); break;
      case 'seek': changed = p.seek(msg.id, msg.ms); break;
      case 'leave':
        // Une session est un seul membre, même lorsque le jam est ouvert deux fois.
        for (const other of me.sockets) {
          if (other !== ws) send(other, { type: 'left' });
          other.close();
        }
        dropMember(room, me, true);
        return;
      // Le créateur sort quelqu'un du jam ; le lien change pour qu'il ne revienne pas.
      case 'kick': {
        const target = room.members.get(msg.id);
        if (me.id !== room.owner || !target || target === me) return;
        rooms.delete(room.code);
        room.oldCodes.add(room.code);
        room.code = newCode();
        rooms.set(room.code, room);
        for (const other of target.sockets) { send(other, { type: 'kicked' }); other.close(); }
        dropMember(room, target, true);
        return;
      }
    }
    if (changed) commit(room);
  }
}

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 25e3).unref();

server.listen(PORT, () => {
  console.log(`Jam prêt : ${FIXED_URL || `http://127.0.0.1:${PORT}`}`);
  console.log(`  Spotify     : ${spotifyClientId() ? 'configuré' : 'à configurer (SPOTIFY_CLIENT_ID)'}`);
  console.log(`  Apple Music : ${appleKeysReady() ? 'MusicKit (clé développeur)' : 'via l’extension Chrome'}`);
});
