import test from 'node:test';
import assert from 'node:assert/strict';
import { SpotifyAccount, SpotifyBackend } from '../lib/spotify.js';
import { resolve, searchSpotifyAll, spotifyLibrary } from '../lib/catalog.js';
import { appleCommand } from '../extension/apple-command.js';
import { appleAlbums, appleLibrary } from '../public/js/library.js';

// Faux compte Spotify : `devices` = [nom, actif].
function spotify(devices) {
  const world = { devices, fail: false, used: null };
  world.backend = new SpotifyBackend({ request: async (method, path) => {
    if (path === '/me/player/devices') {
      if (world.fail) throw new Error('panne');
      return { devices: world.devices.map(([id, active]) => ({ id, name: id, is_active: active })) };
    }
    if (path.startsWith('/me/player/play?')) world.used = new URLSearchParams(path.split('?')[1]).get('device_id');
    return null;
  } });
  world.play = async () => {
    const track = { spotify: { uri: 'spotify:track:x', title: 'x' } };
    await world.backend.prepare(track);
    await world.backend.start(track, 0);
    return world.used;
  };
  return world;
}

test('suit la personne qui change d’appareil Spotify', async () => {
  const s = spotify([['tel', true], ['pc', false]]);
  assert.equal(await s.play(), 'tel');
  s.devices = [['tel', false], ['pc', true]];
  assert.equal(await s.play(), 'pc');
  s.devices = [['tel', false], ['pc', false]];
  assert.equal(await s.play(), 'pc', 'aucun actif : on garde le dernier');
  s.fail = true;
  assert.equal(await s.play(), 'pc', 'liste indisponible : on garde le dernier');
});
test('garde l’appareil choisi dans les options', async () => {
  const s = spotify([['tel', true], ['pc', false]]);
  await s.play();
  s.backend.choose('pc');
  assert.equal(await s.play(), 'pc');
});
test('reconnaît la copie locale d’un titre, sans la confondre avec un homonyme', async () => {
  const asked = { uri: 'spotify:track:demande', title: 'Intro', artist: 'Artiste', durationMs: 200000 };
  const same = async (more) => {
    const item = { uri: 'spotify:track:autre', name: 'Intro', artists: [{ name: 'Artiste' }], duration_ms: 200400, ...more };
    const backend = new SpotifyBackend({ request: async () => ({ is_playing: true, progress_ms: 1, item }) });
    backend.track = { spotify: asked };
    return (await backend.read()).sameTrack;
  };
  assert.equal(await same({ uri: asked.uri, name: 'x' }), true, 'le titre demandé');
  assert.equal(await same({}), true, 'copie locale, sans linked_from');
  assert.equal(await same({ name: 'x', linked_from: { uri: asked.uri } }), true, 'copie locale annoncée');
  assert.equal(await same({ artists: [{ name: 'Autre' }] }), false, 'homonyme d’un autre artiste');
  assert.equal(await same({ duration_ms: 95000 }), false, 'autre version, plus courte');
  assert.equal(await same({ name: 'Outro' }), false, 'autre titre');
});
test('sans appareil, demande d’ouvrir Spotify', async () => {
  await assert.rejects(spotify([]).play(), (e) => e.code === 'no-device');
});

// ---------- Titre joué ----------

test('autre édition du même titre acceptée, homonyme refusé, répétition coupée', async () => {
  let item; let progress = 0; const asked = [];
  const b = new SpotifyBackend({ request: async (method, path) => {
    if (path === '/me/player') return { is_playing: true, repeat_state: 'context', progress_ms: progress, item };
    if (path.endsWith('/devices')) return { devices: [{ id: 'd', name: 'd', is_active: true }] };
    asked.push(path); return null;
  } });
  const track = { title: 'Papaoutai', artist: 'Stromae', durationMs: 232000, spotify: { uri: 'spotify:track:A', title: 'Papaoutai' } };
  const heard = (uri, name, artist, ms) => { item = { uri, name, artists: [{ name: artist }], duration_ms: ms }; return b.read().then((r) => r.sameTrack); };
  await b.prepare(track); await b.start(track, 0);
  progress = 90000;
  assert.equal(await heard('spotify:track:A', 'Papaoutai', 'Stromae', 232000), true);
  assert.equal(await heard('spotify:track:B', 'Papaoutai', 'Stromae', 232900), true);
  assert.equal(await heard('spotify:track:C', 'Papaoutai', 'Pentatonix', 218000), false);
  assert.equal(await heard('spotify:track:D', 'Papaoutai (Live)', 'Stromae', 260000), false);
  assert.equal(asked.filter((p) => p.includes('/repeat?state=off')).length, 1);
  // Titre méconnaissable, mais que l'app lance à chacun de nos deux départs : c'est lui.
  progress = 0;
  assert.equal(await heard('spotify:track:E', 'パパウテ', 'ストロマエ', 232000), false);
  assert.equal(await heard('spotify:track:E', 'パパウテ', 'ストロマエ', 232000), false, 'un seul départ ne suffit pas');
  await new Promise((r) => setTimeout(r, 5)); await b.start(track, 0);
  assert.equal(await heard('spotify:track:E', 'パパウテ', 'ストロマエ', 232000), true);
});

