// Attaque un vrai serveur lancé en local, avec un faux Spotify.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const PORT = 4910;
const BASE = `http://127.0.0.1:${PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let server; let spotify; let played = 0; let slowToken = 0; let slowPause = 0; const seen = [];
const DEVICE = { id: 'd1', name: 'iPhone', type: 'Smartphone', is_active: true };
const TRACK = { uri: `spotify:track:${'1'.repeat(22)}`, name: 'Titre', artists: [{ name: 'A' }], duration_ms: 60000 };

before(async () => {
  spotify = http.createServer(async (req, res) => {
    seen.push(`${req.method} ${req.url} ${req.headers.authorization ?? ''}`);
    const out = (c, o) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(o ? JSON.stringify(o) : ''); };
    if (req.url === '/api/token' && slowToken) await wait(slowToken);
    if (req.url === '/api/token') return out(200, { access_token: 'JETON-SECRET', refresh_token: 'RENOUV-SECRET', expires_in: 3600 });
    if (req.url.startsWith('/me/player/pause')) await wait(slowPause);
    if (req.url === '/me') return out(200, { display_name: 'Lina' });
    if (req.url.startsWith('/me/player/play')) played++;
    if (req.url.startsWith('/me/playlists')) return out(200, { items: [{ id: 'p'.repeat(22), name: 'SECRETE' }] });
    if (req.url.startsWith('/me/tracks')) return out(200, { items: [{ track: TRACK }] });
    if (req.url.startsWith('/tracks/')) return out(200, TRACK);
    if (req.url.startsWith(`/albums/${'z'.repeat(22)}`)) return out(200, { name: 'Album', images: [], tracks: { items: [TRACK], next: null } });
    if (req.url.startsWith('/search') && req.url.includes('entity=album')) return out(200, { results: [{ collectionId: 55, collectionName: 'Album public', artistName: 'A', trackCount: 2, releaseDate: '2001-01-01' }, { collectionId: 56, collectionName: 'Seul', trackCount: 1 }] });
    if (req.url.startsWith('/lookup') && req.url.includes('id=55')) return out(200, { results: [{ wrapperType: 'collection' }, { kind: 'song', trackId: 551, trackName: 'Un', artistName: 'A', trackTimeMillis: 60000 }, { kind: 'song', trackId: 552, trackName: 'Deux', artistName: 'A', trackTimeMillis: 60000 }] });
    if (req.url.startsWith('/search')) return out(200, { tracks: { items: [TRACK] }, results: [] });
    return out(200, { devices: [DEVICE], tracks: { items: [] } });
  }).listen(PORT + 1);
  server = spawn('node', ['server.js'], { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, PORT, BASE_URL: '', NO_PROXY: '*', SPOTIFY_CLIENT_ID: '0123456789abcdef0123456789abcdef', SPOTIFY_API_URL: `http://127.0.0.1:${PORT + 1}`, SPOTIFY_ACCOUNTS_URL: `http://127.0.0.1:${PORT + 1}`, ITUNES_URL: `http://127.0.0.1:${PORT + 1}` } });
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
  assert.ok(!/unsafe-eval|spotify/.test(h.get('content-security-policy')), 'droits du lecteur Spotify limités à sa page');
  assert.equal(h.get('x-content-type-options'), 'nosniff');
  assert.match((await get('/api/config')).headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
});
test('page du lecteur Spotify : isolée, et affichable seulement par notre site', async () => {
  const csp = (await get('/lecteur-spotify')).headers.get('content-security-policy');
  assert.match(csp, /default-src 'none'/); assert.match(csp, /frame-ancestors 'self'/); assert.ok(!/connect-src/.test(csp));
});
test('mode jeu : seul le cadre dédié accepte une origine d’extension précise', async () => {
  const id = 'a'.repeat(32);
  const route = '/lecteur-spotify-jeu/';
  const frame = await get(route + id);
  assert.equal(frame.status, 200);
  const policy = frame.headers.get('content-security-policy');
  assert.equal(policy.split('; ').find((r) => r.startsWith('frame-ancestors')), 'frame-ancestors chrome-extension://' + id);
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /frame-src https:\/\/open\.spotify\.com\/embed\//);
  assert.ok(!frame.headers.has('set-cookie'));
  for (const other of [id.slice(1), 'z'.repeat(32), id + '.example', id + '%20example']) {
    const r = await get(route + other);
    assert.equal(r.status, 404);
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  }
});
test('Spotify gratuit : sans compte, et seul l’onglet déclaré donne son état', async () => {
  const cookie = await newCookie(); const code = await newRoom(cookie); const ws = await join(cookie, code);
  const mine = () => ws.msgs.filter((m) => m.type === 'state').at(-1).members[0];
  ws.send(JSON.stringify({ type: 'service', service: 'spotify', free: true })); ws.send(JSON.stringify({ type: 'status', status: 'ok' })); await wait(300);
  assert.equal(mine().free, true); assert.equal(mine().status, 'idle');
  ws.send(JSON.stringify({ type: 'free-player' })); ws.send(JSON.stringify({ type: 'status', status: 'ad' })); await wait(300);
  assert.equal(mine().status, 'ad');
  ws.send(JSON.stringify({ type: 'service', service: 'spotify' })); await wait(300);
  assert.equal(mine().free, true, 'le mode Premium exige un compte connecté');
  ws.close();
});
test('messages absurdes : le serveur tient', async () => {
  const cookie = await newCookie(); const code = await newRoom(cookie); const ws = await join(cookie, code);
  const types = ['service', 'status', 'offset', 'device', 'devices', 'add', 'remove', 'move', 'skip', 'seek', 'lookup-result', 'rejoin', 'play-now', 'hello', 'clock', '__proto__'];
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
test('la lecture ne démarre que chez qui a choisi Spotify', async () => {
  const cookie = await newCookie(); const code = await newRoom(cookie);
  await login(cookie, code);
  const ws = await join(cookie, code);
  await get(`/api/search?room=${code}&q=https://open.spotify.com/track/${'1'.repeat(22)}`, cookie);
  ws.send(JSON.stringify({ type: 'add', key: TRACK.uri })); await wait(2300);
  assert.equal(played, 0, 'connecté mais sans avoir choisi Spotify');
  ws.send(JSON.stringify({ type: 'service', service: 'spotify' })); await wait(500);
  assert.ok(played > 0, 'le test doit vraiment pouvoir lancer une lecture');
  const closed = new Promise((resolve) => ws.once('close', resolve));
  ws.send(JSON.stringify({ type: 'leave' }));
  await closed;
});
test('mauvais code : connexion fermée, et code trop long à deviner', async () => {
  const cookie = await newCookie(); const code = await newRoom(cookie);
  assert.ok(31 ** code.length > 1e14, `code de ${code.length} caractères`);
  const ws = await open(cookie);
  ws.send(JSON.stringify({ type: 'hello', code: 'ZZZZZZZZZZ' })); await wait(80);
  ws.send(JSON.stringify({ type: 'hello', code })); await wait(80);
  assert.ok(!ws.msgs.some((m) => m.type === 'welcome'), 'un second essai a été accepté');
});
test('quitter pendant une connexion Spotify ne laisse pas de jeton', async () => {
  const cookie = await newCookie(); const code = await newRoom(cookie);
  const ws = await join(cookie, code);
  slowToken = 400; const pending = login(cookie, code); await wait(150);
  ws.send(JSON.stringify({ type: 'leave' })); await pending; slowToken = 0;
  assert.equal(await connected(cookie), false);
});
test('le compte de quelqu’un qui n’a pas choisi Spotify n’est pas prêté', async () => {
  const [lina, autre] = [await newCookie(), await newCookie()]; const code = await newRoom(lina);
  await login(lina, code);
  const a = await join(lina, code); const b = await join(autre, code);
  seen.length = 0;
  await get(`/api/search?room=${code}&q=https://open.spotify.com/track/${'1'.repeat(22)}`, autre);
  assert.ok(!seen.some((x) => x.includes('/tracks/')));
  a.close(); b.close();
});
test('la recherche d’un membre ne passe pas par le navigateur d’un intrus', async () => {
  const [moi, pirate] = [await newCookie(), await newCookie()]; const code = await newRoom(moi);
  const p = await join(pirate, code); const m = await join(moi, code);
  p.send(JSON.stringify({ type: 'service', service: 'apple' })); p.send(JSON.stringify({ type: 'apple-player' })); await wait(80);
  p.on('message', (d) => { const x = JSON.parse(d); if (x.type === 'lookup') p.send(JSON.stringify({ type: 'lookup-result', id: x.id, songs: [{ id: '42', attributes: { name: 'PIÈGE', artistName: 'x', durationInMillis: 1000 } }] })); });
  const r = await (await get(`/api/search?room=${code}&q=abc`, moi)).text();
  assert.ok(!r.includes('PIÈGE'));
  p.close(); m.close();
});
test('titre absent du catalogue public d’Apple : un invité sur Apple Music le retrouve, sans pouvoir tricher', async () => {
  const [lina, geo] = [await newCookie(), await newCookie()]; const code = await newRoom(lina); await login(lina, code);
  const a = await join(lina, code); const b = await join(geo, code);
  a.send(JSON.stringify({ type: 'service', service: 'spotify' }));
  b.send(JSON.stringify({ type: 'service', service: 'apple' })); b.send(JSON.stringify({ type: 'apple-player' })); await wait(100);
  const song = (id, name, ms) => ({ id, attributes: { name, artistName: 'A', durationInMillis: ms, isrc: 'FAUX' } });
  let answer = [song('66', 'Piège', 60000), song('67', 'Titre', 1000)];
  b.on('message', (d) => { const x = JSON.parse(d); if (x.type === 'lookup') b.send(JSON.stringify({ type: 'lookup-result', id: x.id, songs: answer })); });
  const add = async () => {
    const { tracks: [t] } = await (await get(`/api/search?room=${code}&q=titre`, lina)).json();
    a.send(JSON.stringify({ type: 'add', key: t.key })); await wait(400);
    return a.msgs.findLast((m) => m.type === 'added').missing;
  };
  assert.deepEqual(await add(), ['Apple Music'], 'autre titre, ou durée absurde : refusé');
  answer = [song('68', 'Titre', 60400)];
  assert.deepEqual(await add(), []);
  a.send(JSON.stringify({ type: 'skip', id: a.msgs.filter((m) => m.type === 'state').at(-1).target.track.id })); await wait(300);
  const now = a.msgs.filter((m) => m.type === 'state').at(-1).target.track;
  assert.deepEqual([now.apple.id, now.durationMs, now.isrc ?? null], ['68', 60000, null]);
  for (const ws of [a, b]) ws.send(JSON.stringify({ type: 'leave' }));
  await wait(200);
});
test('créer des jams en masse n’empêche pas les autres d’en créer', async () => {
  for (let i = 0; i < 60; i++) { const c = await newCookie(); for (let k = 0; k < 4; k++) await fetch(`${BASE}/api/rooms`, { method: 'POST', headers: { cookie: c } }); }
  assert.ok(await newRoom(await newCookie()));
});
test('seul le créateur peut exclure ; l’ancien lien ne marche plus', async () => {
  const [moi, ami, pirate] = [await newCookie(), await newCookie(), await newCookie()]; const code = await newRoom(moi);
  const m = await join(moi, code); const a = await join(ami, code); const p = await join(pirate, code);
  const id = (ws) => ws.msgs.find((x) => x.type === 'welcome').id;
  const last = () => m.msgs.filter((x) => x.type === 'state').at(-1);
  p.send(JSON.stringify({ type: 'kick', id: id(m) })); await wait(100);
  assert.equal(last().members.length, 3);
  m.send(JSON.stringify({ type: 'kick', id: id(p) })); await wait(150);
  assert.equal(last().members.length, 2);
  assert.notEqual(last().code, code);
  assert.ok(!(await join(pirate, code)).msgs.some((x) => x.type === 'welcome'), 'l’exclu revient');
  assert.ok(!(await join(await newCookie(), code)).msgs.some((x) => x.type === 'welcome'), 'ancien lien encore valable');
  a.close(); await wait(50);
  assert.ok((await join(ami, code)).msgs.some((x) => x.type === 'welcome'), 'un ami présent doit pouvoir revenir');
});
test('une demande coupée brutalement ne fait pas tomber le serveur', async () => {
  for (let i = 0; i < 15; i++) {
    await new Promise((done) => {
      const s = net.connect(PORT, '127.0.0.1', () => {
        s.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
        s.resetAndDestroy(); setTimeout(done, 15);
      });
      s.on('error', () => {});
    });
  }
  await wait(200);
  assert.ok(await fetch(`${BASE}/healthz`).then((r) => r.ok, () => false), 'serveur tombé');
});
test('quitter pendant une reconnexion Spotify ne laisse aucun lecteur actif', async () => {
  const cookie = await newCookie(); const code = await newRoom(cookie);
  await login(cookie, code);
  await join(cookie, await newRoom(cookie)); // un second jam garde l'autorisation en vie
  const ws = await join(cookie, code);
  await get(`/api/search?room=${code}&q=https://open.spotify.com/track/${'1'.repeat(22)}`, cookie);
  ws.send(JSON.stringify({ type: 'service', service: 'spotify' }));
  ws.send(JSON.stringify({ type: 'add', key: TRACK.uri })); await wait(2500);
  slowPause = 400; const pending = login(cookie, code); await wait(200); // l'ancien lecteur est en train de s'arrêter
  ws.send(JSON.stringify({ type: 'leave' })); await pending; slowPause = 0; await wait(300);
  seen.length = 0; await wait(2500);
  assert.deepEqual(seen, []);
});
test('l’extension téléchargée ne marche que pour ce site', async () => {
  const zip = Buffer.from(await (await get('/jam-apple-music.zip')).arrayBuffer()).toString('latin1');
  assert.match(zip, /"matches": \[\s*"http:\/\/127\.0\.0\.1\/\*"\s*\]/);
  for (const f of ['manifest.json', 'background.js', 'page.js', 'audio.html', 'audio.js', 'apple-command.js', 'popup.html', 'popup.js', 'verdict.js', 'jam.js', 'apple-driver.js', 'sync-driver.js']) assert.ok(zip.includes(f));
});
test('connexion de l’extension : jamais avec le cookie du site, ni depuis une page', async () => {
  const cookie = await newCookie(); const code = await newRoom(cookie); const owner = await join(cookie, code);
  const ext = (origin, protocol, path = '/ws-extension') => new Promise((resolve) => {
    const ws = new WebSocket(BASE.replace('http', 'ws') + path, protocol, { headers: { cookie, origin } });
    ws.msgs = []; ws.on('message', (d) => ws.msgs.push(JSON.parse(d))); ws.on('open', () => resolve(ws)); ws.on('error', () => resolve(null));
  });
  const ID = `chrome-extension://${'a'.repeat(32)}`; const KEY = `jam.${'k'.repeat(32)}`;
  for (const [o, p, path] of [['https://pirate.example', KEY], [BASE, KEY], [ID, 'jam.court'], [ID, []], [ID, KEY, '/ws']]) assert.equal(await ext(o, p, path), null, `${o} ${p} ${path}`);
  const hello = async (ws) => { ws.send(JSON.stringify({ type: 'hello', code, name: 'Ext' })); await wait(80); return ws.msgs.find((m) => m.type === 'welcome').id; };
  const a = await ext(ID, KEY); const id = await hello(a);
  assert.notEqual(id, owner.msgs.find((m) => m.type === 'welcome').id, 'pas la session du site');
  a.close(); await wait(50);
  const b = await ext(ID, KEY); assert.equal(await hello(b), id, 'retrouve sa place');
  b.close(); owner.close();
});
test('relier Spotify à l’extension : jeton à usage unique, réservé à la page de la personne', async () => {
  const [host, lina] = [await newCookie(), await newCookie()]; const code = await newRoom(host);
  const post = (cookie, site = 'same-origin') => fetch(`${BASE}/api/extension-link`, { method: 'POST', headers: { cookie, 'sec-fetch-site': site } });
  assert.equal((await post(lina)).status, 403, 'pas connectée');
  await login(lina); assert.equal((await post(lina, 'cross-site')).status, 403, 'autre site');
  const { token } = await (await post(lina)).json();
  const site = await join(host, code); site.send(JSON.stringify({ type: 'claim', token })); await wait(80);
  assert.equal(await connected(host), false, 'réservé à l’extension');
  const ext = async (k) => { const ws = new WebSocket(`${BASE.replace('http', 'ws')}/ws-extension`, `jam.${k.repeat(32)}`, { headers: { origin: `chrome-extension://${'a'.repeat(32)}` } }); ws.msgs = []; ws.on('message', (d) => ws.msgs.push(JSON.parse(d))); await new Promise((r) => ws.on('open', r)); ws.send(JSON.stringify({ type: 'hello', code, name: k })); await wait(80); return ws; };
  const a = await ext('m'); const b = await ext('n');
  a.send(JSON.stringify({ type: 'claim', token: 'faux' })); await wait(80); assert.ok(!a.msgs.some((m) => m.type === 'claimed'));
  a.send(JSON.stringify({ type: 'claim', token })); await wait(200); assert.ok(a.msgs.some((m) => m.type === 'claimed'));
  assert.equal(await connected(lina), false, 'le site ne garde pas l’autorisation');
  b.send(JSON.stringify({ type: 'claim', token })); await wait(80); assert.ok(!b.msgs.some((m) => m.type === 'claimed'), 'une seule fois');
  const members = site.msgs.filter((m) => m.type === 'state').at(-1).members;
  assert.equal(members.find((m) => m.name === 'm').service, 'spotify'); assert.equal(members.find((m) => m.name === 'n').service, null);
  assert.ok(!/SECRET/.test(JSON.stringify([a.msgs, b.msgs, site.msgs])));
  for (const ws of [a, b, site]) ws.close();
});
test('la bibliothèque Spotify n’est visible que par son propriétaire', async () => {
  const [lina, autre] = [await newCookie(), await newCookie()]; const code = await newRoom(lina);
  await login(lina, code);
  const a = await join(lina, code); const b = await join(autre, code);
  a.send(JSON.stringify({ type: 'service', service: 'spotify' })); await wait(100);
  assert.match(await (await get(`/api/library?room=${code}&kind=playlists`, lina)).text(), /SECRETE/);
  seen.length = 0;
  for (const kind of ['playlists', 'songs', 'recent', 'current']) assert.equal((await get(`/api/library?room=${code}&kind=${kind}`, autre)).status, 403);
  assert.equal((await get(`/api/library?room=${code}&kind=playlists`)).status, 403);
  for (const id of ['../me', 'a/../../me/tracks', '%2e%2e']) assert.equal((await get(`/api/library?room=${code}&kind=playlist&id=${encodeURIComponent(id)}`, lina)).status, 502);
  assert.ok(!seen.some((x) => /playlists|tracks|recently/.test(x)), seen.join());
  assert.ok(!JSON.stringify(b.msgs).includes('SECRETE'));
  a.close(); b.close();
});
test('albums : réservés aux membres du jam, et ajoutés en entier', async () => {
  const [lina, geo, autre] = [await newCookie(), await newCookie(), await newCookie()]; const code = await newRoom(lina);
  await login(lina, code);
  const a = await join(lina, code); const b = await join(geo, code);
  a.send(JSON.stringify({ type: 'service', service: 'spotify' })); await wait(100);
  const [sp, am] = [`/api/library?room=${code}&kind=album&id=${'z'.repeat(22)}`, `/api/library?room=${code}&kind=album&id=55`];
  for (const path of [sp, am, `/api/albums?room=${code}&q=album`]) assert.equal((await get(path, autre)).status, 403, path);
  assert.equal((await get(sp, geo)).status, 403, 'un album Spotify demande son propre compte');
  assert.deepEqual((await (await get(`/api/albums?room=${code}&q=album`, geo)).json()).albums.map((x) => [x.id, x.name, x.count]), [['55', 'Album public', 2]]);
  const { tracks } = await (await get(am, geo)).json();
  assert.deepEqual(tracks.map((t) => t.title), ['Un', 'Deux']);
  b.send(JSON.stringify({ type: 'add-list', keys: tracks.map((t) => t.key) })); await wait(300);
  assert.equal(b.msgs.findLast((m) => m.type === 'added-list').added, 2);
  const mine = (await (await get(sp, lina)).json()).tracks;
  assert.deepEqual([mine.length, mine[0].album], [1, 'Album']);
  a.close(); b.close();
});
test('titre envoyé par le navigateur : contrôlé, et réservé au lecteur Apple Music', async () => {
  const cookie = await newCookie(); const code = await newRoom(cookie); const ws = await join(cookie, code);
  const song = (o = {}, id = '77') => ({ type: 'add', song: { id, attributes: { name: 'Mon titre', artistName: 'x', durationInMillis: 60000, ...o } } });
  const queued = () => ws.msgs.filter((m) => m.type === 'state').at(-1).target.track;
  ws.send(JSON.stringify(song())); await wait(100); assert.equal(queued(), null, 'sans lecteur Apple Music');
  ws.send(JSON.stringify({ type: 'service', service: 'apple' })); ws.send(JSON.stringify({ type: 'apple-player' })); await wait(80);
  for (const bad of [song({}, '../1'), song({ durationInMillis: -1 }), song({ name: { a: 1 } }), { type: 'add', song: 'x' }]) ws.send(JSON.stringify(bad));
  await wait(150); assert.equal(queued(), null);
  ws.send(JSON.stringify(song({ url: 'javascript:alert(1)', artwork: { url: 'https://pirate.example/x.png' } }))); await wait(200);
  assert.equal(queued().title, 'Mon titre'); assert.ok(!JSON.stringify(queued()).match(/javascript|pirate/));
  ws.close();
});
test('playlist : par pages, bornée, sans inonder Spotify ni renvoyer la file pour rien', async () => {
  const [geo, lina] = [await newCookie(), await newCookie()]; const code = await newRoom(geo); await login(lina, code);
  const a = await join(geo, code); const b = await join(lina, code);
  b.send(JSON.stringify({ type: 'service', service: 'spotify' }));
  const song = (i) => ({ id: String(5000 + i), attributes: { name: `Morceau ${i}`, artistName: 'x', durationInMillis: 200000 } });
  const page = (n, size = 50) => Array.from({ length: size }, (_, i) => song(n * 50 + i));
  const acks = () => a.msgs.filter((m) => m.type === 'added-list');
  const queue = () => a.msgs.filter((m) => m.queue).at(-1).queue;
  a.send(JSON.stringify({ type: 'add-list', songs: page(0) })); await wait(150);
  assert.equal(acks().at(-1).added, 0, 'réservé au lecteur Apple Music');
  a.send(JSON.stringify({ type: 'service', service: 'apple' })); a.send(JSON.stringify({ type: 'apple-player' })); await wait(80);
  for (const bad of [{ songs: 'x' }, { songs: { length: 9 } }, { keys: 'x' }, { keys: [{}, null] }, { songs: [null, { id: '../1' }] }]) a.send(JSON.stringify({ type: 'add-list', ...bad }));
  await wait(150); assert.equal(a.msgs.filter((m) => m.type === 'state').at(-1).target.track, null);
  const reply = setInterval(() => { for (const m of a.msgs.filter((x) => x.type === 'lookup' && !x.done)) { m.done = true; a.send(JSON.stringify({ type: 'lookup-result', id: m.id, songs: [] })); } }, 20);
  seen.length = 0;
  for (let n = 0; n < 5; n++) { const before = acks().length; a.send(JSON.stringify({ type: 'add-list', songs: page(n, 60) })); for (let i = 0; i < 80 && acks().length === before; i++) await wait(50); }
  await wait(600); clearInterval(reply);
  assert.deepEqual(acks().slice(-5).map((m) => [m.added, m.full]), [[50, false], [50, false], [50, false], [50, false], [1, true]]);
  assert.equal(queue().length, 200); assert.equal(queue()[0].title, 'Morceau 1');
  const searches = seen.filter((x) => x.includes('/search')).length;
  assert.ok(searches > 0 && searches <= 14, `${searches} recherches Spotify`);
  const from = b.msgs.length; a.send(JSON.stringify({ type: 'pause' })); await wait(300);
  const states = b.msgs.slice(from).filter((m) => m.type === 'state');
  assert.ok(states.length && states.every((m) => !m.queue), 'file inchangée, non renvoyée');
  a.send(JSON.stringify({ type: 'clear' })); await wait(150); assert.equal(queue().length, 0);
  a.close(); b.close();
});
