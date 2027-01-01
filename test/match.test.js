import test from 'node:test';
import assert from 'node:assert/strict';
import { bestMatch, coreTitle, score, searchText, versionTags, withoutRepeats } from '../lib/match.js';
import { parseLink } from '../lib/catalog.js';

const t = (title, artist, s, extra) => ({ title, artist, durationMs: s * 1000, ...extra });

test('même titre malgré feat., accents et remaster', () => {
  assert.ok(score(t('Bande organisée (feat. SCH)', 'Jul', 356), t('Bande Organisee', 'JUL, SCH', 357)) > 0.9);
  assert.ok(score(t('Bohemian Rhapsody - Remastered 2011', 'Queen', 354), t('Bohemian Rhapsody', 'Queen', 355)) > 0.9);
  assert.equal(coreTitle('(I Can’t Get No) Satisfaction'), 'satisfaction');
  assert.equal(coreTitle('(Untitled)'), 'untitled');
});
test('écarte live, remix, karaoké et homonymes', () => {
  const w = t('Papaoutai', 'Stromae', 232);
  const good = t('papaoutai', 'Stromae', 232);
  const bad = [t('Papaoutai (Live)', 'Stromae', 234), t('Papaoutai (Remix)', 'Stromae', 232), t('Papaoutai', 'Karaoke Stars', 232)];
  assert.equal(bestMatch(w, [...bad, good]), good);
  assert.equal(bestMatch(w, bad), null);
});
test('« Original Mix » est la version d’origine, pas un remix', () => {
  const original = t('Titre', 'Artiste', 200);
  assert.equal(bestMatch(t('Titre (Original Mix)', 'Artiste', 200), [original]), original);
  assert.equal(bestMatch(t('Titre - Original Mix', 'Artiste', 200), [t('Titre (Extended Mix)', 'Artiste', 200)]), null);
  assert.deepEqual(versionTags('Titre (X Remix) [Original Mix]'), ['remix']);
});
test('« Live Forever » n’est pas pris pour un live', () => {
  assert.deepEqual(versionTags('Live Forever'), []);
  assert.deepEqual(versionTags('Live Forever - Live at Wembley'), ['live']);
});
test('ISRC identique = certitude', () => {
  assert.equal(score(t('A', 'x', 10, { isrc: 'FR1' }), t('Z', 'y', 99, { isrc: 'FR1' })), 1);
});
test('liens collés', () => {
  assert.deepEqual(parseLink('https://open.spotify.com/intl-fr/track/4cOdK2wGLETKBW3PvgPWqT?si=x'), { service: 'spotify', id: '4cOdK2wGLETKBW3PvgPWqT' });
  assert.deepEqual(parseLink('https://music.apple.com/fr/album/abc/1440650428?i=1440650711'), { service: 'apple', id: '1440650711' });
  assert.deepEqual(parseLink('https://music.apple.com/fr/song/abc/1440650711'), { service: 'apple', id: '1440650711' });
  assert.equal(parseLink('daft punk'), null);
});
test('collectif crédité autrement : accepté seulement avec même album et durée', () => {
  const w = t('Bande organisée', 'Jul, SCH, Naps', 356, { album: '13 Organisé' });
  assert.ok(score(w, t('Bande organisée', '13 Organisé', 356, { album: '13 Organisé' })) >= 0.7);
  assert.equal(score(w, t('Bande Organisée', 'Sebastien Lewis', 356, { album: 'Single' })), 0);
});
test('les écritures non latines sont cherchées telles quelles', () => {
  assert.equal(searchText(t('アイドル', 'YOASOBI', 213)), 'アイドル yoasobi');
  assert.equal(searchText(t('봄날', '방탄소년단', 274)), '봄날 방탄소년단'.normalize('NFC'));
  assert.equal(searchText(t('Élégie', 'Angèle', 200)), 'elegie angele');
  assert.ok(score(t('ハハ', 'A', 200), t('パパ', 'A', 200)) < 0.7, 'deux mots différents');
});
test('artiste crédité dans le titre chez l’un, comme artiste chez l’autre', () => {
  const w = t('Bande organisée', 'Jul, SCH, Naps', 356);
  assert.ok(score(w, t('Bande organisée (feat. SCH, Kofs, JUL, Naps & Houari)', '13 Organisé', 356)) >= 0.7);
  assert.equal(bestMatch(w, [t('Bande organisée (Remix) [feat. Autre]', 'X', 356), t('Bande organisée (feat. Autre)', 'X', 356)]), null);
});
test('recherche : un titre sorti en single et sur un album n’apparaît qu’une fois', () => {
  const s = (title, artist, seconds, more) => ({ title, artist, durationMs: seconds * 1000, explicit: false, ...more });
  const single = s('swordsman', 'Night Tapes', 208, { isrc: 'A' });
  const others = [
    s('swordsman', 'Night Tapes', 208, { explicit: true }), s('swordsman (Live)', 'Night Tapes', 208),
    s('swordsman', 'Night Tapes', 250), s('swordsman', 'Autre', 208), s('Autre titre', 'Night Tapes', 208),
  ];
  const repeats = [s('Swordsman', 'Night Tapes', 209, { isrc: 'B' }), s('swordsman - Bonus', 'Night Tapes', 208, { isrc: 'A' })];
  assert.deepEqual(withoutRepeats([single, ...repeats, ...others]), [single, ...others]);
});
test('préfère l’original à une édition spéciale', () => {
  const w = t('Get Lucky (feat. Pharrell Williams and Nile Rodgers)', 'Daft Punk', 369);
  const good = t('Get Lucky', 'Daft Punk', 369);
  assert.equal(bestMatch(w, [t('Get Lucky (Drumless Edition) [feat. Pharrell Williams and Nile Rodgers]', 'Daft Punk', 369), good]), good);
});