// ---------- Albums ----------

const ALBUM = 'a'.repeat(22);
const spSong = (i) => ({ uri: `spotify:track:${String(i).padStart(22, '0')}`, name: `Titre ${i}`, artists: [{ name: 'Artiste' }], duration_ms: 200000 });

test('Spotify : la recherche donne les titres et les albums en une demande', async () => {
  const asked = [];
  const account = { request: async (_, path) => { asked.push(path); return {
    tracks: { items: [spSong(1), null] },
    albums: { items: [null, { id: ALBUM, name: 'Album', artists: [{ name: 'A' }, { name: 'B' }], release_date: '2013-05-17', total_tracks: 13, images: [] }, { id: 'b'.repeat(22), name: 'Single', artists: [], total_tracks: 1 }] },
  }; } };
  const { tracks, albums } = await searchSpotifyAll(account, 'x');
  assert.equal(asked.length, 1);
  assert.equal(tracks.length, 1);
  assert.deepEqual(albums, [{ id: ALBUM, name: 'Album', artist: 'A, B', year: '2013', count: 13, artwork: null }], 'sans les singles');
});
test('Spotify : un long album se lit par pages, avec sa pochette', async () => {
  const all = Array.from({ length: 60 }, (_, i) => spSong(i));
  const account = { request: async (_, path) => {
    if (path === `/albums/${ALBUM}`) return { name: 'Album', images: [{ url: 'https://i.scdn.co/x' }], tracks: { items: all.slice(0, 50), next: 'oui' } };
    assert.match(path, new RegExp(`^/albums/${ALBUM}/tracks\\?limit=50&offset=50$`));
    return { items: all.slice(50), next: null };
  } };
  const one = await spotifyLibrary(account, 'album', ALBUM, 0);
  assert.deepEqual([one.tracks.length, one.next, one.tracks[0].artwork, one.tracks[0].album], [50, 50, 'https://i.scdn.co/x', 'Album']);
  const two = await spotifyLibrary(account, 'album', ALBUM, one.next);
  assert.deepEqual([two.tracks.length, two.next, two.tracks[0].title], [10, null, 'Titre 50']);
  assert.equal(one.tracks[0].spotify.albumUri, `spotify:album:${ALBUM}`);
  assert.equal(one.tracks[0].spotify.albumIndex, 0);
  assert.equal(two.tracks[0].spotify.albumIndex, 50);
  assert.notEqual(one.tracks[0].key, one.tracks[0].spotify.uri);
  await assert.rejects(spotifyLibrary(account, 'album', '../me', 0), /Liste inconnue/);
});
test('un premier titre indisponible ne transforme pas le deuxième en début d’album', async () => {
  const account = { request: async () => ({ tracks: { items: [null, spSong(1)] } }) };
  const { tracks } = await spotifyLibrary(account, 'album', ALBUM, 0);
  assert.equal(tracks[0].spotify.albumIndex, 1);
});
test('un titre venu d’un album Spotify retrouve son code ISRC avant d’être cherché chez Apple', async () => {
  const track = { title: 'Titre', artist: 'Artiste', durationMs: 200000, spotify: { uri: spSong(7).uri } };
  const account = { request: async (_, path) => { assert.equal(path, `/tracks/${'7'.padStart(22, '0')}`); return { external_ids: { isrc: 'frabc0000001' } }; } };
  const asked = [];
  const remote = async (query) => { asked.push(query); return [{ id: '42', attributes: { name: 'Titre', artistName: 'Artiste', durationInMillis: 200000, isrc: 'FRABC0000001' } }]; };
  assert.equal(await resolve(track, 'apple', account, remote), true);
  assert.deepEqual(asked, [{ isrc: 'FRABC0000001' }]);
  assert.equal(track.apple.id, '42');
});
test('Apple Music : albums cherchés et lus par le navigateur, sans clip ni titre à venir', async () => {
  const song = (id, more = {}) => ({ id, attributes: { name: `Titre ${id}`, artistName: 'A', durationInMillis: 200000, playParams: { id, kind: 'song' }, ...more } });
  const asked = [];
  const later = globalThis.setTimeout;
  globalThis.setTimeout = (...a) => later(...a).unref(); // ses délais de secours ne retiennent pas les tests
  globalThis.window = { MusicKit: { getInstance: () => ({ isAuthorized: true, api: { music: async (path, params) => {
    asked.push(path);
    if (path.endsWith('/search')) return { data: { results: { albums: { data: [
      { id: '10', attributes: { name: 'Album', artistName: 'A', trackCount: 4, releaseDate: '2020-01-01' } },
      { id: '11', attributes: { name: 'Seul - Single', artistName: 'A', trackCount: 1 } },
    ] } } } };
    return { data: { next: params.offset ? undefined : 'oui', data: params.offset ? [song('4')] : [song('1'), song('2', { playParams: { id: '2', kind: 'musicVideo' } }), song('3', { playParams: undefined })] } };
  } } }) } };
  try {
    assert.deepEqual((await appleAlbums(appleCommand, 'x')).map((a) => [a.id, a.year, a.count]), [['10', '2020', 4]]);
    const one = await appleLibrary(appleCommand, 'album', '10', 0);
    assert.deepEqual([one.tracks.map((t) => t.song.id), one.next], [['1'], 3]);
    const two = await appleLibrary(appleCommand, 'album', '10', one.next);
    assert.deepEqual([two.tracks.map((t) => t.song.id), two.next], [['4'], null]);
    const before = asked.length;
    await assert.rejects(appleLibrary(appleCommand, 'album', '../../me', 0));
    assert.equal(asked.length, before, 'chemin refusé, rien n’est demandé à Apple');
    // Extension d'avant la 1.6 : elle répond par des titres, le serveur prendra le relais.
    assert.equal(await appleAlbums(async () => ({ songs: [] }), 'x'), null);
  } finally { delete globalThis.window; globalThis.setTimeout = later; }
});

