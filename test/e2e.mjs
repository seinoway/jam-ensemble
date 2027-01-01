// Jam complet avec de faux services : 2 amis Spotify + 1 personne Apple Music
// (vraie extension, faux site music.apple.com). Lancer : node test/e2e.mjs
import http from 'node:http';
import https from 'node:https';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'jam-'));
const SHOTS = process.env.SHOTS;
const until = async (what, fn, ms = 20000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`Délai dépassé : ${what}`); await wait(150); }
};

const SONGS = [
  ['Papaoutai', 'Stromae', 232000, 'BEUM71300912'], ['Alors on danse', 'Stromae', 206000, 'FRUM70901385'],
  ['One More Time', 'Daft Punk', 320000, 'GBDUW0000053'], ['Inconnu au bataillon', 'Rare', 200000, 'XX0000000001'],
  ['Bande organisée', 'Jul', 356000, 'FRX762000001'],
];
const uri = (i) => `spotify:track:${String(i).padStart(22, '0')}`;
const spTrack = (i) => ({ uri: uri(i), name: SONGS[i][0], artists: [{ name: SONGS[i][1] }], album: { name: 'Album', images: [] }, duration_ms: SONGS[i][2], explicit: false, external_ids: { isrc: SONGS[i][3] } });

// --- faux Spotify ---
const users = {}; let logins = 0;
for (const [name, latency] of [['Lina', 350], ['Sam', 900]]) users[name] = { name, latency, open: true, s: { playing: false, pos: 0, at: 0, uri: null } };
const posOf = (u) => (u.s.playing ? u.s.pos + Date.now() - u.s.at : u.s.pos);
const spotify = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const url = new URL(req.url, 'http://x');
  const out = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(o ? JSON.stringify(o) : ''); };
  if (url.pathname === '/authorize') {
    const name = Object.keys(users)[logins++];
    res.writeHead(302, { location: `${url.searchParams.get('redirect_uri')}?code=${name}&state=${url.searchParams.get('state')}` }); return res.end();
  }
  if (url.pathname === '/api/token') { const p = new URLSearchParams(body); assert.ok(p.get('code_verifier')); return out(200, { access_token: p.get('code'), refresh_token: 'r', expires_in: 3600 }); }
  const u = users[(req.headers.authorization ?? '').replace('Bearer ', '')];
  if (!u) return out(401, { error: { message: 'bad token' } });
  await wait(60);
  if (url.pathname === '/me') return out(200, { display_name: u.name });
  if (url.pathname === '/me/player/devices') return out(200, { devices: u.open ? [{ id: `d-${u.name}`, name: `iPhone de ${u.name}`, type: 'Smartphone', is_active: true }] : [] });
  if (url.pathname === '/me/player') return u.s.uri ? out(200, { is_playing: u.s.playing, progress_ms: Math.round(posOf(u)), item: spTrack(Number(u.s.uri.slice(-3))) }) : out(204);
  if (url.pathname === '/me/player/play') { const b = JSON.parse(body); setTimeout(() => { u.s = { playing: true, pos: b.position_ms, at: Date.now(), uri: b.uris[0] }; }, u.latency); return out(204); }
  if (url.pathname === '/me/player/pause') { u.s = { ...u.s, pos: posOf(u), playing: false }; return out(204); }
  if (url.pathname === '/me/player/seek') { setTimeout(() => { u.s = { ...u.s, pos: Number(url.searchParams.get('position_ms')), at: Date.now() }; }, u.latency); return out(204); }
  if (url.pathname === '/me/player/recently-played') return out(200, { items: [{ track: spTrack(1) }, { track: spTrack(1) }, { track: spTrack(2) }] });
  if (url.pathname === '/me/playlists') return out(200, { items: [{ id: 'A'.repeat(22), name: 'Soirée' }], next: null });
  if (url.pathname === `/playlists/${'A'.repeat(22)}/items`) return out(200, { items: [{ item: spTrack(4) }, { item: spTrack(2) }], next: null });
  if (url.pathname === '/search') {
    const q = url.searchParams.get('q').toLowerCase();
    return out(200, { tracks: { items: SONGS.map((s, i) => [s, i]).filter(([s]) => q === `isrc:${s[3].toLowerCase()}` || `${s[0]} ${s[1]}`.toLowerCase().includes(q)).map(([, i]) => spTrack(i)) } });
  }
  out(404, { error: { message: 'inconnu' } });
}).listen(4801, '127.0.0.1');

