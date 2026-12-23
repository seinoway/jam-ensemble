// Lecteur officiel de Spotify simulé, d'après les événements relevés sur le vrai.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Dans la page, tout est servi sous /js/ : ici le moteur vient du dossier de l'extension.
registerHooks({ resolve: (id, ctx, next) => next(id === './sync-driver.js' && ctx.parentURL?.includes('/public/js/') ? new URL('../extension/sync-driver.js', import.meta.url).href : id, ctx) });
const { FreeBackend } = await import('../public/js/spotify-free.js');

function setup(useBackground = () => false) {
  const calls = []; const on = {}; let time = 1e6;
  const player = { addListener: (n, f) => { on[n] = f; } };
  for (const n of ['play', 'pause', 'resume', 'seek', 'loadUri', 'destroy']) player[n] = (x) => { calls.push(x === undefined ? n : `${n} ${x}`); if (n === 'loadUri') setTimeout(() => on.ready()); };
  const box = { replaceChildren() {} }; const slot = { parentNode: { querySelector: () => null } };
  const api = { createController: (el, o, cb) => { calls.push(`create ${o.uri}`); cb(player); setTimeout(() => on.ready()); } };
  let hidden = false;
  let audio;
  const makeBackground = () => {
    calls.push('background');
    audio = { ...player, destroy() { this.closed = true; calls.push('close'); } };
    return audio;
  };
  const backend = new FreeBackend(box, () => 0, { load: async () => ({ api, slot }), now: () => time, hidden: () => hidden, useBackground, makeBackground });
  const say = (data) => on.playback_update({ data: { isPaused: false, isBuffering: false, ...data } });
  return { backend, calls, say, pass: (ms) => { time += ms; }, hide: (value) => { hidden = value; },
    expire: () => { audio.closed = true; on.closed('closed'); } };
}
const track = (n) => ({ durationMs: 200000, spotify: { uri: `spotify:track:${n}` } });

test('mode jeu : un seul lecteur pour les titres ajoutés, puis retour au lecteur visible', async () => {
  const { backend, calls, hide, say } = setup(() => true);
  await backend.start(track('A'), 0);
  hide(true);
  await backend.start(track('B'), 0);
  say({ playingURI: 'spotify:track:B', position: 1000, duration: 200000 });
  await backend.start(track('C'), 0);
  hide(false);
  await backend.start(track('D'), 0);
  assert.deepEqual(calls, ['create spotify:track:A', 'play', 'destroy', 'background', 'loadUri spotify:track:B', 'play',
    'loadUri spotify:track:C', 'play', 'close', 'create spotify:track:D', 'play']);
});

test('mode jeu : basculer dans les deux sens attend la fin de la pub', async () => {
  const { backend, calls, hide, say } = setup(() => true);
  await backend.start(track('A'), 0);
  for (const [hidden, before, after] of [[true, 'A', 'B'], [false, 'B', 'C']]) {
    hide(hidden);
    say({ playingURI: 'spotify:ad:x', duration: 30000, position: 3000 });
    calls.length = 0;
    await assert.rejects(backend.prepare(track(after)), { code: 'ad' });
    await backend.seek(8000);
    assert.deepEqual(calls, []);
    say({ playingURI: 'spotify:track:' + before, duration: 200000, position: 1500 });
    await backend.start(track(after), 0);
    assert.equal(calls.at(-1), 'play');
  }
});

test('mode jeu : recréer le lecteur après une longue pause sans rejouer un extrait en boucle', async () => {
  const { backend, hide, expire, say, calls } = setup(() => true);
  hide(true);
  await backend.start(track('A'), 0);
  await backend.pause();
  expire();
  await backend.start(track('A'), 0);
  assert.equal(calls.filter((c) => c === 'background').length, 2);
  say({ playingURI: 'spotify:track:A', position: 800, duration: 15000 });
  expire();
  assert.equal((await backend.read()).held, 'preview');
});

