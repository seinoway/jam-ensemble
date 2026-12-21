import test from 'node:test';
import assert from 'node:assert/strict';
import { LEAD_MS, Playback, RESUME_LEAD_MS } from '../lib/playback.js';

function setup() {
  let now = 1e6;
  const p = new Playback(() => now);
  return { p, go: (ms) => { now += ms; } };
}
const track = (title) => ({ title, durationMs: 60000 });

test('enchaîne les titres et s’arrête à la fin', () => {
  const { p, go } = setup();
  p.add(track('a')); p.add(track('b'));
  assert.equal(p.current.title, 'a');
  go(LEAD_MS + 59999); assert.equal(p.tick(), false);
  go(1); assert.equal(p.tick(), true);
  assert.equal(p.current.title, 'b');
  go(LEAD_MS + 60000); p.tick();
  assert.equal(p.current, null);
  p.add(track('c')); assert.equal(p.current.title, 'c');
});
test('pause puis reprise gardent la position', () => {
  const { p, go } = setup();
  p.add(track('a')); go(LEAD_MS + 10000);
  p.pause(); go(99999); assert.equal(p.positionAt(), 10000);
  p.resume(); go(RESUME_LEAD_MS); assert.equal(p.positionAt(), 10000);
});
test('deux « suivant » simultanés ne sautent qu’un titre', () => {
  const { p } = setup();
  p.add(track('a')); p.add(track('b')); p.add(track('c'));
  const { id } = p.current;
  assert.equal(p.skip(id), true); assert.equal(p.skip(id), false);
  assert.equal(p.current.title, 'b');
});
