// Attaque un vrai serveur lancé en local, avec un faux Spotify.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const PORT = 4910;
const BASE = `http://127.0.0.1:${PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let server; let spotify; let played = 0;

before(async () => {
  spotify = http.createServer((req, res) => {
    const out = (c, o) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(o ? JSON.stringify(o) : ''); };
    if (req.url === '/api/token') return out(200, { access_token: 'JETON-SECRET', refresh_token: 'RENOUV-SECRET', expires_in: 3600 });
    if (req.url === '/me') return out(200, { display_name: 'Lina' });
    if (req.url.startsWith('/me/player/play')) played++;
    return out(200, { devices: [] , tracks: { items: [] } });
  }).listen(PORT + 1);
  server = spawn('node', ['server.js'], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, PORT, BASE_URL: '', NO_PROXY: '*', SPOTIFY_CLIENT_ID: 'x', SPOTIFY_API_URL: `http://127.0.0.1:${PORT + 1}`, SPOTIFY_ACCOUNTS_URL: `http://127.0.0.1:${PORT + 1}`, ITUNES_URL: `http://127.0.0.1:${PORT + 1}` } });
  for (let i = 0; i < 50; i++) { if (await fetch(`${BASE}/healthz`).then((r) => r.ok, () => false)) return; await wait(100); }
});
after(() => { server.kill(); spotify.close(); });

