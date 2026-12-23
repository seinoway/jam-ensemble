import test from 'node:test';
import assert from 'node:assert/strict';
import { SyncDriver, SyncError } from '../extension/sync-driver.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Lecteur simulé : chaque ordre met `latency` ms à prendre effet.
class FakePlayer {
  constructor(latency) { this.latency = latency; this.calls = []; this.state = null; this.fail = null; }
  pos() { return this.state.playing ? this.state.pos + Date.now() - this.state.at : this.state.pos; }
  async start(track, pos) {
    this.calls.push('start');
    if (this.fail) throw this.fail;
    await wait(this.latency);
    this.state = { id: track.id, pos, at: Date.now(), playing: true };
  }
  async pause() { this.calls.push('pause'); if (this.state) this.state = { ...this.state, pos: this.pos(), playing: false }; }
  async seek(pos) { this.calls.push('seek'); await wait(this.latency); this.state = { ...this.state, pos, at: Date.now() }; }
  async read() {
    return { active: true, playing: Boolean(this.state?.playing), sameTrack: this.state?.id === this.want, positionMs: this.state ? this.pos() : 0, at: Date.now() };
  }
}
function setup(latency, opts = {}) {
  const player = new FakePlayer(latency);
  player.want = '1';
  const seen = [];
  const driver = new SyncDriver({ service: 'x', backend: player, onStatus: (s) => seen.push(s), toleranceMs: 60, settleMs: 80, pollMs: 80, retryMs: 60, latencyMs: 100, ...opts });
  return { player, driver, seen, last: () => seen.at(-1) };
}
const target = (over = {}) => ({ track: { id: '1', durationMs: 60000, x: {} }, playing: true, startedAt: Date.now() + 200, position: 0, ...over });