test('limite de Spotify : partagée par tous les comptes, sans bloquer les commandes', async () => {
  const real = globalThis.fetch; const warn = console.warn; const calls = [];
  console.warn = () => {};
  globalThis.fetch = async (url, { method }) => { calls.push(method); return method === 'GET' ? new Response('{"error":{"reason":"QUOTA_EXCEEDED"}}', { status: 429, headers: { 'retry-after': '1' } }) : new Response(null, { status: 204 }); };
  try {
    const [a, b] = [1, 2].map(() => new SpotifyAccount({ access_token: 'x', refresh_token: 'y', expires_in: 3600 }));
    await assert.rejects(a.request('GET', '/me/player'), (e) => e.code === 'busy' && e.retryMs >= 1000);
    await assert.rejects(b.request('GET', '/me/player'), { code: 'busy' });
    await b.request('PUT', '/me/player/pause');
    assert.deepEqual(calls, ['GET', 'PUT']);
  } finally { globalThis.fetch = real; console.warn = warn; }
});

test('Apple vers Spotify : second essai sur le titre seul quand l’artiste est crédité autrement', async () => {
  const asked = [];
  const found = { ...spSong(5), name: 'Bande organisée', artists: [{ name: 'Jul' }, { name: 'SCH' }], duration_ms: 356000 };
  const account = { request: async (_, path) => { const q = new URLSearchParams(path.split('?')[1]).get('q'); asked.push(q); return { tracks: { items: q === 'bande organisee' ? [found] : [] } }; } };
  const track = { title: 'Bande organisée (feat. SCH & JUL)', artist: '13 Organisé', durationMs: 356000, apple: { id: '1' } };
  assert.equal(await resolve(track, 'spotify', account), true);
  assert.deepEqual(asked, ['bande organisee 13 organise', 'bande organisee']);
  assert.equal(track.spotify.uri, found.uri);
});
test('un navigateur Apple Music qui a répondu suffit : pas de détour par le catalogue public', async () => {
  const real = globalThis.fetch; globalThis.fetch = async () => { throw new Error('catalogue public interrogé'); };
  try {
    const asked = [];
    const track = { title: 'Titre', artist: 'Artiste', durationMs: 200000, isrc: 'FR1' };
    assert.equal(await resolve(track, 'apple', null, async (q) => { asked.push(q); return []; }), false);
    assert.deepEqual(asked, [{ isrc: 'FR1' }, { term: 'titre artiste' }, { term: 'titre' }]);
  } finally { globalThis.fetch = real; }
});

// À garder en dernier : il met le catalogue Apple en attente pour une minute.
test('une panne côté Apple n’est pas un titre absent', async () => {
  const track = () => ({ title: 'Titre', artist: 'Artiste', durationMs: 200000, isrc: 'FR1' });
  const real = globalThis.fetch;
  let status = 200;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('{"results":[]}', { status }); };
  try {
    assert.equal(await resolve(track(), 'apple', null, async () => []), false, 'vraiment absent');
    let asked = 0;
    const silent = async () => { asked++; throw new Error('délai'); };
    await assert.rejects(resolve(track(), 'apple', null, silent), (e) => /pas répondu/.test(e.message));
    assert.equal(asked, 1, 'on n’attend pas deux fois un navigateur muet');
    status = 429;
    calls = 0;
    for (let i = 0; i < 2; i++) await assert.rejects(resolve(track(), 'apple', null), (e) => e.code === 'busy');
    assert.equal(calls, 1, 'on laisse le catalogue tranquille');
  } finally {
    globalThis.fetch = real;
  }
});
