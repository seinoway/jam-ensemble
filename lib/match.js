// Retrouver le même enregistrement d'un catalogue à l'autre.

const VERSION_TAGS = [
  ['live', /\b(live|en concert|unplugged)\b/],
  ['remix', /\b(remix|rmx|mix|rework|bootleg)\b/],
  ['acoustic', /\b(acoustic|acoustique|piano version)\b/],
  ['instrumental', /\b(instrumental|instrumentale)\b/],
  ['karaoke', /\b(karaoke|tribute|made famous|originally performed|cover)\b/],
  ['sped', /\b(sped up|speed up|nightcore)\b/],
  ['slowed', /\b(slowed|reverb)\b/],
  ['demo', /\bdemo\b/],
];

// Les accents ne s'enlèvent qu'en latin et en grec : en japonais ou en coréen, les mêmes
// signes changent le mot (« ド » deviendrait « ト »).
export const fold = (s = '') =>
  s.normalize('NFD').replace(/([\p{Script=Latin}\p{Script=Greek}])\p{M}+/gu, '$1').normalize('NFC').toLowerCase().replace(/[’‘`]/g, "'").replace(/&/g, ' and ');

const words = (s) => fold(s).replace(/'/g, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

// « Titre (feat. X) - Remastered 2011 » -> « titre »
export function coreTitle(title) {
  const base = fold(title)
    .replace(/[([](?:[^)\]]*)[)\]]/g, ' ')
    .replace(/\s[-–—]\s.*$/, ' ')
    .replace(/\s(feat|ft|featuring)\.?\s.*$/, ' ');
  return words(base) || words(title);
}

export function versionTags(title) {
  // Uniquement ce qui suit le titre : « Live Forever » n'est pas un live.
  const f = fold(title);
  const extra = [...f.matchAll(/[([]([^)\]]*)[)\]]/g)].map((m) => m[1]);
  const dash = f.match(/\s[-–—]\s(.*)$/);
  if (dash) extra.push(dash[1]);
  // « Original Mix » désigne la version d'origine, pas un remix.
  const text = extra.join(' ').replace(/\boriginal mix\b/g, ' ');
  return VERSION_TAGS.filter(([, re]) => re.test(text)).map(([tag]) => tag);
}

// Mentions entre parenthèses ou après un tiret qui changent peut-être le morceau
// (« Drumless Edition »), une fois retirés invités, remasters et mentions d'album.
function oddExtras(title) {
  const f = fold(title);
  const extra = [...f.matchAll(/[([]([^)\]]*)[)\]]/g)].map((m) => m[1]);
  const dash = f.match(/\s[-–—]\s(.*)$/);
  if (dash) extra.push(dash[1]);
  return extra.map(words).filter((x) => x && !/^(feat|ft|with|avec)\b|remaster|\b(album|original|single|radio|bonus|explicit)\b/.test(x));
}

const artistNames = (s) =>
  fold(s).split(/\s*(?:,|;|\/|\bfeat\.?|\bft\.?|\band\b|\bet\b|\bx\b)\s*/).map(words).filter(Boolean);

// Invités nommés dans le titre : « Titre (feat. X & Y) ».
const guests = (title) => artistNames(/\b(?:feat|ft|featuring)\b\.?\s+([^)\]]+)/.exec(fold(title))?.[1] ?? '');

function artistScore({ artist: a, title: ta }, { artist: b, title: tb }) {
  const A = artistNames(a);
  const B = artistNames(b);
  if (!A.length || !B.length) return 0;
  if (words(a) === words(b)) return 1;
  if (A[0] === B[0]) return 1;
  if (A.some((x) => B.includes(x))) return 0.8;
  const wa = words(a);
  const wb = words(b);
  if (wa.includes(wb) || wb.includes(wa)) return 0.6;
  // Un collectif d'un côté, ses membres cités dans le titre ou comme artistes de l'autre.
  return A.some((x) => guests(tb).includes(x)) || B.some((x) => guests(ta).includes(x)) ? 0.6 : 0;
}

function titleScore(a, b) {
  const x = coreTitle(a);
  const y = coreTitle(b);
  if (x === y) return 1;
  const X = new Set(x.split(' '));
  const Y = new Set(y.split(' '));
  const common = [...X].filter((w) => Y.has(w)).length;
  return common / Math.max(X.size, Y.size);
}

// 0 = rien à voir, 1 = même enregistrement
export function score(wanted, candidate) {
  if (wanted.isrc && candidate.isrc && wanted.isrc === candidate.isrc) return 1;
  const title = titleScore(wanted.title, candidate.title);
  const artist = artistScore(wanted, candidate);
  if (title < 0.6) return 0;
  const sameAlbum = Boolean(wanted.album && candidate.album && coreTitle(wanted.album) === coreTitle(candidate.album));
  // Les collectifs sont crédités différemment (« JUL, SCH… » / « 13 Organisé ») :
  // sans artiste commun, il faut le même titre, le même album et la même durée.
  if (artist === 0) return title === 1 && sameAlbum && Math.abs(wanted.durationMs - candidate.durationMs) <= 2000 ? 0.75 : 0;

  let s = 0.5 * title + 0.3 * artist;
  const gap = Math.abs(wanted.durationMs - candidate.durationMs) / 1000;
  s += gap <= 2 ? 0.2 : gap <= 5 ? 0.12 : gap <= 10 ? 0 : -0.35;

  const a = versionTags(wanted.title);
  const b = versionTags(candidate.title);
  if (a.length !== b.length || a.some((t) => !b.includes(t))) s -= 0.4;
  if (sameAlbum) s += 0.03;
  if (/\b(feat|ft)\b/.test(fold(wanted.title)) !== /\b(feat|ft)\b/.test(fold(candidate.title))) s -= 0.01;
  if (oddExtras(wanted.title).sort().join('|') !== oddExtras(candidate.title).sort().join('|')) s -= 0.12;
  if (wanted.explicit !== undefined && wanted.explicit !== candidate.explicit) s -= 0.04;
  return Math.max(0, Math.min(0.99, s));
}

export function bestMatch(wanted, candidates, threshold = 0.7) {
  let best = null;
  let top = threshold;
  for (const c of candidates) {
    const s = score(wanted, c);
    if (s >= top && (!best || s > top)) { best = c; top = s; }
  }
  return best;
}

// Un titre sorti en single puis sur un album apparaît deux fois dans les catalogues : on
// garde le premier. Les versions explicite et censurée restent toutes les deux.
export function withoutRepeats(tracks) {
  const name = (s) => words(s) || fold(s);
  const same = (a, b) => Boolean(a.explicit) === Boolean(b.explicit) && ((a.isrc && a.isrc === b.isrc)
    || (name(a.title) === name(b.title) && name(a.artist) === name(b.artist) && Math.abs(a.durationMs - b.durationMs) <= 2000));
  const kept = [];
  for (const t of tracks) if (!kept.some((k) => same(k, t))) kept.push(t);
  return kept;
}

export const searchText = (t) => `${coreTitle(t.title)} ${artistNames(t.artist)[0] ?? ''}`.trim();
// Deuxième essai, quand l'artiste n'est pas crédité pareil des deux côtés.
export const searchTitle = (t) => words(fold(t.title).replace(/[([]\s*(feat|ft|featuring|with)\b[^)\]]*[)\]]/g, ' ')) || t.title;
