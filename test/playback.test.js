import test from 'node:test';
import assert from 'node:assert/strict';
import { LEAD_MS, MAX_LIST, Playback, RESUME_LEAD_MS } from '../lib/playback.js';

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
test('playlist : ordre gardé, plafond, et titre choisi à la main en premier', () => {
  const { p } = setup();
  const titles = () => p.queue.map((t) => t.title).join('');
  p.addList(['a', 'b', 'c'].map(track), 'x');
  assert.equal(p.current.title, 'a'); assert.equal(titles(), 'bc');
  p.add(track('1')); p.add(track('2')); assert.equal(titles(), '12bc');
  p.addList([track('d')], 'x'); assert.equal(titles(), '12bcd');
  assert.equal(p.addList(Array.from({ length: 300 }, () => track('z')), 'x').length, MAX_LIST - 5);
  assert.equal(p.addList([track('z')], 'x').length, 0);
  assert.ok(p.add(track('!')), 'il reste de la place à la main'); assert.equal(p.queue[2].title, '!');
  assert.equal(p.clear(), true); assert.equal(p.queue.length, 0); assert.equal(p.current.title, 'a');
});
test('changer l’ordre : devant un titre, à la fin, et sans effet si la file a changé', () => {
  const { p } = setup();
  const titles = () => p.queue.map((t) => t.title).join('');
  const id = (x) => p.queue.find((t) => t.title === x).id;
  p.addList(['0', 'a', 'b', 'c', 'd'].map(track), 'x');
  assert.equal(p.move(id('c'), id('a')), true); assert.equal(titles(), 'cabd');
  assert.equal(p.move(id('c'), null), true); assert.equal(titles(), 'abdc');
  assert.equal(p.move(id('a'), id('d')), true); assert.equal(titles(), 'badc');
  for (const [x, y] of [[id('b'), id('a')], [id('b'), id('b')], [id('b'), 'zz'], ['zz', id('b')], [undefined, null], [id('c'), null]]) assert.equal(p.move(x, y), false);
  assert.equal(titles(), 'badc');
  p.clear(); p.addList(['e', 'f'].map(track), 'x'); p.move(id('f'), id('e'));
  p.add(track('g')); assert.equal(titles(), 'fge', 'ajout à la main après le titre remonté');
});
