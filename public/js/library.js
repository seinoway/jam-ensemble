// Lit la bibliothèque de la personne : la sienne, jamais celle d'un autre.
// Spotify passe par le serveur (qui détient l'autorisation) ; Apple Music reste
// dans ce navigateur, seul le titre ajouté est envoyé au jam.

export const LIBRARY_VERSION = [1, 3]; // première extension qui sait lire la bibliothèque
const PAGE = 50;

export function extensionTooOld() {
  const [a, b] = (document.documentElement.dataset.jamExtension ?? '0.0').split('.').map(Number);
  return a < LIBRARY_VERSION[0] || (a === LIBRARY_VERSION[0] && b < LIBRARY_VERSION[1]);
}

// --- Par le serveur : Spotify, et les albums du catalogue public d'Apple ---

export async function serverLibrary(room, kind, id = '', offset = 0) {
  const res = await fetch(`/api/library?${new URLSearchParams({ room, kind, id, offset })}`);
  const body = await res.json();
  if (!res.ok) throw Object.assign(new Error(body.error), { code: body.code });
  return body;
}

// --- Apple Music ---

const picture = (a) => a?.url?.replace('{w}', '200').replace('{h}', '200').replace('{f}', 'jpg').replace('{c}', '') ?? null;

function appleSong(x) {
  const a = x?.attributes ?? {};
  if (a.playParams?.kind === 'musicVideo') return null; // clip glissé dans un album
  const id = String(a.playParams?.catalogId ?? a.playParams?.id ?? x?.id ?? '');
  // Sans numéro de catalogue (fichier importé), personne d'autre ne peut l'écouter.
  if (!/^\d+$/.test(id) || !a.name || !a.durationInMillis) return null;
  return { title: a.name, artist: a.artistName, durationMs: a.durationInMillis, artwork: picture(a.artwork), song: { id, attributes: a } };
}

function unique(tracks) {
  const seen = new Set();
  return tracks.filter((t) => t && !seen.has(t.song.id) && seen.add(t.song.id));
}

// Albums du catalogue, cherchés par ce navigateur. null : il ne sait pas le faire
// (extension d'avant la 1.6, onglet fermé…).
export async function appleAlbums(command, q) {
  const r = await command('catalog', { albums: q });
  if (!Array.isArray(r?.albums)) return null;
  return r.albums.filter((x) => /^\d+$/.test(x.id) && x.attributes?.trackCount > 1).map(({ id, attributes: a }) => ({
    id, name: a.name, artist: a.artistName, year: a.releaseDate?.slice(0, 4) ?? null, count: a.trackCount, artwork: picture(a.artwork),
  }));
}

export async function appleLibrary(command, kind, id = '', offset = 0) {
  const call = async (cmd, args) => {
    const r = await command(cmd, args);
    if (r?.error === 'signed-out') throw new Error('Connecte-toi à ton compte dans l’onglet Apple Music, puis réessaie.');
    if (r?.error === 'no-tab') throw new Error('Ouvre Apple Music dans un onglet, puis réessaie.');
    if (r?.error) throw new Error('Apple Music n’a pas répondu, réessaie.');
    return r;
  };
  if (kind === 'current') {
    const { item } = await call('current');
    return { tracks: unique([appleSong(item)]), next: null };
  }
  const [path, params] = {
    recent: ['/v1/me/recent/played/tracks', { limit: 30 }],
    songs: ['/v1/me/library/songs', { limit: PAGE, offset, sort: '-dateAdded' }],
    playlists: ['/v1/me/library/playlists', { limit: PAGE, offset }],
    playlist: [`/v1/me/library/playlists/${id}/tracks`, { limit: PAGE, offset }],
    album: [`/v1/catalog/{{storefrontId}}/albums/${id}/tracks`, { limit: PAGE, offset }],
  }[kind];
  const { body } = await call('library', { path, params }).catch((e) => {
    if (!params.sort) throw e;
    return call('library', { path, params: { limit: PAGE, offset } }); // tri refusé : ordre d'Apple
  });
  const items = body?.data ?? [];
  const next = kind !== 'recent' && body?.next && items.length ? offset + items.length : null;
  if (kind === 'playlists') {
    return { lists: items.map((x) => ({ id: x.id, name: x.attributes?.name ?? 'Playlist', artwork: picture(x.attributes?.artwork) })), next };
  }
  // Album pas encore sorti en entier : les titres à venir n'ont pas de lecture possible.
  const playable = kind === 'album' ? items.filter((x) => x.attributes?.playParams) : items;
  return { tracks: unique(playable.map(appleSong)), next };
}

// Version courte d'un titre, pour envoyer une playlist sans dépasser la taille permise.
export function shortAppleSong({ id, attributes: a }) {
  const cut = (v) => (typeof v === 'string' ? v.slice(0, 200) : undefined);
  const art = picture(a.artwork);
  return { id, attributes: {
    name: cut(a.name), artistName: cut(a.artistName), albumName: cut(a.albumName), durationInMillis: a.durationInMillis,
    contentRating: a.contentRating, isrc: a.isrc, artwork: { url: art?.length < 400 ? art : undefined },
  } };
}

// Fiche complète du catalogue (avec le code ISRC), pour retrouver le même titre sur Spotify.
export async function fullAppleSong(command, song) {
  const r = await command('library', { path: `/v1/catalog/{{storefrontId}}/songs/${song.id}`, params: {} });
  const { id, attributes: a } = r?.body?.data?.[0] ?? song;
  return { id, attributes: {
    name: a.name, artistName: a.artistName, albumName: a.albumName, durationInMillis: a.durationInMillis,
    contentRating: a.contentRating, isrc: a.isrc, url: a.url, artwork: { url: a.artwork?.url },
  } };
}
