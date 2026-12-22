// Pilote une instance MusicKit déjà connectée. Exécuté soit dans la page du jam
// (clé développeur), soit dans l'onglet music.apple.com (extension) : la
// fonction est injectée telle quelle, elle ne doit rien utiliser d'extérieur.
export async function appleCommand(cmd, args = {}) {
  const mk = window.MusicKit?.getInstance?.();
  if (!mk) return { error: 'not-ready' };
  if (!mk.isAuthorized && cmd !== 'catalog') return { error: 'signed-out' };

  // Dans MusicKit : 1 chargement, 2 lecture, 3 pause, 6 saut, 8 attente, 9 blocage.
  const BUFFERING = [1, 6, 8, 9];
  const memo = (window.__jam ??= { loaded: null, seenId: null });
  const itemId = () => mk.nowPlayingItem?.id ?? null;
  const timeout = (p, ms, code) =>
    Promise.race([p, new Promise((_, no) => setTimeout(() => no(Object.assign(new Error(code), { code })), ms))]);

  // Relit le réglage du compte chez Apple : le lecteur se met alors à jour lui-même.
  // On ne force jamais la valeur, un vrai contrôle parental reste respecté.
  const readAccount = () => timeout(mk.me(), 10000, 'timeout').then((r) => r?.info ?? null, () => null);
  const blocked = () => Boolean(mk.restrictedEnabled && mk.queue?.isEmpty);

  const load = async (id) => {
    if (memo.loaded === id && (!memo.seenId || memo.seenId === itemId())) return;
    if (mk.playbackState === 2) await mk.pause();
    try { mk.autoplayEnabled = false; mk.repeatMode = 0; } catch { /* selon la version */ }
    memo.loaded = null;
    const queue = () => timeout(mk.setQueue({ song: id, startPlaying: false }), 10000, 'timeout');
    await queue();
    // Contrôle parental du compte : Apple retire le titre explicite de la file, sans erreur.
    if (blocked() && Date.now() - (memo.readAt ?? 0) > 30000) {
      memo.readAt = Date.now();
      await readAccount();
      if (!mk.restrictedEnabled) await queue();
    }
    if (blocked()) throw Object.assign(new Error('restricted'), { code: 'restricted' });
    memo.loaded = id;
    memo.seenId = null;
  };

  try {
    if (cmd === 'check') {
      const before = mk.restrictedEnabled === true;
      const since = performance.now();
      const info = await readAccount();
      const call = performance.getEntriesByType('resource').filter((e) => e.startTime >= since && e.name.includes('/account/web/info')).at(-1);
      return {
        before, restricted: mk.restrictedEnabled === true, read: Boolean(info), http: call?.responseStatus || null,
        account: info?.parentalControlsData?.musicParentalControlsEnabled ?? null, child: info ? info.isU13 === true : null,
        country: mk.storefrontCountryCode ?? mk.storefrontId ?? null, lastError: memo.lastError ?? null,
      };
    }
    if (cmd === 'prepare') await load(args.id);
    if (cmd === 'start') {
      await load(args.id);
      // Sans geste de l'utilisateur dans l'onglet, le navigateur bloque le son.
      await timeout(Promise.resolve(mk.play()), 8000, 'gesture');
      memo.seenId = itemId();
      memo.lastError = null;
      const pos = args.positionMs + (Date.now() - args.at);
      if (args.positionMs > 300) await mk.seekToTime(pos / 1000);
    }
    // Recherche dans le catalogue complet, avec la session Apple Music ouverte.
    if (cmd === 'catalog') {
      const path = '/v1/catalog/{{storefrontId}}';
      if (args.albums) {
        const found = await timeout(mk.api.music(`${path}/search`, { term: args.albums, types: 'albums', limit: 10 }), 8000, 'timeout');
        return { albums: (found.data.results?.albums?.data ?? []).map(({ id, attributes: a }) => ({ id, attributes: {
          name: a.name, artistName: a.artistName, trackCount: a.trackCount, releaseDate: a.releaseDate, artwork: { url: a.artwork?.url },
        } })) };
      }
      const r = args.isrc
        ? await mk.api.music(`${path}/songs`, { 'filter[isrc]': args.isrc })
        : await mk.api.music(`${path}/search`, { term: args.term, types: 'songs', limit: 25 });
      const list = args.isrc ? r.data.data : r.data.results?.songs?.data;
      return { songs: (list ?? []).map(({ id, attributes: a }) => ({ id, attributes: {
        name: a.name, artistName: a.artistName, albumName: a.albumName, durationInMillis: a.durationInMillis,
        contentRating: a.contentRating, isrc: a.isrc, url: a.url, artwork: { url: a.artwork?.url },
      } })) };
    }
    // Bibliothèque de la personne : lecture seule, sur ces chemins et aucun autre.
    if (cmd === 'library') {
      const allowed = [
        /^\/v1\/me\/recent\/played\/tracks$/,
        /^\/v1\/me\/library\/(songs|playlists)$/,
        /^\/v1\/me\/library\/playlists\/[\w.-]+\/tracks$/,
        /^\/v1\/catalog\/\{\{storefrontId\}\}\/songs\/\d+$/,
        /^\/v1\/catalog\/\{\{storefrontId\}\}\/albums\/\d+\/tracks$/,
      ];
      if (!allowed.some((re) => re.test(args.path))) return { error: 'error', message: 'Chemin refusé' };
      const { limit, offset, sort } = args.params ?? {};
      const r = await timeout(mk.api.music(args.path, JSON.parse(JSON.stringify({ limit, offset, sort }))), 15000, 'timeout');
      return { body: { next: r.data?.next ?? null, data: (r.data?.data ?? []).map(({ id, attributes }) => ({ id, attributes })) } };
    }
    if (cmd === 'current') {
      const n = mk.nowPlayingItem;
      return { item: n ? JSON.parse(JSON.stringify({ id: n.id, attributes: n.attributes ?? null })) : null };
    }
    if (cmd === 'pause') await mk.pause();
    if (cmd === 'seek') await mk.seekToTime((args.positionMs + (Date.now() - args.at)) / 1000);
    if (cmd === 'read') {
      const state = mk.playbackState;
      const audio = document.querySelector('audio#apple-music-player');
      // L'élément audio est plus précis, mais son compteur peut continuer d'un
      // titre à l'autre : on ne le croit que s'il est d'accord avec MusicKit.
      const own = mk.currentPlaybackTime;
      const exact = audio && !audio.paused && Math.abs(audio.currentTime - own) < 1.2;
      const s = exact ? audio.currentTime : own;
      const coarse = !exact && Number.isInteger(s);
      return {
        active: true,
        playing: state === 2,
        buffering: BUFFERING.includes(state),
        sameTrack: memo.loaded === args.id && (!memo.seenId || memo.seenId === itemId()),
        positionMs: s * 1000 + (coarse ? 500 : 0),
        precisionMs: coarse ? 600 : 0,
        at: Date.now(),
      };
    }
    return { ok: true };
  } catch (e) {
    if (['prepare', 'start'].includes(cmd)) memo.lastError = [e?.name, e?.reason ?? e?.code, e?.message].filter(Boolean).join(' / ').slice(0, 200);
    if (e?.code === 'restricted' || e?.reason === 'CONTENT_RESTRICTED') return { error: 'restricted' };
    const gesture = e?.name === 'NotAllowedError' || e?.code === 'gesture';
    return { error: gesture ? 'gesture' : 'error', message: String(e?.message ?? e).slice(0, 200) };
  }
}