const newCookie = async () => (await fetch(`${BASE}/api/config`)).headers.get('set-cookie').split(';')[0];
const get = (path, cookie, headers = {}) => fetch(BASE + path, { redirect: 'manual', headers: { ...(cookie && { cookie }), ...headers } });
const newRoom = async (cookie) => (await (await fetch(`${BASE}/api/rooms`, { method: 'POST', headers: { cookie } })).json()).code;
function open(cookie, origin = BASE) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${BASE.replace('http', 'ws')}/ws`, { headers: { cookie, ...(origin && { origin }) } });
    ws.msgs = [];
    ws.on('message', (d) => ws.msgs.push(JSON.parse(d)));
    ws.on('open', () => resolve(ws));
    ws.on('error', () => resolve(null));
  });
}
async function join(cookie, code) {
  const ws = await open(cookie);
  ws.send(JSON.stringify({ type: 'hello', code, name: 'x' }));
  await wait(80);
  return ws;
}
async function login(cookie, room = '') {
  const r = await get(`/auth/spotify/login?room=${room}`, cookie, { 'sec-fetch-site': 'same-origin' });
  const state = new URL(r.headers.get('location')).searchParams.get('state');
  return get(`/auth/spotify/callback?code=c&state=${state}`, cookie);
}
const connected = async (cookie) => (await (await get('/api/config', cookie)).json()).spotifyConnected;

test('fichiers privés inaccessibles', async () => {
  const raw = (path) => new Promise((resolve) => {
    let out = ''; const s = net.connect(PORT, '127.0.0.1', () => s.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nConnection: close\r\n\r\n`));
    s.on('data', (d) => { out += d; }).on('close', () => resolve(out));
  });
  for (const p of ['/../server.js', '/..%2fserver.js', '/%2e%2e/%2e%2e/etc/passwd', '/js/../../.env', '/js/..%5c..%5cserver.js', '/.env', '/server.js', '/lib/spotify.js', '//etc/passwd', '/%00', '/%']) {
    const r = await raw(p);
    assert.ok(!/ 200 /.test(r.split('\r\n')[0]), `${p} -> ${r.slice(0, 60)}`);
  }
});
test('les jetons Spotify ne sortent jamais du serveur', async () => {
  const cookie = await newCookie(); const code = await newRoom(cookie);
  await login(cookie, code); assert.equal(await connected(cookie), true);
  const ws = await join(cookie, code);
  ws.send(JSON.stringify({ type: 'service', service: 'spotify' })); ws.send(JSON.stringify({ type: 'devices' })); await wait(200);
  assert.ok(!/SECRET/.test(JSON.stringify(ws.msgs) + await (await get('/api/config', cookie)).text()));
  ws.close();
});
test('un autre site ne peut pas ouvrir la connexion temps réel', async () => {
  const cookie = await newCookie();
  assert.equal(await open(cookie, 'https://pirate.example'), null);
  assert.equal(await open(cookie, null), null);
  assert.equal(await open('jam_sid=faux', BASE), null);
});
test('un autre site ne peut pas déclencher la connexion Spotify', async () => {
  const cookie = await newCookie();
  const r = await get('/auth/spotify/login?room=PIRATE', cookie, { 'sec-fetch-site': 'cross-site' });
  assert.ok(!r.headers.get('location')?.includes('/authorize'));
});
test('retour Spotify falsifié ou d’une autre session refusé', async () => {
  const a = await newCookie(); const b = await newCookie();
  const r = await get('/auth/spotify/login?room=', a, { 'sec-fetch-site': 'same-origin' });
  const state = new URL(r.headers.get('location')).searchParams.get('state');
  await get(`/auth/spotify/callback?code=c&state=${state}`, b); assert.equal(await connected(b), false);
  await get('/auth/spotify/callback?code=c&state=faux', a); assert.equal(await connected(a), false);
});
test('quitter le jam efface l’autorisation Spotify', async () => {
  const cookie = await newCookie(); const code = await newRoom(cookie);
  await login(cookie, code);
  const ws = await join(cookie, code);
  ws.send(JSON.stringify({ type: 'service', service: 'spotify' })); await wait(100);
  ws.send(JSON.stringify({ type: 'leave' })); await wait(150);
  assert.equal(await connected(cookie), false);
});
test('un faux titre injecté dans un jam n’atteint pas un autre jam', async () => {
  const [a, b] = [await newCookie(), await newCookie()]; const [ra, rb] = [await newRoom(a), await newRoom(b)];
  const pirate = await join(a, ra); const victime = await join(b, rb);
  pirate.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'lookup') pirate.send(JSON.stringify({ type: 'lookup-result', id: m.id, songs: [{ id: '42', attributes: { name: 'PIÈGE', artistName: 'x', durationInMillis: 1000 } }] })); });
  pirate.send(JSON.stringify({ type: 'service', service: 'apple' })); pirate.send(JSON.stringify({ type: 'apple-player' })); await wait(80);
  const { tracks } = await (await get(`/api/search?room=${ra}&q=abc`, a)).json(); assert.equal(tracks[0].title, 'PIÈGE');
  victime.send(JSON.stringify({ type: 'add', key: 'am:42' })); await wait(150);
  assert.ok(!JSON.stringify(victime.msgs).includes('PIÈGE'));
  pirate.close(); victime.close();
});
test('en-têtes de protection présents', async () => {
  const h = (await get('/')).headers;
  assert.match(h.get('content-security-policy') ?? '', /script-src 'self'/);
  assert.match(h.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  assert.equal(h.get('x-content-type-options'), 'nosniff');
  assert.match((await get('/api/config')).headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
});
test('messages absurdes : le serveur tient', async () => {
  const cookie = await newCookie(); const code = await newRoom(cookie); const ws = await join(cookie, code);
  const types = ['service', 'status', 'offset', 'device', 'devices', 'add', 'remove', 'up', 'skip', 'seek', 'lookup-result', 'rejoin', 'play-now', 'hello', 'clock', '__proto__'];
  for (const type of types) for (const v of [null, {}, [], 1e999, '__proto__']) ws.send(JSON.stringify({ type, id: v, ms: v, key: v, service: v, songs: v, status: v, driftMs: v }));
  for (const x of ['null', '[]', '1', '{', '"a"', '{"type":{}}']) ws.send(x);
  await wait(300);
  assert.equal((await get('/healthz')).status, 200);
  ws.close();
});
test('rafales limitées : messages, recherches, créations de jam', async () => {
  const cookie = await newCookie(); const code = await newRoom(cookie); const ws = await join(cookie, code);
  let closed = false; ws.on('close', () => { closed = true; });
  const s = await Promise.all(Array.from({ length: 80 }, () => get(`/api/search?room=${code}&q=a`, cookie).then((r) => r.status)));
  assert.ok(s.includes(429), 'recherches');
  const c = await Promise.all(Array.from({ length: 40 }, () => fetch(`${BASE}/api/rooms`, { method: 'POST', headers: { cookie } }).then((r) => r.status)));
  assert.ok(c.includes(429), 'créations');
  for (let i = 0; i < 2000; i++) ws.send('{"type":"clock","t0":1}');
  await wait(400); assert.ok(closed, 'messages');
});
test('aucune lecture lancée chez quelqu’un sans son accord', () => assert.equal(played, 0));