// --- faux catalogue iTunes (sans les titres 3 et 4) ---
const itunes = http.createServer((req, res) => {
  const q = new URL(req.url, 'http://x').searchParams.get('term')?.toLowerCase() ?? '';
  res.end(JSON.stringify({ results: SONGS.map((s, i) => [s, i]).filter(([s, i]) => i < 3 && `${s[0]} ${s[1]}`.toLowerCase().includes(q))
    .map(([s, i]) => ({ kind: 'song', trackId: 900 + i, trackName: s[0], artistName: s[1], collectionName: 'Album', trackTimeMillis: s[2] + 400, isStreamable: true })) }));
}).listen(4802, '127.0.0.1');

// --- faux music.apple.com ---
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=music.apple.com', '-keyout', join(tmp, 'k'), '-out', join(tmp, 'c')], { stdio: 'ignore' });
const appleSite = https.createServer({ key: readFileSync(join(tmp, 'k')), cert: readFileSync(join(tmp, 'c')) }, (req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(`<title>Faux Apple Music</title><script>
    const w = ms => new Promise(r => setTimeout(r, ms));
    const mk = { isAuthorized: true, playbackState: 0, nowPlayingItem: null, _p: 0, _a: 0, _q: null, restrictedEnabled: false, compte: false, queue: { isEmpty: true },
      async me() { await w(50); if (this.compte === null) return {}; this.restrictedEnabled = this.compte; return { info: { parentalControlsData: { musicParentalControlsEnabled: this.compte } } } },
      get currentPlaybackTime() { return (this._p + (this.playbackState === 2 ? Date.now() - this._a : 0)) / 1000 },
      api: { async music(path, p) { await w(80);
        const lib = (n, id, name, artistName, ms) => ({ id: 'i.' + n, attributes: { name, artistName, durationInMillis: ms, playParams: { id: 'i.' + n, catalogId: id } } });
        if (path === '/v1/me/library/songs') { if (p.sort) throw new Error('400'); return { data: { data: [lib(1, '901', 'Alors on danse', 'Stromae', 206400), lib(2, undefined, 'Fichier importé', 'moi', 1000)] } }; }
        if (path === '/v1/me/library/playlists') return { data: { data: [{ id: 'p.abc', attributes: { name: 'Ma playlist' } }] } };
        if (path === '/v1/me/library/playlists/p.abc/tracks') return { data: { next: p.offset ? undefined : 'oui', data: p.offset ? [lib(4, '900', 'Papaoutai', 'Stromae', 232400)] : [lib(3, '902', 'One More Time', 'Daft Punk', 320400)] } };
        if (path === '/v1/catalog/{{storefrontId}}/songs/901') return { data: { data: [{ id: '901', attributes: { name: 'Alors on danse', artistName: 'Stromae', durationInMillis: 206400, isrc: 'FRUM70901385' } }] } };
        if (!path.startsWith('/v1/catalog')) throw new Error('404 ' + path); const song = { id: '904', attributes: { name: 'Bande organisée', artistName: '13 Organisé', albumName: 'Album', durationInMillis: 356000, isrc: 'FRX762000001' } };
        return { data: p['filter[isrc]'] ? { data: p['filter[isrc]'] === 'FRX762000001' ? [song] : [] } : { results: { songs: { data: /bande/i.test(p.term) ? [song] : [] } } } } } },
      async setQueue({ song }) { await w(300); this.queue.isEmpty = this.restrictedEnabled && song === '904'; this._q = this.queue.isEmpty ? null : song; this._p = 0; this.playbackState = 0; this.nowPlayingItem = null },
      async play() { await w(250); if (!this._q) return; this.nowPlayingItem = { id: this._q }; this._a = Date.now(); this.playbackState = 2 },
      async pause() { this._p = this.currentPlaybackTime * 1000; this.playbackState = 3 },
      async seekToTime(s) { await w(150); this._p = s * 1000; this._a = Date.now() } };
    window.MusicKit = { getInstance: () => mk };
  </script>`);
}).listen(4803, '127.0.0.1');