test('départ, position et changement de titre', async () => {
  const { backend, calls, say, pass } = setup();
  await backend.prepare(track('A')); await backend.start(track('A'), 0);
  say({ playingURI: 'spotify:track:A', duration: 200000, position: 4000 }); pass(500);
  const r = await backend.read();
  assert.equal(r.positionMs, 4500); assert.ok(r.playing && !r.buffering);
  pass(4000); assert.equal((await backend.read()).buffering, true, 'sans nouvelles : on patiente');
  await backend.prepare(track('B'));
  assert.deepEqual(calls, ['create spotify:track:A', 'play', 'loadUri spotify:track:B']);
});
test('une pub n’est ni coupée ni sautée, même au changement de titre', async () => {
  const { backend, calls, say } = setup();
  await backend.prepare(track('A')); await backend.start(track('A'), 0);
  say({ playingURI: 'spotify:track:A', duration: 200000, position: 1000 });
  for (const ad of [{ playingURI: 'spotify:ad:x', duration: 30000 }, { playingURI: 'spotify:track:A', duration: 25000 }]) {
    say({ ...ad, position: 2000 }); calls.length = 0;
    assert.equal((await backend.read()).held, 'ad');
    await assert.rejects(backend.prepare(track('B')), { code: 'ad' });
    await assert.rejects(backend.start(track('A'), 9000), { code: 'ad' });
    await backend.seek(9000);
    assert.deepEqual(calls, []);
  }
  say({ playingURI: 'spotify:ad:x', duration: 30000, position: 5000, isPaused: true });
  await assert.rejects(backend.prepare(track('B')), { code: 'ad' });
  assert.deepEqual(calls, ['resume'], 'une pub en pause repart');
  say({ playingURI: 'spotify:track:A', duration: 200000, position: 1000 });
  await backend.prepare(track('B')); assert.equal(calls.at(-1), 'loadUri spotify:track:B');
});
test('extrait seulement (pas connecté), titre court, son refusé', async () => {
  const { backend, say, pass } = setup();
  await backend.prepare(track('A')); await backend.start(track('A'), 0);
  pass(9000); const r = await backend.read(); assert.ok(!r.playing && !r.buffering, 'son refusé par le navigateur');
  say({ playingURI: 'spotify:track:A', duration: 15636, position: 963 });
  assert.equal((await backend.read()).held, 'preview');
  const short = { durationMs: 40000, spotify: { uri: 'spotify:track:C' } };
  await backend.prepare(short); await backend.start(short, 0);
  say({ playingURI: 'spotify:track:C', duration: 40100, position: 900 });
  assert.equal((await backend.read()).held, undefined);
});

test('onglet masqué : zéro reste zéro, puis le lecteur repart sans deuxième play', async () => {
  const { backend, calls, hide, pass, say } = setup();
  await backend.start(track('A'), 0);
  say({ playingURI: 'spotify:track:A', duration: 200000, position: 10000 });
  hide(true);
  await backend.start(track('B'), 0);
  say({ duration: 0, position: 0 });
  pass(3000);
  assert.equal((await backend.read()).positionMs, 0);
  pass(6000);
  assert.equal((await backend.read()).held, 'waiting');
  pass(60000);
  assert.equal((await backend.read()).held, 'waiting');
  hide(false);
  assert.equal((await backend.read()).buffering, true);
  say({ playingURI: 'spotify:track:B', duration: 200000, position: 900 });
  const r = await backend.read();
  assert.ok(r.playing && !r.buffering && !r.held);
  assert.deepEqual(calls, ['create spotify:track:A', 'play', 'loadUri spotify:track:B', 'play']);
});

test('une pub reste protégée même si le navigateur suspend les événements', async () => {
  const { backend, calls, hide, pass, say } = setup();
  await backend.start(track('A'), 0);
  hide(true);
  say({ playingURI: 'spotify:ad:x', duration: 30000, position: 1000 });
  pass(15000);
  calls.length = 0;
  await backend.pause();
  await assert.rejects(backend.prepare(track('B')), { code: 'ad' });
  assert.equal((await backend.read()).held, 'ad');
  assert.deepEqual(calls, []);
  say({ playingURI: 'spotify:track:A', duration: 200000, position: 1000 });
  assert.deepEqual(calls, ['pause'], 'la pause du groupe s’applique après la publicité');
});

const song = (n) => ({
  ...track(n), fromList: true,
  spotify: { ...track(n).spotify, albumUri: 'spotify:album:collection', albumIndex: n },
});
const progress = (n, position) => ({ playingURI: song(n).spotify.uri, duration: 200000, position });

test('album masqué : garder les pistes déjà en lecture et attendre brièvement la transition suivante', async () => {
  const { backend, calls, hide, say } = setup();
  await backend.start(song(0), 0);
  say(progress(0, 199000)); hide(true);
  say(progress(1, 1200));
  await backend.prepare(song(1)); await backend.start(song(1), 0);
  assert.equal((await backend.read()).positionMs, 1200);
  say(progress(1, 199800));
  setTimeout(() => say(progress(2, 100)), 10);
  await backend.prepare(song(2)); await backend.start(song(2), 0);
  assert.equal((await backend.read()).positionMs, 100);
  assert.deepEqual(calls, ['create spotify:album:collection', 'play']);
});

test('album : titre isolé, arrivée au milieu, saut et file modifiée conservent le titre du groupe', async () => {
  for (const [first, next] of [[{ ...song(0), fromList: false }, song(1)], [song(2), song(3)]]) {
    const { backend, calls } = setup();
    await backend.start(first, 0);
    await backend.start(next, 0);
    assert.deepEqual(calls, ['create ' + first.spotify.uri, 'play', 'loadUri ' + next.spotify.uri, 'play']);
  }
  for (const [actual, target] of [[0, song(1)], [2, song(1)], [1, song(3)], [1, track('X')]]) {
    const { backend, calls, say } = setup();
    await backend.start(song(0), 0);
    say(progress(actual, 1000));
    await backend.start(target, 0);
    assert.equal(calls.at(-2), 'loadUri ' + target.spotify.uri);
  }
});

