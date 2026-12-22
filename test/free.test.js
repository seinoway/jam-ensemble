// Lecteur officiel de Spotify simulé, d'après les événements relevés sur le vrai.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Dans la page, tout est servi sous /js/ : ici le moteur vient du dossier de l'extension.
registerHooks({ resolve: (id, ctx, next) => next(id === './sync-driver.js' && ctx.parentURL?.includes('/public/js/') ? new URL('../extension/sync-driver.js', import.meta.url).href : id, ctx) });
const { FreeBackend } = await import('../public/js/spotify-free.js');

function setup(hidden = () => false) {
  const calls = []; const on = {}; let time = 1e6;
  const player = { addListener: (n, f) => { on[n] = f; } };
  for (const n of ['play', 'pause', 'resume', 'seek', 'loadUri', 'destroy']) player[n] = (x) => { calls.push(x === undefined ? n : `${n} ${x}`); if (n === 'loadUri') setTimeout(() => on.ready()); };
  const box = { replaceChildren() {} }; const slot = { parentNode: { querySelector: () => null } };
  const api = { createController: (el, o, cb) => { calls.push(`create ${o.uri}`); cb(player); setTimeout(() => on.ready()); } };
  const backend = new FreeBackend(box, () => 0, { load: async () => ({ api, slot }), now: () => time, hidden });
  const say = (data) => on.playback_update({ data: { isPaused: false, isBuffering: false, ...data } });
  return { backend, calls, say, pass: (ms) => { time += ms; } };
}
const track = (n) => ({ durationMs: 200000, spotify: { uri: `spotify:track:${n}` } });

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
test('lecteur sans nouvelles depuis longtemps : rouvert', async () => {
  const { backend, calls, say, pass } = setup();
  await backend.prepare(track('A')); await backend.start(track('A'), 0);
  say({ playingURI: 'spotify:track:A', duration: 200000, position: 4000 });
  pass(61000); await assert.rejects(backend.read(), { code: 'stalled' });
  await backend.prepare(track('A'));
  assert.deepEqual(calls, ['create spotify:track:A', 'play', 'destroy', 'create spotify:track:A']);
});
test('page cachée : le titre suivant attend, sans passer pour un son bloqué', async () => {
  let hidden = false;
  const { backend, say, pass } = setup(() => hidden);
  await backend.prepare(track('A')); await backend.start(track('A'), 0);
  say({ playingURI: 'spotify:track:A', duration: 200000, position: 4000 });
  hidden = true; pass(500); assert.equal((await backend.read()).held, undefined, 'le titre en cours continue');
  await backend.prepare(track('B')); await backend.start(track('B'), 0);
  pass(30000); assert.equal((await backend.read()).held, 'hidden');
  hidden = false; say({ playingURI: 'spotify:track:B', duration: 200000, position: 900 });
  assert.equal((await backend.read()).playing, true);
});
