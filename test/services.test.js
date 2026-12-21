import test from 'node:test';
import assert from 'node:assert/strict';
import { SpotifyBackend } from '../lib/spotify.js';
import { resolve } from '../lib/catalog.js';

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
test('sans appareil, demande d’ouvrir Spotify', async () => {
  await assert.rejects(spotify([]).play(), (e) => e.code === 'no-device');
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