test('un lecteur lent finit calé et la latence est apprise', async () => {
  const { player, driver, last } = setup(600);
  const t = target(); driver.setTarget(t);
  await wait(3200);
  assert.equal(last().status, 'ok');
  assert.ok(Math.abs(player.pos() - (Date.now() - t.startedAt)) < 80, `écart ${player.pos() - (Date.now() - t.startedAt)}`);
  assert.ok(driver.startLatency > 300);
  await driver.stop();
  assert.equal(player.state.playing, false);
});
test('deux lecteurs de latences différentes jouent ensemble', async () => {
  const a = setup(50); const b = setup(500);
  const t = target(); a.driver.setTarget(t); b.driver.setTarget(t);
  await wait(3000);
  assert.ok(Math.abs(a.player.pos() - b.player.pos()) < 120);
  await a.driver.stop(); await b.driver.stop();
});
test('pause personnelle : on laisse la personne tranquille jusqu’à « rejoindre »', async () => {
  const { player, driver, last } = setup(20);
  const t = target(); driver.setTarget(t); await wait(500);
  await player.pause(); player.calls.length = 0;
  await wait(1100);
  assert.equal(last().status, 'detached');
  driver.setTarget(target({ track: { id: '2', durationMs: 60000, x: {} } }));
  await wait(300); assert.deepEqual(player.calls, []);
  player.want = '2'; driver.rejoin(); await wait(400);
  assert.equal(last().status, 'ok');
  await driver.stop();
});
test('réessaie tout seul quand l’appareil apparaît', async () => {
  const { player, driver, last } = setup(20);
  player.fail = new SyncError('no-device', 'x');
  driver.setTarget(target()); await wait(350);
  assert.equal(last().status, 'no-device');
  player.fail = null; await wait(400);
  assert.equal(last().status, 'ok');
  await driver.stop();
});
test('pub : on attend sans rien commander, puis on se recale', async () => {
  const { player, driver, last } = setup(20);
  const t = target(); driver.setTarget(t); await wait(500);
  const read = player.read.bind(player);
  player.read = async () => ({ held: 'ad', at: Date.now() });
  player.state = { ...player.state, pos: player.pos(), playing: false }; player.calls.length = 0;
  await wait(1000);
  assert.equal(last().status, 'ad'); assert.deepEqual(player.calls, []);
  player.read = read; await wait(1300); // le titre attend, en pause : il est relancé
  assert.equal(last().status, 'ok');
  assert.ok(Math.abs(player.pos() - (Date.now() - t.startedAt)) < 100);
  assert.equal(driver.detached, false);
  await driver.stop();
});
test('même cible répétée : aucun redémarrage ; titre absent : silence', async () => {
  const { player, driver, last } = setup(20);
  const t = target(); driver.setTarget(t); await wait(500);
  driver.setTarget({ ...t, rev: 9 }); await wait(150);
  assert.equal(player.calls.filter((c) => c === 'start').length, 1);
  driver.setTarget(target({ track: { id: '2', durationMs: 60000 } })); await wait(50);
  assert.equal(last().status, 'unavailable');
  assert.equal(player.calls.at(-1), 'pause');
});
test('état illisible (limite ou panne) : le titre n’est jamais relancé', async () => {
  for (const error of [Object.assign(new SyncError('busy', 'x'), { retryMs: 70 }), new Error('panne'), new DOMException('trop long', 'TimeoutError')]) {
    const { player, driver, last } = setup(20);
    const read = player.read.bind(player);
    const t = target(); driver.setTarget(t); await wait(500);
    player.read = async () => { throw error; }; await wait(600);
    assert.deepEqual(player.calls.filter((c) => c === 'start'), ['start']);
    player.read = read; await wait(250);
    assert.equal(last().status, 'ok');
    await driver.stop();
  }
});
test('départ en erreur mais titre bien lancé : pas de second départ', async () => {
  const { player, driver, last } = setup(20);
  const start = player.start.bind(player);
  player.start = async (...a) => { await start(...a); throw new Error('trop long'); };
  driver.setTarget(target()); await wait(700);
  assert.deepEqual(player.calls.filter((c) => c === 'start'), ['start']);
  assert.equal(last().status, 'ok');
  await driver.stop();
});
test('lecteur qui repart de zéro à chaque saut : on n’insiste pas', async () => {
  const { player, driver } = setup(20);
  player.start = async (track) => { player.calls.push('start'); player.state = { id: track.id, pos: 0, at: Date.now(), playing: true }; };
  player.seek = async () => { player.calls.push('seek'); player.state = { ...player.state, pos: 0, at: Date.now() }; };
  driver.setTarget(target({ startedAt: Date.now() - 20000 })); await wait(1500);
  assert.equal(player.calls.filter((c) => c === 'seek').length, 2);
  await driver.stop();
});
test('pause refusée un instant : redemandée', async () => {
  const { player, driver } = setup(20);
  const t = target(); driver.setTarget(t); await wait(400);
  const pause = player.pause.bind(player); let n = 0;
  player.pause = async () => { if (n++ < 2) throw new SyncError('busy', 'x'); return pause(); };
  driver.setTarget({ ...t, playing: false, position: 100 }); await wait(300);
  assert.equal(player.state.playing, false);
});
test('après une mise en veille, le titre repart au bon endroit sans passer pour une pause voulue', async () => {
  const { player, driver, seen, last } = setup(20, { sleptMs: 200 });
  const t = target(); driver.setTarget(t); await wait(500);
  assert.equal(last().status, 'ok');
  await player.pause(); player.calls.length = 0;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); // tout est figé
  await wait(500);
  assert.equal(player.calls[0], 'start');
  assert.ok(!seen.some((s) => s.status === 'detached'));
  assert.equal(last().status, 'ok');
  assert.ok(Math.abs(player.pos() - (Date.now() - t.startedAt)) < 100);
  await driver.stop();
});

test('réveil confirmé : respecter la pause personnelle et le changement de titre qui suivent', async () => {
  for (const action of ['pause', 'autre titre']) {
    let now = 100000, starts = 0, timer;
    let playing = true, sameTrack = true;
    const backend = {
      async start() { starts++; },
      async pause() {},
      async read() { return { active: true, playing, sameTrack, positionMs: now - 100000, at: now }; },
    };
    const driver = new SyncDriver({ service: 'x', backend, now: () => now, setTimer: (fn, ms) => { timer = { fn, ms }; } });
    const step = async (extra = 0) => {
      now += timer.ms + extra;
      timer.fn();
      await new Promise(setImmediate);
    };
    driver.setTarget(target({ startedAt: now }));
    await new Promise(setImmediate);
    await step();
    await step(6000); // au réveil, la musique est déjà en rythme
    if (action === 'pause') playing = false;
    else sameTrack = false;
    await step(); await step();
    assert.equal(starts, 1, action);
    assert.equal(driver.detached, true);
    await driver.stop();
  }
});
