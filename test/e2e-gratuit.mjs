// Jam entre une amie Spotify Premium (faux service) et un ami en Spotify gratuit, avec
// un faux lecteur officiel qui passe des pubs. Lancer : node test/e2e-gratuit.mjs
// VRAI=1 : avec le vrai lecteur de Spotify (extraits seulement, faute de compte).
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');

const { SHOTS, VRAI, JEU } = process.env;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`Délai dépassé : ${what}`); await wait(100); }
};
const SONGS = [['0DiWol3AO6WpXZgp0goxAV', 'One More Time'], ['2VEZx7NWsZ1D0eJ4uv5Fym', 'Digital Love']];
if (JEU) SONGS.push(['2Foc5Q5nqNiosCNqttzHof', 'Get Lucky', 'Random Access Memories'], ['0VjIjW4GlUZAMYd2vXMi3b', 'Blinding Lights', 'After Hours', 'The Weeknd']);
const ALBUM = 'a'.repeat(22);
// En mode jeu, le faux participant suit des titres à l'échelle des extraits.
const item = ([id, name, album = 'Discovery', artist = 'Daft Punk']) => ({ uri: `spotify:track:${id}`, name, artists: [{ name: artist }], album: { name: album, images: [] }, duration_ms: JEU ? 16000 : 300000, explicit: false, external_ids: { isrc: `X${id}` } });

// Lina a Premium ; le compte « Gratis » est refusé par Spotify quand on veut le piloter.
const lina = { playing: false, pos: 0, at: 0, uri: null };
const posOf = (u) => (u.playing ? u.pos + Date.now() - u.at : u.pos);
let next = 'Lina';
const spotify = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const url = new URL(req.url, 'http://x');
  const out = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(o ? JSON.stringify(o) : ''); };
  if (url.pathname === '/authorize') { res.writeHead(302, { location: `${url.searchParams.get('redirect_uri')}?code=${next}&state=${url.searchParams.get('state')}` }); return res.end(); }
  if (url.pathname === '/api/token') return out(200, { access_token: new URLSearchParams(body).get('code'), refresh_token: 'r', expires_in: 3600 });
  const who = (req.headers.authorization ?? '').replace('Bearer ', '');
  if (url.pathname === '/me') return out(200, { display_name: who });
  if (url.pathname === '/search' && url.searchParams.get('q') === 'Discovery') {
    return out(200, { albums: { items: [{ id: ALBUM, name: 'Discovery', total_tracks: 2 }] } });
  }
  if (url.pathname === '/albums/' + ALBUM) return out(200, { name: 'Discovery', tracks: { items: SONGS.map(item) } });
  if (url.pathname === '/search') { const q = url.searchParams.get('q').toLowerCase(); return out(200, { tracks: { items: SONGS.filter(([id, n]) => q.includes(id.toLowerCase()) || n.toLowerCase().includes(q)).map(item) } }); }
  if (url.pathname === '/me/player/devices') return out(200, { devices: [{ id: 'd', name: 'PC', type: 'Computer', is_active: true }] });
  if (who === 'Gratis' && req.method === 'PUT') return out(403, { error: { status: 403, message: 'Player command failed: Premium required', reason: 'PREMIUM_REQUIRED' } });
  if (url.pathname === '/me/player') return lina.uri ? out(200, { is_playing: lina.playing, progress_ms: Math.round(posOf(lina)), item: { ...item(SONGS[0]), uri: lina.uri } }) : out(204);
  if (url.pathname === '/me/player/play') { const b = JSON.parse(body); setTimeout(() => Object.assign(lina, { playing: true, pos: b.position_ms, at: Date.now(), uri: b.uris[0] }), 300); return out(204); }
  if (url.pathname === '/me/player/pause') { Object.assign(lina, { pos: posOf(lina), playing: false }); return out(204); }
  if (url.pathname === '/me/player/seek') { Object.assign(lina, { pos: Number(url.searchParams.get('position_ms')), at: Date.now() }); return out(204); }
  out(404, { error: { message: 'inconnu' } });
}).listen(4811, '127.0.0.1');

