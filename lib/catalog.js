// Recherche dans les deux catalogues, dans un format commun.
import { createPrivateKey, sign } from 'node:crypto';
import { bestMatch, searchText, searchTitle } from './match.js';

const ITUNES = process.env.ITUNES_URL ?? 'https://itunes.apple.com';
const APPLE_API = process.env.APPLE_API_URL ?? 'https://api.music.apple.com/v1';
const STOREFRONT = (process.env.APPLE_STOREFRONT ?? 'fr').toLowerCase();

// --- Apple : jeton développeur (facultatif) ---

export const appleKeysReady = () =>
  Boolean(process.env.APPLE_TEAM_ID && process.env.APPLE_KEY_ID && process.env.APPLE_PRIVATE_KEY);

const TOKEN_TTL_S = 12 * 3600;
const tokenCache = new Map();

export function appleToken(origin) {
  const now = Math.floor(Date.now() / 1000);
  const cached = tokenCache.get(origin);
  if (cached && cached.exp > now + 3600) return cached.token;
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const exp = now + TOKEN_TTL_S;
  const data = `${enc({ alg: 'ES256', kid: process.env.APPLE_KEY_ID.trim() })}.${enc({
    iss: process.env.APPLE_TEAM_ID.trim(), iat: now, exp, ...(origin && { origin: [origin] }),
  })}`;
  const key = createPrivateKey(process.env.APPLE_PRIVATE_KEY.replace(/\\n/g, '\n'));
  const token = `${data}.${sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
  tokenCache.set(origin, { token, exp });
  return token;
}

// Code `busy` : il faut patienter, ce qui ne veut pas dire « titre introuvable ».
const SLOW_DOWN_MS = 60e3;
let blockedUntil = 0;
const busy = () => Object.assign(new Error('Le catalogue Apple demande de ralentir, réessaie dans une minute.'), { code: 'busy' });

async function getJson(url, headers) {
  if (Date.now() < blockedUntil) throw busy();
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  if (res.status === 403 || res.status === 429) {
    blockedUntil = Date.now() + SLOW_DOWN_MS;
    throw busy();
  }
  if (!res.ok) throw new Error(`Le catalogue Apple ne répond pas (${res.status}).`);
  return res.json();
}

const fromItunes = (r) => ({
  key: `am:${r.trackId}`,
  title: r.trackName,
  artist: r.artistName,
  album: r.collectionName ?? '',
  durationMs: r.trackTimeMillis,
  explicit: r.trackExplicitness === 'explicit',
  artwork: r.artworkUrl100?.replace('100x100', '400x400') ?? null,
  apple: { id: String(r.trackId), url: r.trackViewUrl },
});

const fromAppleMusic = ({ id, attributes: a }) => ({
  key: `am:${id}`,
  title: a.name,
  artist: a.artistName,
  album: a.albumName ?? '',
  durationMs: a.durationInMillis,
  explicit: a.contentRating === 'explicit',
  isrc: a.isrc?.toUpperCase(),
  artwork: a.artwork?.url?.replace('{w}', '400').replace('{h}', '400') ?? null,
  apple: { id, url: a.url },
});

const appleGet = (path) => getJson(`${APPLE_API}/catalog/${STOREFRONT}${path}`, { authorization: `Bearer ${appleToken()}` });
const itunesGet = (path, params) =>
  getJson(`${ITUNES}${path}?${new URLSearchParams({ country: STOREFRONT, entity: 'song', ...params })}`);
const songs = (d) => (d.results ?? []).filter((r) => r.kind === 'song' && r.trackTimeMillis && r.isStreamable !== false).map(fromItunes);

// `remote` : interroge le catalogue par le navigateur d'une personne connectée à
// Apple Music. Le catalogue public iTunes, en secours, ignore certains titres
// disponibles seulement en streaming.
const text = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
export function checked(songsFromBrowser, max = 25) {
  return (Array.isArray(songsFromBrowser) ? songsFromBrowser : []).slice(0, max).flatMap((x) => {
    const a = x?.attributes ?? {};
    const duration = Number(a.durationInMillis);
    if (!/^\d{1,20}$/.test(x?.id) || !text(a.name) || !(duration > 0 && duration < 6 * 3600e3)) return [];
    const https = (u) => (/^https:\/\/[\w.-]+\.(apple|mzstatic)\.com\//.test(u) ? text(u, 500) : undefined);
    return [fromAppleMusic({ id: x.id, attributes: {
      name: text(a.name), artistName: text(a.artistName), albumName: text(a.albumName), durationInMillis: duration,
      contentRating: text(a.contentRating), isrc: text(a.isrc, 20) || undefined, url: https(a.url), artwork: { url: https(a.artwork?.url) },
    } })];
  });
}

// `trouble.failed` : ce navigateur n'a pas répondu, on ne sait donc pas si le titre existe.
async function askRemote(remote, query, trouble = {}) {
  if (!remote || trouble.failed) return [];
  try {
    return checked(await remote(query));
  } catch {
    trouble.failed = true;
    return [];
  }
}

export async function searchApple(q, limit = 12, remote = null, trouble = {}) {
  if (appleKeysReady()) {
    const d = await appleGet(`/search?${new URLSearchParams({ types: 'songs', term: q, limit })}`);
    return (d.results?.songs?.data ?? []).filter((s) => s.attributes.durationInMillis).map(fromAppleMusic);
  }
  const found = await askRemote(remote, { term: q }, trouble);
  if (found.length) return found.slice(0, limit);
  return songs(await itunesGet('/search', { media: 'music', term: q, limit }));
}

// Albums du catalogue public : secours quand le navigateur ne peut pas répondre.
// Un « album » d'un seul titre ferait doublon avec le titre lui-même.
const LIST_PAGE = 50;
export async function itunesAlbums(q) {
  const d = await itunesGet('/search', { media: 'music', entity: 'album', term: q, limit: 10 });
  return (d.results ?? []).filter((r) => r.collectionId && r.trackCount > 1).map((r) => ({
    id: String(r.collectionId), name: r.collectionName, artist: r.artistName, year: r.releaseDate?.slice(0, 4) ?? null,
    count: r.trackCount, artwork: r.artworkUrl100?.replace('100x100', '400x400') ?? null,
  }));
}
export async function itunesAlbum(id, offset = 0) {
  const all = songs(await itunesGet('/lookup', { id, limit: 200 }));
  return { tracks: all.slice(offset, offset + LIST_PAGE), next: all.length > offset + LIST_PAGE ? offset + LIST_PAGE : null };
}

async function appleById(id) {
  if (appleKeysReady()) return fromAppleMusic((await appleGet(`/songs/${id}`)).data[0]);
  return songs(await itunesGet('/lookup', { id }))[0] ?? null;
}

// --- Spotify : avec le compte d'un des amis connectés ---

const fromSpotify = (t) => ({
  key: t.uri,
  title: t.name,
  artist: t.artists.map((a) => a.name).join(', '),
  album: t.album?.name ?? '',
  durationMs: t.duration_ms,
  explicit: Boolean(t.explicit),
  isrc: t.external_ids?.isrc?.toUpperCase(),
  artwork: t.album?.images?.[0]?.url ?? null,
  spotify: { uri: t.uri, title: t.name, url: t.external_urls?.spotify, artist: t.artists[0]?.name, durationMs: t.duration_ms },
});

// 10 résultats : maximum autorisé aux apps Spotify en mode développement.
export async function searchSpotify(account, q) {
  const d = await account.request('GET', `/search?${new URLSearchParams({ type: 'track', limit: 10, q })}`);
  return (d?.tracks?.items ?? []).filter(Boolean).map(fromSpotify);
}

// Titres et albums en une seule demande.
export async function searchSpotifyAll(account, q) {
  const d = await account.request('GET', `/search?${new URLSearchParams({ type: 'track,album', limit: 10, q })}`);
  return {
    tracks: (d?.tracks?.items ?? []).filter(Boolean).map(fromSpotify),
    albums: (d?.albums?.items ?? []).filter((a) => a?.id && a.total_tracks > 1).map((a) => ({
      id: a.id, name: a.name, artist: (a.artists ?? []).map((x) => x.name).join(', '), year: a.release_date?.slice(0, 4) ?? null,
      count: a.total_tracks, artwork: a.images?.[0]?.url ?? null,
    })),
  };
}

// Bibliothèque du compte `account` : récents, titres aimés, playlists, titre en
// cours. Et les titres d'un album du catalogue.
const PAGE = LIST_PAGE;
export async function spotifyLibrary(account, kind, id, offset) {
  const usable = (list, album = null) => {
    const seen = new Set();
    return list.flatMap((t, i) => {
      if (!t?.uri?.startsWith('spotify:track:') || t.is_local || seen.has(t.uri)) return [];
      seen.add(t.uri);
      const track = fromSpotify(album ? { ...t, album } : t);
      if (album) {
        // Garder le rang d'origine, même si un titre indisponible a été filtré.
        track.spotify.albumUri = `spotify:album:${id}`;
        track.spotify.albumIndex = offset + i;
        // Une autre recherche de ce titre ne doit pas écraser le contexte de l'album.
        track.key = `${track.spotify.albumUri}:${offset + i}:${t.uri}`;
      }
      return [track];
    });
  };
  const page = new URLSearchParams({ limit: PAGE, offset });
  const next = (d) => (d?.next ? offset + PAGE : null);
  if (kind === 'current') {
    const d = await account.request('GET', '/me/player');
    return { tracks: usable([d?.item]), next: null };
  }
  if (kind === 'recent') {
    const d = await account.request('GET', `/me/player/recently-played?limit=${PAGE}`);
    return { tracks: usable((d?.items ?? []).map((x) => x.track)), next: null };
  }
  if (kind === 'songs') {
    const d = await account.request('GET', `/me/tracks?${page}`);
    return { tracks: usable((d?.items ?? []).map((x) => x.track)), next: next(d) };
  }
  if (kind === 'playlists') {
    const d = await account.request('GET', `/me/playlists?${page}`);
    return { lists: (d?.items ?? []).filter(Boolean).map((p) => ({ id: p.id, name: p.name, artwork: p.images?.[0]?.url ?? null })), next: next(d) };
  }
  if (kind === 'playlist' && /^[A-Za-z0-9]{10,40}$/.test(id)) {
    try {
      const d = await account.request('GET', `/playlists/${id}/items?${page}`);
      return { tracks: usable((d?.items ?? []).map((x) => x?.item ?? x?.track)), next: next(d) };
    } catch (e) {
      if (e.http === 403 || e.http === 404) throw new Error('Playlist introuvable ou inaccessible avec ce compte Spotify.');
      throw e;
    }
  }
  if (kind === 'album' && /^[A-Za-z0-9]{22}$/.test(id)) {
    const album = await account.request('GET', `/albums/${id}`);
    const d = offset ? await account.request('GET', `/albums/${id}/tracks?${page}`) : album?.tracks;
    // Dans un album, Spotify ne répète ni le nom ni la pochette sur chaque titre.
    return { tracks: usable(d?.items ?? [], album), next: next(d) };
  }
  throw new Error('Liste inconnue.');
}

// --- Liens collés ---

export function parseLink(text) {
  const sp = text.match(/(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/|spotify:track:)([A-Za-z0-9]{22})/);
  if (sp) return { service: 'spotify', id: sp[1] };
  const am = text.match(/music\.apple\.com\/\S*?(?:[?&]i=|\/song\/(?:[^/\s]+\/)?)(\d+)/);
  if (am) return { service: 'apple', id: am[1] };
  return null;
}

export async function lookup({ service, id }, account) {
  if (service === 'apple') return appleById(id);
  if (!account) throw new Error('Pour lire un lien Spotify, il faut au moins un ami connecté à Spotify dans le jam.');
  return fromSpotify(await account.request('GET', `/tracks/${id}`));
}

// --- Correspondance ---

// Réponse d'un invité du jam : on ne croit ni une durée différente, qui couperait le titre
// pour tout le monde, ni un code ISRC qu'on n'a pas soi-même demandé.
function fromGuest(remote, track) {
  return async (query) => (await remote(query))
    .filter((x) => Math.abs(Number(x?.attributes?.durationInMillis) - track.durationMs) <= 10000)
    .map((x) => ({ ...x, attributes: { ...x.attributes, isrc: track.isrc && x.attributes.isrc === track.isrc ? track.isrc : undefined } }));
}

// Cherche `track` chez Apple avec le navigateur de quelqu'un, du plus sûr au plus large.
async function appleByBrowser(track, remote, trouble) {
  for (const query of [track.isrc && { isrc: track.isrc }, { term: searchText(track) }, { term: searchTitle(track) }]) {
    if (!query) continue;
    const found = bestMatch(track, await askRemote(remote, query, trouble));
    if (found) return found;
  }
  return null;
}

// Complète `track` avec le service manquant. Renvoie true si on a trouvé, false si
// le titre est absent, et lève une erreur si on n'a pas pu le savoir.
// `guest` : navigateur d'un autre membre, interrogé en dernier. Le catalogue public
// d'Apple ignore beaucoup de titres, même très connus.
export async function resolve(track, service, account, remote = null, guest = null) {
  if (track[service]) return true;
  const trouble = { failed: false };
  let found = null;
  if (service === 'apple') {
    if (!track.isrc && track.spotify && account) {
      // Titre venu d'un album Spotify : sa fiche complète donne le code ISRC.
      const full = await account.request('GET', `/tracks/${track.spotify.uri.split(':').at(-1)}`).catch((e) => {
        if (e.code === 'busy') throw e; // on réessaiera, plutôt que de chercher à l'aveugle
      });
      if (full?.external_ids?.isrc) track.isrc = full.external_ids.isrc.toUpperCase();
    }
    if (track.isrc && appleKeysReady()) {
      found = bestMatch(track, ((await appleGet(`/songs?filter[isrc]=${encodeURIComponent(track.isrc)}`)).data ?? [])
        .filter((s) => s.attributes.durationInMillis).map(fromAppleMusic));
    }
    if (remote && !appleKeysReady()) found = await appleByBrowser(track, remote, trouble);
    // Un navigateur qui a répondu connaît tout le catalogue : inutile d'aller plus loin.
    const sure = remote && !trouble.failed && !appleKeysReady();
    let down = null;
    try {
      if (!found && !sure) found = bestMatch(track, await searchApple(searchText(track), 25));
    } catch (e) { down = e; }
    if (!found && guest) found = await appleByBrowser(track, fromGuest(guest, track), trouble);
    if (!found && down) throw down;
  } else {
    if (!account) return false;
    if (!track.isrc && track.apple) {
      // Titre venu d'une playlist : sa fiche du catalogue donne le code ISRC.
      const same = (await askRemote(remote, { term: searchText(track) }, trouble)).find((s) => s.apple.id === track.apple.id);
      if (same?.isrc) track.isrc = same.isrc;
    }
    for (const q of [track.isrc && `isrc:${track.isrc}`, ...new Set([searchText(track), searchTitle(track)])]) {
      if (q) found ??= bestMatch(track, await searchSpotify(account, q));
      if (found) break;
    }
  }
  if (!found) {
    if (trouble.failed) throw new Error('Apple Music n’a pas répondu.');
    return false;
  }
  track[service] = found[service];
  track.isrc ??= found.isrc;
  // La version la plus courte fixe la fin, pour que personne ne déborde.
  track.durationMs = Math.min(track.durationMs, found.durationMs);
  return true;
}