const server = spawn(process.execPath, ['server.js'], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'inherit', env: { ...process.env, PORT: '4800', BASE_URL: '', RENDER_EXTERNAL_URL: '', APPLE_TEAM_ID: '', SPOTIFY_CLIENT_ID: '0123456789abcdef0123456789abcdef', SPOTIFY_API_URL: 'http://127.0.0.1:4801', SPOTIFY_ACCOUNTS_URL: 'http://127.0.0.1:4801', ITUNES_URL: 'http://127.0.0.1:4802', NO_PROXY: '*' } });
const ext = fileURLToPath(new URL('../extension', import.meta.url));
let geo; let browser;
try {
  await until('serveur', () => fetch('http://127.0.0.1:4800/healthz').then((r) => r.ok, () => false));
  geo = await chromium.launchPersistentContext(join(tmp, 'profil'), {
    channel: 'chromium', headless: true, viewport: { width: 1100, height: 860 }, ignoreHTTPSErrors: true,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--host-resolver-rules=MAP music.apple.com:443 127.0.0.1:4803', '--ignore-certificate-errors', '--no-proxy-server'],
  });
  browser = await chromium.launch({ channel: 'chromium', args: ['--no-proxy-server'] });
  const errors = [];
  const watch = (p) => { p.on('pageerror', (e) => errors.push(e.message)); return p; };

  const music = await geo.newPage(); await music.goto('https://music.apple.com/');
  const page = watch(await geo.newPage());
  await page.goto('http://localhost:4800/');
  assert.ok(page.url().startsWith('http://127.0.0.1'), 'localhost redirigé');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/accueil.png`, scale: 'css' });
  // Mode sombre : suit l'appareil, puis le choix de la personne, gardé après rechargement.
  // Sur la page d'aide : l'accueil est toujours noir, sans ce bouton.
  await page.goto('http://127.0.0.1:4800/aide-spotify');
  const theme = (t) => page.waitForSelector(`html[data-theme=${t}]`, { timeout: 3000 });
  await theme('light');
  await page.emulateMedia({ colorScheme: 'dark' }); await theme('dark');
  await page.click('#theme'); await theme('light');
  await page.reload(); await theme('light');
  await page.click('#theme'); await page.emulateMedia({ colorScheme: 'light' }); await theme('dark');
  await page.goto('http://127.0.0.1:4800/');
  await page.fill('#name', 'Geo'); await page.click('#home-apple');
  const code = await until('code', async () => (await page.textContent('#room-code')) || null);
  await page.waitForSelector('#people li:has-text("prêt")');
  // L'extension ignore tout autre site, même avec la même page.
  const other = await geo.newPage(); await other.goto('http://127.0.0.2:4800/'); await wait(300);
  assert.equal(await other.evaluate(() => document.documentElement.dataset.jamExtension), undefined);
  await other.close(); await page.bringToFront();

  const friends = [];
  for (const name of ['Lina', 'Sam']) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
    const p = watch(await ctx.newPage());
    await p.goto(`http://127.0.0.1:4800/j/${code}`);
    if (SHOTS && name === 'Lina') await p.screenshot({ path: `${SHOTS}/invitation.png` });
    await p.click('#home-spotify'); // le nom vient de Spotify
    await p.waitForSelector(`#people li:has-text("${name} (toi)")`);
    friends.push(p);
  }

  const add = async (p, q) => { await p.fill('#q', q); await p.click('#results li button'); await until('ajout', async () => !(await p.$('#results li'))); };
  await add(page, 'Papaoutai');
  await add(friends[0], 'One More Time');
  await add(friends[1], 'Inconnu');
  const apple = () => music.evaluate(() => { const m = MusicKit.getInstance(); return { q: m._q, playing: m.playbackState === 2, pos: m.currentPlaybackTime * 1000, at: Date.now() }; });
  const spread = async () => {
    const a = await apple();
    const at = a.at; const p = [a.pos, ...Object.values(users).map((u) => posOf(u) - (Date.now() - at))];
    return { a, p, ecart: Math.round(Math.max(...p) - Math.min(...p)) };
  };
  await wait(10000);
  let r = await spread();
  console.log('Titre 1 : positions', r.p.map(Math.round), 'écart max', r.ecart, 'ms');
  assert.equal(r.a.q, '900'); assert.ok(r.a.playing); assert.equal(users.Sam.s.uri, uri(0)); assert.ok(r.ecart < 900);
  if (SHOTS) { await page.screenshot({ path: `${SHOTS}/jam-bureau.png`, fullPage: true }); await friends[0].screenshot({ path: `${SHOTS}/jam-mobile.png`, fullPage: true }); }
  assert.equal(await friends[0].evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'pas de débordement');

  // Recharger la page ramène tout seul dans le jam, musique comprise.
  await page.reload(); await page.waitForSelector('#people li.on:has-text("Geo (toi)")', { timeout: 15000 });

  // Sans extension : installation guidée ; sur téléphone : renvoi vers l'ordinateur.
  const bare = await browser.newContext(); const q = watch(await bare.newPage());
  await q.goto('http://127.0.0.1:4800/'); await q.click('#home-apple');
  await q.waitForSelector('#setup-help:has-text("Il manque une petite extension")');
  if (SHOTS) await q.screenshot({ path: `${SHOTS}/extension.png` });
  await bare.close();

  // Téléphone verrouillé : la page de Sam est fermée, la suite marche quand même.
  await friends[1].close();
  await page.click('#skip'); await wait(8000);
  r = await spread();
  console.log('Titre 2 (page de Sam fermée) : positions', r.p.map(Math.round), 'écart max', r.ecart, 'ms');
  assert.equal(r.a.q, '902'); assert.equal(users.Sam.s.uri, uri(2)); assert.ok(r.ecart < 900);

  await friends[0].click('#toggle'); await wait(1200);
  assert.ok(!(await apple()).playing && !users.Lina.s.playing && !users.Sam.s.playing, 'pause pour tous');
  await page.click('#toggle'); await wait(6500);
  r = await spread(); console.log('Après pause/reprise : écart max', r.ecart, 'ms'); assert.ok(r.a.playing && r.ecart < 900);

  await page.fill('#seek', '500'); await wait(6500);
  r = await spread(); console.log('Après saut au milieu : écart max', r.ecart, 'ms'); assert.ok(r.p[0] > 150000 && r.ecart < 900);

  // Lina met pause sur son téléphone : elle seule s'arrête.
  users.Lina.s = { ...users.Lina.s, pos: posOf(users.Lina), playing: false };
  await friends[0].waitForSelector('#fix:has-text("Rejoindre le groupe")', { timeout: 15000 });
  assert.ok((await apple()).playing && users.Sam.s.playing);
  await friends[0].click('#fix'); await until('retour de Lina', () => users.Lina.s.playing);

  // Titre absent d'Apple Music : signalé, et silence côté Apple.
  assert.match(await page.textContent('#queue'), /Introuvable sur Apple Music/);
  await page.click('#skip'); await wait(4000);
  assert.ok(!(await apple()).playing && users.Sam.s.uri === uri(3));
  assert.match(await page.textContent('#alert-text'), /n’existe pas/);

  // Titre absent d'iTunes mais trouvé par la session Apple Music, dans les deux sens.
  await add(friends[0], 'Bande'); await wait(300);
  assert.ok(!/Introuvable/.test(await page.textContent('#queue')));
  await page.click('#skip'); await wait(4500);
  assert.equal((await apple()).q, '904'); assert.equal(users.Sam.s.uri, uri(4));
  await page.fill('#q', 'bande'); await page.waitForSelector('#results li');
  assert.match(await page.textContent('#results'), /13 Organisé/);

  // Bibliothèque : chacun la sienne, sans rien taper.
  await page.click('#shelves [data-kind=songs]'); await page.waitForSelector('#results li');
  assert.equal(await page.locator('#results li').count(), 1, 'fichier importé masqué');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/biblio.png` });
  await page.click('#results li button'); await page.waitForSelector('#queue li:has-text("Alors on danse")');
  assert.equal(await page.locator('#queue li:has-text("Alors on danse") .missing').count(), 0);
  await page.click('#shelves [data-kind=playlists]'); await page.click('#results button:has-text("Ouvrir")');
  await page.waitForSelector('#results li:has-text("One More Time")');
  const lina = friends[0];
  await lina.click('#shelves [data-kind=recent]'); await lina.waitForSelector('#results li');
  assert.equal(await lina.locator('#results li').count(), 2, 'doublons retirés');
  if (SHOTS) await lina.screenshot({ path: `${SHOTS}/biblio-mobile.png`, fullPage: true });
  await lina.click('#shelves [data-kind=playlists]'); await lina.click('#results button:has-text("Ouvrir")');
  await lina.waitForSelector('#results li:has-text("Bande organisée")');

  // Lina lance un autre titre dans son app Spotify : un clic l'ajoute au jam.
  users.Lina.s = { playing: true, pos: 5000, at: Date.now(), uri: uri(2) };
  await lina.click('#add-current', { timeout: 15000 });
  await page.waitForSelector('#queue li:has-text("One More Time")');
  await until('Lina revient dans le jam', () => users.Lina.s.uri === uri(4));

  // Playlist entière en un clic, depuis les deux services ; un titre choisi à la main passe avant.
  page.on('dialog', (d) => d.accept());
  await page.click('#clear'); await page.waitForSelector('#queue-card', { state: 'hidden' });
  await page.click('#back'); await page.click('#results button:has-text("Tout ajouter")');
  await page.waitForSelector('#toast:has-text("2 titres ajoutés")');
  await lina.click('#add-all button'); await lina.waitForSelector('#toast:has-text("2 titres ajoutés")');
  const titles = () => page.locator('#queue strong').allTextContents();
  await until('ordre des playlists', async () => (await titles()).join() === 'One More Time,Papaoutai,Bande organisée,One More Time');
  if (SHOTS) { await page.screenshot({ path: `${SHOTS}/playlist.png` }); await lina.click('#back'); await lina.waitForSelector('#results li.list'); await lina.screenshot({ path: `${SHOTS}/playlist-mobile.png`, fullPage: true }); }
  await lina.fill('#q', 'Alors'); await lina.click('#results li:has-text("Alors on danse") button');
  await until('titre à la main en premier', async () => (await titles())[0] === 'Alors on danse');
  assert.equal(await lina.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'pas de débordement');

  // Changer l'ordre : flèches, souris, doigt. Tout le monde voit le même ordre.
  const order = (p) => p.locator('#queue strong').allTextContents().then((x) => x.join());
  const same = async (label, wanted) => { await until(label, async () => (await order(page)) === wanted && (await order(lina)) === wanted); };
  await same('départ', 'Alors on danse,One More Time,Papaoutai,Bande organisée,One More Time');
  await page.click('#queue li:nth-child(3) [data-act=up]'); await page.keyboard.press('Enter'); // le focus suit le titre
  await same('flèche haut', 'Papaoutai,Alors on danse,One More Time,Bande organisée,One More Time');
  await page.click('#queue li:nth-child(1) [data-act=down]');
  await same('flèche bas', 'Alors on danse,Papaoutai,One More Time,Bande organisée,One More Time');
  const middle = async (p, n) => { const b = await p.locator(`#queue li:nth-child(${n}) .grip`).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  await page.locator('#queue li:nth-child(5)').scrollIntoViewIfNeeded();
  const [x1, y1] = await middle(page, 4); const [, y2] = await middle(page, 1);
  await page.mouse.move(x1, y1); await page.mouse.down(); await page.mouse.move(x1, (y1 + y2) / 2, { steps: 5 }); await page.mouse.move(x1, y2 - 8, { steps: 5 });
  await wait(200); if (SHOTS) await page.screenshot({ path: `${SHOTS}/glisser.png` });
  await page.mouse.up();
  await same('souris', 'Bande organisée,Alors on danse,Papaoutai,One More Time,One More Time');
  await page.mouse.move(...await middle(page, 1)); await page.mouse.down(); await page.mouse.move(x1, y1, { steps: 5 }); await wait(100);
  await page.keyboard.press('Escape'); await page.mouse.up(); await wait(200);
  await same('annulé', 'Bande organisée,Alors on danse,Papaoutai,One More Time,One More Time');
  const cdp = await lina.context().newCDPSession(lina); await lina.locator('#queue li:nth-child(2)').scrollIntoViewIfNeeded();
  const [tx, ty] = await middle(lina, 1); const [, ty2] = await middle(lina, 2); const scroll = await lina.evaluate(() => scrollY);
  const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: tx, y }] });
  await touch('touchStart', ty); for (let k = 1; k <= 6; k++) { await touch('touchMove', ty + ((ty2 + 8 - ty) * k) / 6); await wait(30); }
  await wait(100); assert.equal(await lina.evaluate(() => scrollY), scroll, 'la page ne défile pas'); await touch('touchEnd');
  await same('doigt', 'Alors on danse,Bande organisée,Papaoutai,One More Time,One More Time');
  if (SHOTS) await lina.screenshot({ path: `${SHOTS}/ordre-mobile.png`, fullPage: true });
  assert.equal(await lina.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'pas de débordement');

  // Compte Apple Music avec contrôle parental : on l'explique, et ça repart une fois levé.
  await page.click('#skip');
  await until('Geo entend un autre titre', async () => { const x = await apple(); return x.playing && x.q !== '904'; });
  await music.evaluate(() => { const m = MusicKit.getInstance(); m.restrictedEnabled = m.compte = true; });
  await add(friends[0], 'Bande');
  await page.click('#queue li:has-text("Bande organisée") button[data-act=play]');
  await page.waitForSelector('#alert-text:has-text("clique sur l’icône Jam")', { timeout: 15000 });
  assert.match(await page.textContent('#people'), /titre explicite bloqué/);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/restriction.png` });
  const [worker] = geo.serviceWorkers(); const popup = watch(await geo.newPage());
  const ask = async (title) => { await popup.goto(worker.url().replace("background.js", "popup.html")); await popup.click("#explicit summary"); await popup.waitForSelector(`#title:has-text("${title}")`, { timeout: 5000 }); };
  await ask('La restriction est activée sur ton compte');
  await music.evaluate(() => { MusicKit.getInstance().compte = null; }); await ask('Ton navigateur n’arrive pas à lire ton compte');
  if (SHOTS) { await popup.setViewportSize({ width: 320, height: 420 }); await popup.screenshot({ path: `${SHOTS}/popup.png` }); }
  assert.equal(await music.evaluate(() => MusicKit.getInstance().restrictedEnabled), true, 'jamais forcé');
  await music.evaluate(() => { MusicKit.getInstance().compte = false; }); await ask('Débloqué');
  await popup.close(); await page.bringToFront();
  await page.waitForSelector('#people li.on:has-text("Geo (toi)")', { timeout: 15000 });
  assert.equal((await apple()).q, '904');
  // Onglet resté sur l'ancien réglage alors que le compte est autorisé : corrigé sans rien faire.
  await page.click('#skip'); await until('autre titre', async () => { const x = await apple(); return x.playing && x.q !== '904'; });
  await music.evaluate(() => { MusicKit.getInstance().restrictedEnabled = true; window.__jam.readAt = 0; });
  await add(friends[0], 'Bande'); await page.click('#queue li:has-text("Bande organisée") button[data-act=play]');
  await until('reprise automatique', async () => { const x = await apple(); return x.playing && x.q === '904'; });
  assert.deepEqual(errors, []);
  console.log('E2E : tout est bon.');
} catch (e) { console.error(e); process.exitCode = 1; } finally {
  await geo?.close(); await browser?.close(); server.kill(); spotify.close(); itunes.close(); appleSite.close();
  setTimeout(() => process.exit(), 300);
}