// Faux lecteur officiel : mêmes ordres et mêmes événements que le vrai.
const WIDGET = `(() => {
  const w = window.lecteur = window.parent.lecteur = { log: [], on: {}, uri: null, playing: false, pos: 0, at: 0, ad: null };
  const pos = () => w.playing && !w.ad ? w.pos + Date.now() - w.at : w.pos;
  const hold = () => { w.pos = pos(); w.at = Date.now(); };
  const say = () => w.on.playback_update?.({ data: w.ad ? { playingURI: 'spotify:ad:1', isPaused: false, isBuffering: false, duration: 20000, position: Date.now() - w.ad }
    : { playingURI: w.uri, isPaused: !w.playing, isBuffering: false, duration: 300000, position: pos() } });
  setInterval(() => (w.playing || w.ad) && say(), 1000);
  w.pub = (ms) => { hold(); w.ad = Date.now(); w.log.push('PUB'); say(); setTimeout(() => { w.ad = null; w.at = Date.now(); w.log.push('FIN'); say(); }, ms); };
  w.position = pos;
  w.suite = () => { w.uri = 'spotify:track:${SONGS[1][0]}'; w.pos = 0; w.at = Date.now(); w.log.push('suite'); say(); };
  const c = { addListener: (n, f) => { w.on[n] = f; }, destroy() { w.playing = false; w.log.push('destroy'); },
    loadUri(u) {
      const album = u === 'spotify:album:${ALBUM}';
      w.log.push(album ? 'album' : 'load'); w.uri = album ? 'spotify:track:${SONGS[0][0]}' : u;
      w.playing = false; w.pos = 0; setTimeout(() => w.on.ready(), 300);
    },
    play() { w.log.push('play'); setTimeout(() => { w.playing = true; w.at = Date.now(); say(); }, 500); }, resume() { this.play(); },
    pause() { w.log.push('pause'); hold(); w.playing = false; say(); }, seek(s) { w.log.push('seek'); setTimeout(() => { w.pos = s * 1000; w.at = Date.now(); say(); }, 400); } };
  window.onSpotifyIframeApiReady({ createController(el, o, cb) { w.uri = o.uri; el.textContent = 'lecteur'; cb(c); setTimeout(() => w.on.ready(), 300); } });
})()`;

