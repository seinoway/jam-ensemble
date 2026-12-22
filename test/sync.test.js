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