test('album : une pub pendant la transition passe avant le changement de piste', async () => {
  const { backend, calls, say } = setup();
  await backend.start(song(0), 0);
  say(progress(0, 199500));
  setTimeout(() => say({ playingURI: 'spotify:ad:x', duration: 30000, position: 100 }), 10);
  await assert.rejects(backend.prepare(song(1)), { code: 'ad' });
  say(progress(1, 500));
  await backend.start(song(1), 0);
  assert.deepEqual(calls, ['create spotify:album:collection', 'play']);
});

test('album : la cible change entre préparation et départ, pas de saut dans le mauvais titre', async () => {
  const { backend, calls, say } = setup();
  await backend.start(song(0), 0);
  say(progress(1, 200));
  await backend.prepare(song(1));
  say(progress(2, 150));
  assert.equal((await backend.read()).sameTrack, false);
  await backend.seek(8000);
  await backend.start(song(1), 0);
  assert.deepEqual(calls, ['create spotify:album:collection', 'play', 'loadUri spotify:track:1', 'play']);
});

test('album : la fermeture pendant l’enchaînement ne recrée pas le lecteur', async () => {
  const { backend, calls, say } = setup();
  await backend.start(song(0), 0);
  say(progress(0, 199500));
  const change = backend.prepare(song(1));
  backend.destroy();
  await assert.rejects(change, /fermé/);
  assert.equal(calls.at(-1), 'destroy');
});
test('lecteur sans nouvelles depuis longtemps : rouvert', async () => {
  const { backend, calls, say, pass } = setup();
  await backend.prepare(track('A')); await backend.start(track('A'), 0);
  say({ playingURI: 'spotify:track:A', duration: 200000, position: 4000 });
  pass(61000); await assert.rejects(backend.read(), { code: 'stalled' });
  await backend.prepare(track('A'));
  assert.deepEqual(calls, ['create spotify:track:A', 'play', 'destroy', 'create spotify:track:A']);
});

// Mode jeu : lecteur tenu par l'extension, qui peut se fermer à tout moment.
function game() {
  let time = 1e6; let opened = 0; let on; let player;
  const backend = new FreeBackend({ replaceChildren() {} }, () => 0, { now: () => time, hidden: () => true, useBackground: () => true, makeBackground: () => {
    opened++;
    const events = on = {};
    player = { closed: false, addListener: (n, f) => { events[n] = f; }, loadUri: () => setTimeout(() => events.ready()), destroy() { this.closed = true; } };
    for (const n of ['play', 'pause', 'resume', 'seek']) player[n] = () => {};
    return player;
  } });
  const say = (data) => on.playback_update({ data: { isPaused: false, isBuffering: false, ...data } });
  return { backend, say, pass: (ms) => { time += ms; }, close: () => { player.closed = true; on.closed('closed'); }, opened: () => opened };
}
test('mode jeu : lecteur fermé pendant une pub ou un extrait, on repart au titre suivant', async () => {
  for (const data of [{ playingURI: 'spotify:ad:x', duration: 30000 }, { playingURI: 'spotify:track:A', duration: 15000 }]) {
    const { backend, say, close, opened } = game();
    await backend.prepare(track('A')); await backend.start(track('A'), 0);
    say({ ...data, position: 2000 }); close();
    if (data.duration === 30000) await assert.rejects(backend.read(), { code: 'audio-closed' });
    else assert.equal((await backend.read()).held, 'preview', 'pas d’extrait en boucle');
    await backend.prepare(track('B')); assert.equal(opened(), 2);
  }
});
test('pub sans plus de nouvelles : attendue jusqu’à sa fin et au-delà, puis lecteur rouvert', async () => {
  for (const next of ['read', 'prepare']) {
    const { backend, say, pass, opened } = game();
    await backend.prepare(track('A')); await backend.start(track('A'), 0);
    say({ playingURI: 'spotify:ad:x', duration: 30000, position: 2000 });
    pass(80000); assert.equal((await backend.read()).held, 'ad');
    await assert.rejects(backend.prepare(track('B')), { code: 'ad' }); assert.equal(opened(), 1);
    pass(10000);
    if (next === 'read') await assert.rejects(backend.read(), { code: 'stalled' });
    await backend.prepare(track('B')); assert.equal(opened(), 2);
  }
});

test('pub figée : reprendre le même morceau rouvre le lecteur avant de lancer le son', async () => {
  const { backend, say, pass, opened } = game();
  await backend.start(track('A'), 0);
  say({ playingURI: 'spotify:ad:x', duration: 30000, position: 2000 });
  pass(90000);
  await backend.start(track('A'), 0);
  assert.equal(opened(), 2);
});