const server = spawn(process.execPath, ['server.js'], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, PORT: '4810', BASE_URL: '', RENDER_EXTERNAL_URL: '', APPLE_TEAM_ID: '', SPOTIFY_CLIENT_ID: '0123456789abcdef0123456789abcdef', SPOTIFY_API_URL: 'http://127.0.0.1:4811', SPOTIFY_ACCOUNTS_URL: 'http://127.0.0.1:4811', ITUNES_URL: 'http://127.0.0.1:4811', NO_PROXY: '*' } });
let browser;
try {
  await until('serveur', () => fetch('http://127.0.0.1:4810/healthz').then((r) => r.ok, () => false));
  browser = await chromium.launch({ channel: 'chromium', ...(VRAI ? { proxy: { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1' } } : { args: ['--no-proxy-server'] }) });
  const errors = [];
  const open = async (path, options = {}) => {
    const p = await (await browser.newContext({ viewport: { width: 1100, height: 860 }, ...options })).newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('console', (m) => /Content Security Policy/.test(m.text()) && errors.push(m.text()));
    if (!VRAI) await p.route('https://open.spotify.com/embed/iframe-api/v1', (r) => r.fulfill({ contentType: 'text/javascript', body: WIDGET }));
    await p.goto(`http://127.0.0.1:4810${path}`);
    return p;
  };
  const a = await open('/');
  if (SHOTS) await a.screenshot({ path: `${SHOTS}/gratuit-accueil.png` });
  await a.fill('#name', 'Lina'); await a.click('#home-spotify');
  const code = (await until('code', () => a.textContent('#room-code'))).replace('-', '');
  const add = async (p, q) => { await p.fill('#q', q); await p.click('#results li button'); await until('ajout', async () => !(await p.$('#results li'))); };
  await add(a, 'One More'); await add(a, JEU ? 'Get Lucky' : 'Digital');

  // Max a un compte gratuit : aucune connexion demandée, le lecteur s'affiche dans la page.
  const b = await open(`/j/${code}`);
  await b.fill('#name', 'Max'); await b.click('#home-free');
  await b.waitForSelector('#free:not([hidden])');
  if (JEU) {
    const { gameTest } = await import('./jeu-spotify.mjs');
    await gameTest({ chromium, code, host: a, add, songs: SONGS, until });
    assert.deepEqual(errors, []);
  } else if (VRAI) {
    await b.waitForSelector('#alert-text:has-text("extrait")', { timeout: 25000 });
    console.log('Vrai lecteur :', await b.textContent('#people'));
    await a.click('#skip'); await wait(9000);
    console.log('Titre suivant :', await b.textContent('#people'), '| cadre :', await b.getAttribute('#free-box iframe', 'src'));
    if (SHOTS) await b.screenshot({ path: `${SHOTS}/gratuit-vrai.png` });
    assert.deepEqual(errors, []);
  } else {
    const gap = async () => Math.round(await b.evaluate(() => { const w = window.lecteur; return w.position() - Date.now(); }) - (posOf(lina) - Date.now()));
    const together = (what, ms) => until(what, async () => (await b.$('#people li.on:has-text("Max (toi)")')) && Math.abs(await gap()) < 700, ms);
    const log = () => b.evaluate(() => window.lecteur.log.splice(0).join());
    await together('Max en rythme'); console.log('Arrivé en cours de titre : écart', await gap(), 'ms');
    if (SHOTS) await b.screenshot({ path: `${SHOTS}/gratuit-jam.png`, fullPage: true });

    // Une pub : les autres continuent, on n'y touche pas, puis Max est remis avec eux.
    await log(); await b.evaluate(() => window.lecteur.pub(6000));
    await a.waitForSelector('#people li:has-text("en pub")'); assert.ok(lina.playing);
    if (SHOTS) await b.screenshot({ path: `${SHOTS}/gratuit-pub.png` });
    await until('fin de pub', () => b.evaluate(() => window.lecteur.log.includes('FIN')));
    assert.equal(await log(), 'PUB,FIN', 'aucun ordre pendant la pub');
    await together('recalé après la pub', 8000); console.log('Après la pub : écart', await gap(), 'ms');

    // La pub déborde sur le titre suivant : elle va au bout, puis le nouveau titre est rejoint.
    await log(); await b.evaluate(() => window.lecteur.pub(5000)); await wait(300); await a.click('#skip');
    await until('fin de pub', () => b.evaluate(() => window.lecteur.log.includes('FIN')));
    assert.match(await log(), /^PUB,FIN/);
    await together('nouveau titre rejoint'); console.log('Pub au changement de titre : écart', await gap(), 'ms');
    assert.equal(await b.evaluate(() => window.lecteur.uri), lina.uri);

    // Pause pour tous, reprise, puis saut dans le titre.
    await a.click('#toggle'); await until('pause', () => b.evaluate(() => !window.lecteur.playing));
    await b.click('#toggle'); await together('reprise');
    await a.fill('#seek', '500'); await until('saut', () => posOf(lina) > 140000); await together('saut'); console.log('Après pause et saut : écart', await gap(), 'ms');

    // Max met pause dans son lecteur, puis revient.
    await b.evaluate(() => { const w = window.lecteur; w.pos = w.position(); w.playing = false; w.on.playback_update({ data: { playingURI: w.uri, isPaused: true, isBuffering: false, duration: 300000, position: w.pos } }); });
    await b.click('#fix:has-text("Rejoindre le groupe")'); await together('Max revient'); assert.ok(lina.playing);

    // L'onglet demande à rester éveillé. S'il est endormi quand même, il se recale au réveil.
    assert.equal(await b.evaluate(async () => (await navigator.locks.query()).held.length), 1);
    const cdp = await b.context().newCDPSession(b);
    await b.evaluate(() => { const w = window.lecteur; w.log.length = 0; });
    await cdp.send('Debugger.enable'); await cdp.send('Debugger.pause'); await wait(9000); // plus rien ne tourne dans la page
    await cdp.send('Debugger.resume'); await cdp.detach();
    await b.evaluate(() => { const w = window.lecteur; w.pos = w.position() - 9000; w.playing = false; w.on.playback_update({ data: { playingURI: w.uri, isPaused: true, isBuffering: false, duration: 300000, position: w.pos } }); });
    await together('recalé au réveil', 10000); console.log('Après la mise en veille : écart', await gap(), 'ms');

    // Page rechargée : un clic suffit pour réécouter. Quitter arrête le lecteur.
    await b.reload(); await b.click('#fix:has-text("Écouter ici")'); await together('après rechargement');

    // Un album ajouté en entier. Spotify passe de lui-même au titre demandé par le groupe.
    await log();
    await a.fill('#q', 'Discovery');
    await a.getByRole('button', { name: 'Ajouter tout l’album Discovery' }).click();
    await a.waitForSelector('#queue li:has-text("One More Time")');
    await a.click('#skip');
    await until('album chargé', () => b.evaluate(() => window.lecteur.log.includes('album')));
    await together('début de l’album');
    await log(); await b.evaluate(() => window.lecteur.suite()); await a.click('#skip');
    await until('deuxième piste', () => lina.uri === 'spotify:track:' + SONGS[1][0]);
    await together('enchaînement dans l’album');
    assert.match(await log(), /^suite(,seek)*$/, 'aucun rechargement ni redémarrage du lecteur');
    console.log('Album en continu : écart', await gap(), 'ms');

    await b.click('#leave'); await b.waitForSelector('#home:not([hidden])');
    assert.equal(await b.isHidden('#free'), true); assert.equal((await log()).split(',').at(-1), 'destroy');

    // Compte gratuit connecté comme un Premium : le site propose de lui-même le bon lecteur.
    next = 'Gratis'; const c = await open(`/j/${code}`); await c.click('#home-spotify');
    await c.waitForSelector('#alert-text:has-text("Ton compte Spotify est gratuit")'); await c.click('#fix');
    await c.waitForSelector('#people li.on:has-text("Gratis (toi)")', { timeout: 15000 });

    // Sur téléphone : renvoi vers l'ordinateur.
    const d = await open(`/j/${code}`, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    if (SHOTS) await d.screenshot({ path: `${SHOTS}/gratuit-mobile.png` });
    await d.click('#home-free'); await d.waitForSelector('#setup-help:has-text("seulement sur ordinateur")');
    assert.equal(await d.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'pas de débordement');
    assert.deepEqual(errors, []);
    console.log('E2E Spotify gratuit : tout est bon.');
  }
} catch (e) { console.error(e); process.exitCode = 1; } finally {
  await browser?.close(); server.kill(); spotify.close();
  setTimeout(() => process.exit(), 300);
}
