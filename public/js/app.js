import { appleCommand } from './apple-command.js';
import { appleAlbums, appleLibrary, extensionTooOld, fullAppleSong, serverLibrary, shortAppleSong } from './library.js';
import { createFreeDriver } from './spotify-free.js';
import { createAppleDriver, extensionCommand, hasExtension, loadMusicKit } from './apple.js';
import { createWelcome } from './welcome.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k != null));
  return n;
};
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* navigation privée */ } },
};
// Jam en cours dans cet onglet, pour y revenir tout seul après un rechargement.
const tab = {
  get: () => { try { return JSON.parse(sessionStorage.getItem('jam')) ?? {}; } catch { return {}; } },
  set: (v) => { try { v ? sessionStorage.setItem('jam', JSON.stringify(v)) : sessionStorage.removeItem('jam'); } catch { /* navigation privée */ } },
};
const time = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const SERVICE_NAMES = { apple: 'Apple Music', spotify: 'Spotify' };

let config = {};
let code = null;
let ws = null;
let myId = null;
let state = null;
let retry = 0;
let left = false;
let apple = null; // moteur de lecture Apple Music, s'il tourne dans cet onglet
let free = null; // lecteur officiel de Spotify affiché dans cet onglet (compte gratuit)
const engine = () => apple ?? free;
let viaExtension = false;
let choosing = false; // l'utilisateur a demandé à changer de service
let dragging = false;
let pending = null; // service choisi à l'accueil, à lancer dès l'entrée dans le jam

// ---------- Horloge commune ----------

const clock = { offset: 0, best: Infinity, timer: null };
function syncClock() {
  clearInterval(clock.timer);
  clock.best = Infinity;
  let n = 0;
  const ask = () => send({ type: 'clock', t0: Date.now() });
  const burst = setInterval(() => { ask(); if (++n >= 6) clearInterval(burst); }, 250);
  clock.timer = setInterval(() => { clock.best *= 1.5; ask(); }, 20000);
}
function onClock({ t0, server }) {
  const rtt = Date.now() - t0;
  // La mesure la plus rapide est la plus juste.
  if (rtt <= clock.best) { clock.best = Math.max(rtt, 1); clock.offset = server - (t0 + rtt / 2); }
}
const now = () => Date.now() + clock.offset;

// ---------- Connexion au jam ----------

const send = (msg) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); };

function connect() {
  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws = socket;
  let welcomed = false;
  ws.onopen = () => {
    if (socket !== ws || left) return socket.close();
    retry = 0;
    send({ type: 'hello', code, name: store.get('jam-name') });
    syncClock();
  };
  ws.onmessage = ({ data }) => {
    if (socket !== ws || left) return;
    const m = JSON.parse(data);
    if (m.type === 'welcome') welcomed = true;
    if (m.type === 'error' && !welcomed) return exitRoom(m.message);
    onMessage(m);
  };
  ws.onclose = async () => {
    if (socket !== ws || left) return;
    toast('Connexion perdue, on revient…');
    setTimeout(async () => {
      // Renouvelle la session au passage si le serveur a redémarré.
      if (socket !== ws || left) return;
      await loadConfig().catch(() => {});
      if (socket === ws && !left) connect();
    }, Math.min(1000 * 2 ** retry++, 15000));
  };
}

function onMessage(m) {
  if (!code) return; // on a déjà quitté le jam
  if (m.type === 'clock') return onClock(m);
  if (m.type === 'state') {
    if (m.code !== code) { code = m.code; tab.set({ ...tab.get(), code }); history.replaceState(null, '', `/j/${code}`); }
    state = { ...m, queue: m.queue ?? state?.queue ?? [] }; render(); engine()?.setTarget(m.target); return;
  }
  if (m.type === 'welcome') return onWelcome(m);
  if (m.type === 'error') { listReply?.(null); return toast(m.message); }
  if (m.type === 'added-list') return listReply?.(m);
  if (m.type === 'added') {
    // Depuis une recherche on vide ; depuis ses titres on reste, pour en ajouter plusieurs.
    if (!shelf) { $('q').value = ''; $('results').replaceChildren(); }
    return toast(m.missing.length ? `« ${m.title} » ajouté, mais introuvable sur ${m.missing.join(' et ')}` : `« ${m.title} » ajouté`);
  }
  if (m.type === 'lookup') {
    const command = viaExtension ? extensionCommand : appleCommand;
    return command('catalog', m.query).then((r) => send({ type: 'lookup-result', id: m.id, songs: r?.songs ?? null }));
  }
  if (m.type === 'devices') return showDevices(m);
  if (m.type === 'apple-elsewhere') {
    stopLocal();
    return toast('Apple Music joue maintenant depuis un autre onglet.');
  }
  if (m.type === 'free-elsewhere') {
    stopLocal();
    render();
    return toast('Spotify joue maintenant depuis un autre onglet.');
  }
  if (m.type === 'gone') return exitRoom('Ce jam n’existe pas ou plus. Demande un nouveau lien.');
  if (m.type === 'kicked') return exitRoom('Le créateur du jam t’en a retiré.');
  if (m.type === 'left') return exitRoom('Tu as quitté le jam dans un autre onglet.');
}

function onWelcome(m) {
  myId = m.id;
  // Retour de la connexion Spotify, confirmé par le serveur (jamais par l'adresse).
  if (config.flash?.spotify === code && tab.get().service === 'free') config.flash = null; // le compte ne sert qu'aux recherches
  if (config.flash?.spotify === code) { config.flash = null; pending = null; send({ type: 'service', service: 'spotify' }); return; }
  const wanted = pending;
  pending = null;
  if (wanted === 'spotify') return useSpotify();
  if (wanted === 'free' && !free) return useFree();
  if (wanted === 'apple' && !apple) return useApple();
  if (free) return claimFree();
  if (m.service === 'apple' && apple) {
    // Reconnexion : ce lecteur reprend la main.
    send({ type: 'service', service: 'apple' });
    send({ type: 'apple-player' });
    lastStatus && send(lastStatus);
  } else if (apple) {
    send({ type: 'service', service: 'apple' });
    send({ type: 'apple-player' });
  }
}

const me = () => state?.members.find((m) => m.id === myId);

// ---------- Choix du service ----------

function help(box, ...nodes) {
  $(box).replaceChildren(...nodes);
  $(box).hidden = !nodes.length;
}
async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); } catch { prompt('Copie ce texte :', text); }
}
const copyButton = (label, text, done) => el('button', { textContent: label, onclick: () => copy(text, done) });

function spotifyHelp(box) {
  help(box,
    el('p', { textContent: 'Spotify n’est pas encore activé sur ce site. C’est à faire une seule fois.' }),
    el('ol', {},
      el('li', { textContent: 'Envoie le guide à un ami qui a Spotify Premium. Il te renverra un « Client ID ».' }),
      el('li', { textContent: 'Colle ce Client ID dans Render : jam-ensemble, Environment, SPOTIFY_CLIENT_ID.' })),
    copyButton('Copier le lien du guide', `${location.origin}/aide-spotify`, 'Lien du guide copié.'));
}

function useSpotify() {
  if (!config.spotifyReady) return spotifyHelp('setup-help');
  stopLocal();
  choosing = false;
  help('setup-help');
  tab.set({ code, service: 'spotify' });
  if (config.spotifyConnected) send({ type: 'service', service: 'spotify' });
  else location.href = `/auth/spotify/login?room=${code}`;
}

async function useApple() {
  try {
    tab.set({ code, service: 'apple' });
    if (config.appleToken) {
      const mk = await loadMusicKit(config.appleToken);
      if (!mk.isAuthorized) await mk.authorize();
      return startApple(false);
    }
    if (hasExtension()) {
      const r = await extensionCommand('read', { id: null });
      if (['no-tab', 'signed-out'].includes(r?.error)) await extensionCommand('open');
      return startApple(true);
    }
    appleHelp();
  } catch (e) {
    toast(`Apple Music : ${e?.message || e?.description || 'connexion impossible'}`);
  }
}

let waitingForExtension = false;
function appleHelp() {
  const link = `${location.origin}/j/${code}`;
  if (matchMedia('(pointer: coarse) and (hover: none)').matches || !/Chrome\//.test(navigator.userAgent)) {
    return help('setup-help',
      el('p', { textContent: 'Apple Music marche seulement sur ordinateur, avec Chrome, Edge ou Brave. Ouvre ce jam là-bas :' }),
      copyButton('Copier le lien', link, 'Lien copié.'));
  }
  waitingForExtension = true;
  help('setup-help',
    el('p', { textContent: 'Il manque une petite extension. À faire une seule fois :' }),
    el('ol', {},
      el('li', {}, el('a', { ...ZIP, textContent: 'Télécharge l’extension' }), ', puis décompresse-la : sur Windows, clic droit et « Extraire tout » ; sur Mac, double-clic.'),
      el('li', {}, 'Ouvre un nouvel onglet à l’adresse ', el('code', { textContent: 'chrome://extensions' }), ' et active « Mode développeur » en haut à droite.'),
      el('li', { textContent: 'Clique « Charger l’extension non empaquetée » et choisis le dossier extension-jam, celui où se trouve manifest.json.' }),
      el('li', { textContent: 'Reviens ici : la suite se lance toute seule.' })),
    copyButton('Copier chrome://extensions', 'chrome://extensions', 'Adresse copiée, colle-la dans un nouvel onglet.'));
}
// L'extension n'apparaît qu'après un rechargement : on le fait au retour sur la page.
document.addEventListener('visibilitychange', () => {
  if (waitingForExtension && !document.hidden) location.reload();
});

// Tant que la musique sort de cet onglet, on demande au navigateur de ne pas l'endormir :
// un onglet qui tient un verrou n'est pas mis en veille.
let letSleep = null;
function keepAwake(on) {
  if (on === Boolean(letSleep)) return;
  if (!on) { letSleep(); letSleep = null; return; }
  const held = new Promise((resolve) => { letSleep = resolve; });
  navigator.locks?.request('jam-en-cours', { mode: 'shared' }, () => held).catch(() => {});
}
// Le navigateur attend un clic : n'importe où dans la page convient.
document.addEventListener('click', (e) => {
  if (engine() && !viaExtension && me()?.status === 'gesture' && !e.target.closest('#fix, #leave')) rejoin();
});

// Allumé d'office : il ne sert que si la page est cachée, là où la musique s'arrêterait.
let gameEnabled = store.get('jam-game') !== 'off';
const gameAvailable = () => document.documentElement.dataset.jamAudio === '1';
function showGameOption() {
  $('game').hidden = !gameAvailable();
  $('game-help').hidden = gameAvailable();
  $('game-toggle').ariaPressed = String(gameEnabled);
  $('game-toggle').textContent = gameEnabled ? 'Mode jeu activé' : 'Activer le mode jeu';
  $('game-note').textContent = gameEnabled
    ? 'Tu peux lancer ton jeu, la musique continue derrière. Laisse juste cet onglet ouvert.'
    : 'La musique s’arrêtera entre deux titres si ton jeu cache cette page.';
  if (!gameAvailable()) showGameSteps();
  else if (tab.get().installed) tab.set({ ...tab.get(), installed: undefined });
}
const ZIP = { href: '/jam-apple-music.zip', download: 'extension-jam.zip' };
function showGameSteps() {
  if (!/Chrome\//.test(navigator.userAgent)) {
    return help('game-steps', el('p', { textContent: 'Le mode jeu marche avec Chrome, Edge ou Brave. Ouvre ce jam là-bas :' }),
      copyButton('Copier le lien du jam', `${location.origin}/j/${code}`, 'Lien copié.'));
  }
  const old = hasExtension();
  const failed = tab.get().installed; // « C'est installé », mais l'extension ne répond pas
  if (failed) { tab.set({ ...tab.get(), installed: undefined }); $('game-help').open = true; }
  const step = (...kids) => el('li', {}, ...kids);
  help('game-steps',
    failed ? el('p', { className: 'warn', role: 'alert', textContent: old ? 'L’ancienne version de l’extension est encore active. Reprends l’étape 3.' : 'L’extension ne répond pas. Vérifie qu’elle apparaît bien dans chrome://extensions, puis reprends l’étape 3.' }) : '',
    el('p', { textContent: old ? 'Ton extension Jam est trop ancienne pour le mode jeu. Voici comment la mettre à jour.' : 'Tu peux déjà écouter sans extension. Pour enchaîner les morceaux pendant une partie, installe Jam une seule fois.' }),
    el('ol', {},
      step(el('a', { ...ZIP, textContent: 'Télécharge l’extension Jam' }), '. Dans tes téléchargements, clic droit sur le fichier, puis « Extraire tout ». Sur Mac, double-clic.'),
      step('Ouvre un nouvel onglet, colle l’adresse ', el('code', { textContent: 'chrome://extensions' }), old ? ' et clique « Supprimer » sous l’ancienne extension Jam.' : ' et active « Mode développeur » en haut à droite.'),
      step('Clique sur « Charger l’extension non empaquetée » et choisis le dossier extension-jam qui contient manifest.json. Garde ce dossier sur ton ordinateur.'),
      step('Reviens ici et clique sur « C’est installé », puis sur « Écouter ici » après le rechargement. Laisse cet onglet ouvert.')),
    el('div', { className: 'row' },
      copyButton('Copier chrome://extensions', 'chrome://extensions', 'Adresse copiée, colle-la dans un nouvel onglet.'),
      el('button', { className: 'primary', textContent: 'C’est installé', onclick: () => { tab.set({ ...tab.get(), installed: true }); location.reload(); } })));
}
$('game-toggle').onclick = () => {
  gameEnabled = !gameEnabled;
  store.set('jam-game', gameEnabled ? 'on' : 'off');
  showGameOption();
};

// Compte Spotify gratuit : le son sort du lecteur officiel. L'appel
// vient d'un clic, sans quoi le navigateur refuserait de lancer le son.
function useFree() {
  if (matchMedia('(pointer: coarse) and (hover: none)').matches) {
    return help('setup-help',
      el('p', { textContent: 'Spotify gratuit marche seulement sur ordinateur, de préférence avec Chrome. Ouvre ce jam là-bas :' }),
      copyButton('Copier le lien', `${location.origin}/j/${code}`, 'Lien copié.'));
  }
  stopLocal();
  choosing = false;
  waitingForExtension = false;
  help('setup-help');
  tab.set({ ...tab.get(), code, service: 'free' });
  viaExtension = false;
  $('free').hidden = false;
  showGameOption();
  free = createFreeDriver({
    box: $('free-box'),
    useBackground: () => gameEnabled && gameAvailable(),
    clockOffset: () => clock.offset,
    onStatus: (s) => { lastStatus = { type: 'status', ...s }; send(lastStatus); },
  });
  keepAwake(true);
  free.setOffset(me()?.offsetMs ?? 0);
  claimFree();
  if (state) free.setTarget(state.target);
}
function claimFree() {
  send({ type: 'service', service: 'spotify', free: true });
  send({ type: 'free-player' });
  if (lastStatus) send(lastStatus);
}
// Connecté à Spotify dans un autre onglet : le lecteur doit être rechargé pour le savoir.
let freeLogin = false;
document.addEventListener('visibilitychange', () => {
  if (freeLogin && !document.hidden) { freeLogin = false; useFree(); }
});

$('use-free').onclick = useFree;
$('use-spotify').onclick = useSpotify;
$('use-apple').onclick = useApple;

let lastStatus = null;
function startApple(ext) {
  stopLocal();
  viaExtension = ext;
  choosing = false;
  waitingForExtension = false;
  help('setup-help');
  send({ type: 'service', service: 'apple' });
  send({ type: 'apple-player' });
  apple = createAppleDriver({
    viaExtension: ext,
    clockOffset: () => clock.offset,
    onStatus: (s) => { lastStatus = { type: 'status', ...s }; send(lastStatus); },
  });
  keepAwake(true);
  apple.setOffset(me()?.offsetMs ?? 0);
  if (state) apple.setTarget(state.target);
}
function stopLocal() {
  engine()?.stop();
  apple = free = null;
  keepAwake(false);
  $('free').hidden = true;
  lastStatus = null;
}

$('change-service').onclick = () => { choosing = true; render(); };

// ---------- Mon lecteur ----------

const ALERTS = {
  unavailable: 'Ce titre n’existe pas sur ton service. On te reprend au prochain.',
  detached: 'Tu as mis pause ou changé de titre de ton côté.',
  'no-device': 'Ouvre Spotify et lance n’importe quel titre : le jam prend le relais.',
  premium: 'Ton compte Spotify est gratuit. Tu peux écouter avec le lecteur de cette page.',
  ad: 'Pub Spotify en cours. On te remet avec le groupe juste après.',
  waiting: 'Le titre ne démarre pas en arrière-plan. Garde cette page visible quelques secondes pour rejoindre le groupe.',
  preview: 'Spotify ne joue ici qu’un extrait. Connecte-toi à ton compte dans ce navigateur, puis reviens. Si ça continue, essaie avec Chrome.',
};
// L'extension, à partir de la 1.4.0, demande à Apple la cause exacte.
const RESTRICTED = 'Le site d’Apple Music bloque les titres explicites, même si ton app les accepte. Pour savoir pourquoi, clique sur l’icône Jam dans la barre de ton navigateur (menu Extensions, la pièce de puzzle).';
// Une extension d'avant la 1.3.1 ne sait pas reconnaître ce blocage : on le propose.
const noAccount = (m) => m.free && m.status === 'unavailable' && !state.target.track?.missing?.includes('spotify');
const alertFor = (m) => (m.status === 'restricted' ? RESTRICTED
  : m.free && m.status === 'gesture' ? 'Le navigateur bloque le son. Clique sur « Activer le son ». Si rien ne vient, appuie sur lecture dans le lecteur Spotify de cette page.'
  : noAccount(m) ? 'Pour retrouver ce titre sur Spotify, une personne du jam doit connecter son compte Spotify. Un compte gratuit suffit.'
  : m.status === 'error' && m.service === 'apple' && state.target.track?.explicit ? `La lecture n’a pas démarré. Si Apple Music parle de restriction : ${RESTRICTED}`
    : ALERTS[m.status] ?? m.message ?? '');
const CALM = ['ok', 'unchecked', 'idle', 'paused', 'starting', 'busy', 'not-ready'];
const PEOPLE = {
  unchecked: 'en lecture', idle: 'prêt', paused: 'en pause', starting: 'arrive…', busy: 'arrive…', 'not-ready': 'arrive…', unavailable: 'titre absent', detached: 'en pause de son côté',
  waiting: 'en attente du lecteur',
  'no-device': 'doit ouvrir Spotify', 'no-tab': 'doit ouvrir Apple Music', 'signed-out': 'doit se connecter', gesture: 'son bloqué', restricted: 'titre explicite bloqué', premium: 'sans Premium', ad: 'en pub', preview: 'extrait seulement',
};
const statusOf = (m) => (!m.service ? 'choisit son service'
  : m.status === 'ok' ? (Math.abs(m.driftMs) < 1000 ? 'en rythme' : 'se recale…') : PEOPLE[m.status] ?? 'a un souci');

function fixFor(m) {
  if (m.free && !free) return ['Écouter ici', useFree];
  if (noAccount(m)) return config.spotifyReady && !config.spotifyConnected ? ['Connecter mon compte', () => { location.href = `/auth/spotify/login?room=${code}`; }] : null;
  if (m.status === 'premium') return ['Écouter ici', useFree];
  if (m.status === 'preview') return ['Se connecter à Spotify', () => { freeLogin = true; window.open('https://open.spotify.com', '_blank', 'noopener'); }];
  if (m.status === 'detached') return ['Rejoindre le groupe', rejoin];
  if (m.status === 'auth') return ['Reconnecter Spotify', () => { location.href = `/auth/spotify/login?room=${code}`; }];
  if (m.status === 'no-device') return ['Ouvrir Spotify', () => window.open(state.target.track?.spotify?.url ?? 'https://open.spotify.com', '_blank', 'noopener')];
  if (['no-tab', 'signed-out', 'restricted'].includes(m.status)) return ['Ouvrir Apple Music', () => extensionCommand('open')];
  if (m.status === 'gesture') return ['Activer le son', async () => { if (viaExtension) { await extensionCommand('open'); toast('Appuie une fois sur lecture dans l’onglet Apple Music.'); } rejoin(); }];
  if (['error', 'audio-closed', 'stalled'].includes(m.status)) return ['Réessayer', rejoin];
  // Page rechargée : le navigateur exige un clic pour relancer le son.
  if (m.service === 'apple' && !apple) return ['Écouter ici', useApple];
  return null;
}
function rejoin() { engine() ? engine().rejoin() : send({ type: 'rejoin' }); }

let devicesFor = null;
function renderMe(m) {
  $('setup').hidden = Boolean(m?.service) && !choosing;
  $('shelves').hidden = !m?.service || (m.service === 'apple' && !apple);
  // Changement de service : les albums et playlists affichés ne s'ouvriraient plus.
  if (listedFor && m?.service && m.service !== listedFor) { found = null; searchRun++; openShelf(null); $('q').value = ''; }
  const silent = (m?.service === 'apple' && !apple) || (m?.free && !free);
  $('alert').hidden = !m?.service || choosing || (CALM.includes(m.status) && !silent);
  if (!m?.service) { devicesFor = null; return; }
  let prompt = 'Le son n’est pas lancé dans cet onglet.';
  if (silent && m.free && tab.get().installed) {
    prompt = gameAvailable()
      ? 'Extension installée. Clique sur « Écouter ici » pour rejoindre la musique.'
      : 'Extension compatible non détectée. Clique sur « Écouter ici » pour retrouver le guide et écouter sans mode jeu.';
  }
  $('alert-text').textContent = silent ? prompt : alertFor(m);
  const fix = fixFor(m);
  $('fix').hidden = !fix;
  $('add-current').hidden = m.status !== 'detached' || silent;
  if (fix) { $('fix').textContent = fix[0]; $('fix').onclick = fix[1]; }
  if (document.activeElement !== $('offset')) showOffset(m.offsetMs);
  $('device-row').hidden = m.service !== 'spotify' || m.free || $('device').options.length < 2;
  const key = m.service === 'spotify' && !m.free ? `${m.device}|${m.status === 'no-device'}` : null;
  if (key && key !== devicesFor) send({ type: 'devices' });
  devicesFor = key;
}
function showDevices({ devices, chosen }) {
  $('device').replaceChildren(...devices.map((d) => el('option', { value: d.id, textContent: d.name, selected: d.id === chosen })));
  $('device-row').hidden = devices.length < 2;
}
$('device').onchange = (e) => send({ type: 'device', id: e.target.value });

function showOffset(ms) {
  $('offset').value = ms;
  $('offset-out').textContent = `${ms > 0 ? '+' : ''}${ms} ms`;
}
$('offset').oninput = (e) => showOffset(Number(e.target.value));
$('offset').onchange = (e) => {
  const ms = Number(e.target.value);
  engine()?.setOffset(ms);
  send({ type: 'offset', ms });
  e.target.blur();
};

// ---------- Affichage ----------

function renderPeople() {
  $('people').replaceChildren(...state.members.map((m) => {
    const good = m.service && CALM.includes(m.status);
    return el('li', { className: m.status === 'ok' ? 'on' : good || !m.service ? '' : 'warn' },
      el('b', { textContent: m.id === myId ? `${m.name} (toi)` : m.name }), el('span', { textContent: statusOf(m) }));
  }));
  const others = state.owner === myId ? state.members.filter((m) => m.id !== myId) : [];
  const key = JSON.stringify(others.map((m) => [m.id, m.name]));
  if (key === kicksKey) return;
  kicksKey = key;
  $('kicks').replaceChildren(...others.map((m) => el('button', { textContent: `Exclure ${m.name}`, onclick: () => {
    if (confirm(`Exclure ${m.name} ? Le lien d’invitation changera.`)) send({ type: 'kick', id: m.id });
  } })));
}
let kicksKey = '';

function cover(t) {
  return t.artwork ? el('img', { src: t.artwork, alt: '', loading: 'lazy' }) : el('div', { className: 'blank' });
}

const QUEUE_SHORT = 10; // au-delà, la liste se déplie à la demande
let wholeQueue = false;
function renderQueue() {
  const used = new Set(state.members.map((m) => m.service).filter(Boolean));
  const count = state.queue.length;
  $('queue-card').hidden = !count;
  $('queue-title').textContent = count > 1 ? `À suivre (${count})` : 'À suivre';
  if (count <= QUEUE_SHORT) wholeQueue = false;
  $('queue-more').hidden = count <= QUEUE_SHORT;
  $('queue-more').textContent = wholeQueue ? 'Réduire' : `Voir les ${count - QUEUE_SHORT} autres`;
  const focused = document.activeElement?.closest?.('#queue button')?.dataset;
  const shown = state.queue.slice(0, wholeQueue ? count : QUEUE_SHORT);
  $('queue').replaceChildren(...shown.map((t, i) => {
    const missing = [...used].filter((s) => t.missing?.includes(s)).map((s) => SERVICE_NAMES[s]);
    const act = (name, label, onclick, disabled = false) => {
      const b = el('button', { className: 'icon', ariaLabel: `${label} : ${t.title}`, title: label, disabled, onclick }, icon(ICONS[name]));
      Object.assign(b.dataset, { id: t.id, act: name });
      return b;
    };
    const row = el('li', {}, grip(t.id), cover(t),
      el('div', {}, el('strong', { textContent: t.title }), el('span', { textContent: `${t.artist}, ajouté par ${t.addedBy}` }),
        missing.length ? el('span', { className: 'missing', textContent: `Introuvable sur ${missing.join(' et ')}` }) : null),
      el('div', { className: 'acts' },
        act('up', 'Monter', () => moveTrack(t.id, state.queue[i - 1]?.id ?? null), i === 0),
        act('down', 'Descendre', () => moveTrack(t.id, state.queue[i + 2]?.id ?? null), i === count - 1),
        act('play', 'Lire maintenant', () => send({ type: 'play-now', id: t.id })),
        act('remove', 'Retirer', () => send({ type: 'remove', id: t.id }))));
    row.dataset.id = t.id;
    return row;
  }));
  // La liste vient d'être refaite : le bouton utilisé garde le focus.
  if (focused?.id) {
    const mine = [...$('queue').querySelectorAll('button')].filter((b) => b.dataset.id === focused.id && !b.disabled);
    (mine.find((b) => b.dataset.act === focused.act) ?? mine[0])?.focus();
  }
}

const ICONS = {
  up: 'M12 19V5M5.5 11.5 12 5l6.5 6.5', down: 'M12 5v14M5.5 12.5 12 19l6.5-6.5',
  play: 'M7.5 5v14l11-7z', remove: 'M6 6l12 12M18 6 6 18', grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
};
function icon(d) {
  const make = (tag, attrs) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const svg = make('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  svg.append(make('path', { d }));
  return svg;
}

// ---------- Ordre de la file ----------

// `before` : titre devant lequel on se place, null pour la fin. L'écran change
// tout de suite, le serveur confirme ensuite à tout le monde.
function moveTrack(id, before) {
  const item = state.queue.find((t) => t.id === id);
  const rest = state.queue.filter((t) => t !== item);
  const to = before === null ? rest.length : rest.findIndex((t) => t.id === before);
  if (item && to >= 0) {
    rest.splice(to, 0, item);
    state.queue = rest;
    send({ type: 'move', id, before });
  }
  queueKey = '';
  render();
}

let sorting = null; // glissement en cours : la liste n'est pas refaite pendant ce temps
function grip(id) {
  const handle = el('span', { className: 'grip', title: 'Glisser pour changer l’ordre' }, icon(ICONS.grip));
  handle.onpointerdown = (e) => {
    if (sorting || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    const row = handle.closest('li');
    const list = row.parentElement;
    handle.setPointerCapture(e.pointerId);
    row.classList.add('dragged');
    let y = e.clientY;
    const grab = y - row.getBoundingClientRect().top;
    const follow = () => {
      if (!sorting) return;
      // Près du bord de l'écran, la page défile.
      const edge = 70;
      if (y < edge) scrollBy(0, (y - edge) / 5);
      else if (y > innerHeight - edge) scrollBy(0, (y - innerHeight + edge) / 5);
      row.style.transform = '';
      const middle = y - grab + row.offsetHeight / 2;
      const others = [...list.children].filter((x) => x !== row);
      const next = others.find((x) => { const b = x.getBoundingClientRect(); return middle < b.top + b.height / 2; }) ?? null;
      // Ce sont les autres qui bougent : une ligne détachée, même un instant,
      // perdrait le doigt ou la souris.
      const above = next ? next.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING : false;
      while (row.nextElementSibling !== next) above ? row.after(row.previousElementSibling) : row.before(row.nextElementSibling);
      row.style.transform = `translateY(${y - grab - row.getBoundingClientRect().top}px)`;
      sorting = requestAnimationFrame(follow);
    };
    const end = (keep) => {
      if (!sorting) return;
      cancelAnimationFrame(sorting);
      sorting = null;
      handle.onpointermove = handle.onpointerup = handle.onpointercancel = null;
      removeEventListener('keydown', escape);
      // Lâché en bas d'une liste repliée : juste avant le premier titre caché.
      const shown = new Set([...list.children].map((x) => x.dataset.id));
      const last = state.queue.findLastIndex((t) => shown.has(t.id));
      const before = row.nextElementSibling?.dataset.id ?? state.queue[last + 1]?.id ?? null;
      const from = state.queue.findIndex((t) => t.id === id);
      const moved = keep && (state.queue[from + 1]?.id ?? null) !== before;
      moveTrack(moved ? id : null, before);
    };
    const escape = (k) => { if (k.key === 'Escape') end(false); };
    handle.onpointermove = (m) => { y = m.clientY; };
    handle.onpointerup = () => end(true);
    handle.onpointercancel = () => end(false);
    addEventListener('keydown', escape);
    sorting = requestAnimationFrame(follow);
  };
  return handle;
}

// Habillage propre à chaque service : chacun voit celui du service qu'il écoute.
function look(service) {
  const { dataset } = document.documentElement;
  const wanted = service in SERVICE_NAMES ? service : undefined;
  if (dataset.service === wanted) return;
  if (wanted) dataset.service = wanted; else delete dataset.service;
  try { wanted ? sessionStorage.setItem('jam-look', wanted) : sessionStorage.removeItem('jam-look'); } catch { /* navigation privée */ }
  document.dispatchEvent(new Event('jam-look'));
}
function showPage(name) {
  for (const id of ['home', 'room']) $(id).hidden = id !== name;
  document.dispatchEvent(new Event('jam-look')); // l'accueil a sa propre couleur de barre
}

let queueKey = '';
function render() {
  const { target, queue, members } = state;
  const t = target.track;
  if (me()?.service) look(me().service);
  $('room-code').textContent = `${code.slice(0, 5)}-${code.slice(5)}`;
  $('track-title').textContent = t?.title ?? 'Rien pour l’instant';
  $('track-artist').textContent = t?.artist ?? (members.length > 1 ? 'Ajoute un titre pour lancer le jam.' : 'Invite tes amis, puis ajoute un titre.');
  $('art').hidden = !t?.artwork;
  if (t?.artwork && $('art').src !== t.artwork) $('art').src = t.artwork;
  $('progress').hidden = $('controls').hidden = !t;
  $('toggle').disabled = $('skip').disabled = $('seek').disabled = !t;
  $('toggle').textContent = target.playing ? 'Pause' : 'Lecture';
  $('total').textContent = time(t?.durationMs ?? 0);
  renderPeople();
  renderMe(me());
  const key = JSON.stringify([queue, members.map((m) => m.service)]);
  if (key !== queueKey && !sorting) { queueKey = key; renderQueue(); }
  document.title = t ? `${t.title}, ${t.artist}` : `Jam ${code}`;
}

function frame() {
  const t = state?.target;
  if (t && !$('room').hidden) {
    const d = t.track?.durationMs ?? 0;
    const pos = d ? Math.min(d, Math.max(0, t.playing ? now() - t.startedAt : t.position)) : 0;
    if (!dragging) { $('seek').value = d ? (pos / d) * 1000 : 0; $('elapsed').textContent = time(pos); }
  }
  requestAnimationFrame(frame);
}

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4500);
}

// ---------- Commandes ----------

const currentId = () => state?.target.track?.id;
$('toggle').onclick = () => send({ type: state.target.playing ? 'pause' : 'resume' });
$('skip').onclick = () => send({ type: 'skip', id: currentId() });
$('seek').oninput = (e) => { dragging = true; $('elapsed').textContent = time((e.target.value / 1000) * state.target.track.durationMs); };
$('seek').onchange = (e) => {
  dragging = false;
  if (state.target.track) send({ type: 'seek', id: currentId(), ms: (e.target.value / 1000) * state.target.track.durationMs });
};
$('queue-more').onclick = () => { if (sorting) return; wholeQueue = !wholeQueue; renderQueue(); };
$('clear').onclick = () => {
  if (confirm(`Retirer les ${state.queue.length} titres à suivre, pour tout le monde ?`)) send({ type: 'clear' });
};
$('invite').onclick = async () => {
  const url = `${location.origin}/j/${code}`;
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: 'Rejoins mon jam', url });
    else await copy(url, 'Lien copié, envoie-le à tes amis.');
  } catch (e) {
    if (e.name !== 'AbortError') toast(url);
  }
};
function exitRoom(message) {
  left = true;
  clearInterval(clock.timer);
  clearTimeout(searchTimer);
  searchRun++;
  found = null;
  listReply?.(null);
  ws?.close();
  ws = null;
  pending = null;
  choosing = false;
  config.spotifyConnected = false;
  stopLocal();
  goHome(message);
}
$('leave').onclick = () => {
  send({ type: 'leave' });
  exitRoom();
};

let searchTimer;
let searchRun = 0; // une réponse en retard ne doit pas écraser la liste affichée
let shelf = null; // rayon ouvert : { kind, id }
let found = null; // dernière recherche, pour y revenir depuis un album
let listedFor = null; // service auquel appartient la liste affichée
const note = (text) => { $('search-note').textContent = text ?? ''; $('search-note').hidden = !text; };

// `mark` : ce qui distingue deux lignes autrement identiques.
function trackRow(t, mark = '') {
  const button = el('button', { textContent: 'Ajouter', ariaLabel: `Ajouter ${t.title}`, onclick: async () => {
    button.disabled = true;
    await addTrack(t);
    setTimeout(() => { button.disabled = false; }, 3000);
  } });
  return el('li', {}, cover(t), el('div', {}, el('strong', { textContent: t.title }), el('span', { textContent: `${t.artist}, ${time(t.durationMs)}${mark}` })), button);
}
async function addTrack(t) {
  if (!t.song) return send({ type: 'add', key: t.key });
  send({ type: 'add', song: await fullAppleSong(appleCall(), t.song) });
}
const appleCall = () => (viaExtension ? extensionCommand : appleCommand);

$('q').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(search, 450); };
async function search() {
  const q = $('q').value.trim();
  const run = ++searchRun;
  openShelf(null);
  if (q.length < 2) return;
  try {
    const ask = async (path) => {
      const res = await fetch(`${path}?${new URLSearchParams({ room: code, q })}`);
      const body = await res.json();
      if (body.error) throw new Error(body.error);
      return body;
    };
    // Les albums sont un plus : en panne ou trop lents, on montre les titres sans eux.
    const more = me()?.service === 'apple' ? soon(5000, findAppleAlbums(q, ask)) : null;
    const { tracks, albums } = await ask('/api/search');
    const result = { q, tracks, albums: albums ?? await more ?? [], all: false };
    if (run !== searchRun) return;
    found = result;
    showFound();
  } catch (e) {
    if (run === searchRun) note(e.message);
  }
}
const soon = (ms, promise) => Promise.race([promise.catch(() => []), new Promise((r) => setTimeout(r, ms, []))]);

// Le navigateur voit tout le catalogue ; sinon le serveur interroge le catalogue public.
async function findAppleAlbums(q, ask) {
  if (/^https?:|^spotify:/.test(q)) return [];
  const mine = apple ? await appleAlbums(appleCall(), q) : null;
  return mine ?? (await ask('/api/albums')).albums.map((a) => ({ ...a, viaServer: true }));
}

const ALBUMS_SHORT = 3; // au-delà, sur demande : les titres restent visibles sans défiler
function showFound() {
  const { q, tracks, albums, all } = found;
  $('q').value = q;
  openShelf(null);
  const head = (text, ...kids) => el('li', { className: 'single head' }, el('h3', { textContent: text }), ...kids);
  // Même titre en version explicite et censurée : on dit laquelle est explicite.
  const twin = (t) => tracks.some((x) => x !== t && !x.explicit && x.title === t.title && x.artist === t.artist);
  const rows = tracks.map((t) => trackRow(t, t.explicit && twin(t) ? ', explicite' : ''));
  if (albums.length) {
    const more = albums.length > ALBUMS_SHORT ? el('button', { className: 'quiet', textContent: all ? 'Réduire' : `Voir les ${albums.length}`, ariaLabel: all ? 'Réduire la liste des albums' : `Voir les ${albums.length} albums`, onclick: () => { found.all = !all; showFound(); $('results').querySelector('.head button').focus(); } }) : null;
    rows.unshift(head('Albums', more), ...albums.slice(0, all ? albums.length : ALBUMS_SHORT).map((a) => listRow({ ...a, kind: 'album' })), ...(tracks.length ? [head('Titres')] : []));
  }
  note(rows.length ? null : 'Aucun résultat.');
  $('results').replaceChildren(...rows);
}

// Playlist ou album : toute la ligne ouvre la liste, « Tout ajouter » l'ajoute sans l'ouvrir.
function listRow(l) {
  const open = () => browse(l);
  const album = l.kind === 'album';
  // Un album a plus de texte : son nom sert de bouton, pour lui laisser la place.
  const button = (textContent, className) => el('button', { className, textContent, ariaLabel: `Ouvrir ${l.name}`, onclick: open });
  return el('li', { className: album ? 'list album' : 'list', onclick: (e) => { if (!e.target.closest('button')) open(); } }, cover(l),
    album ? el('div', {}, button(l.name, 'quiet name'), el('span', { textContent: [l.artist, l.year, `${l.count} titres`].filter(Boolean).join(', ') }))
      : el('div', {}, el('strong', { textContent: l.name })),
    el('div', { className: 'acts' }, album ? null : button('Ouvrir', 'quiet'), addAllButton(l)));
}

// ---------- Ma musique ----------

let listReply = null; // réponse attendue du serveur pour la page envoyée
function sendList(tracks) {
  return new Promise((done) => {
    const timer = setTimeout(() => { toast('La connexion a coupé pendant l’ajout.'); listReply(null); }, 20000);
    listReply = (m) => { clearTimeout(timer); listReply = null; done(m); };
    send({ type: 'add-list', ...(tracks[0].song ? { songs: tracks.map((t) => shortAppleSong(t.song)) } : { keys: tracks.map((t) => t.key) }) });
  });
}

const MAX_IMPORT = 200;
let adding = false;
async function addWhole(list, button) {
  const { name } = list;
  const socket = ws;
  if (adding) return toast('Un ajout est déjà en cours, attends qu’il se termine.');
  adding = button.disabled = true;
  button.textContent = 'Ajout…';
  let total = 0;
  let full = false;
  try {
    let offset = 0;
    for (let page = 0; page < 10 && offset != null && !full && !left && total < MAX_IMPORT; page++) {
      const { tracks, next } = await readShelf(list, offset);
      if (socket !== ws || left) return;
      if (tracks.length) {
        const r = await sendList(tracks.slice(0, MAX_IMPORT - total));
        if (!r) return;
        total += r.added;
        full = r.full;
      }
      offset = next;
    }
    if (left) return;
    toast(!total ? (full ? 'La file est déjà pleine (200 titres).' : `Aucun titre à ajouter dans ${list.kind === 'album' ? 'cet album' : 'cette playlist'}.`)
      : `« ${name} » : ${total} titre${total > 1 ? 's ajoutés' : ' ajouté'}${full ? '. La file est pleine (200 titres).' : ''}`);
  } catch (e) {
    toast(e.message);
  } finally {
    adding = button.disabled = false;
    button.textContent = 'Tout ajouter';
  }
}
const addAllButton = (list) => el('button', { textContent: 'Tout ajouter', ariaLabel: `Ajouter ${list.kind === 'album' ? 'tout l’album' : 'toute la playlist'} ${list.name}`, onclick: (e) => addWhole(list, e.currentTarget) });

function openShelf(next) {
  shelf = next;
  listedFor = state && me()?.service;
  $('results').replaceChildren();
  $('more').hidden = true;
  const inside = ['playlist', 'album'].includes(shelf?.kind);
  $('list-head').hidden = !inside;
  $('back').textContent = shelf?.kind === 'album' ? 'Retour à la recherche' : 'Retour aux playlists';
  $('list-name').textContent = inside ? shelf.name : '';
  $('add-all').replaceChildren(...(inside ? [addAllButton(shelf)] : []));
  note(null);
  for (const b of $('shelves').children) {
    b.ariaPressed = String(b.dataset.kind === shelf?.kind || (b.dataset.kind === 'playlists' && shelf?.kind === 'playlist'));
  }
}

const readShelf = ({ kind, id, viaServer }, offset = 0) => (me().service === 'apple' && !viaServer ? appleLibrary(appleCall(), kind, id, offset) : serverLibrary(code, kind, id, offset));

async function browse(next, offset = 0) {
  const run = ++searchRun;
  if (!offset) { clearTimeout(searchTimer); $('q').value = ''; openShelf(next); }
  if (me().service === 'apple' && !next.viaServer && viaExtension && extensionTooOld()) return updateHelp();
  $('more').hidden = true;
  note('Chargement…');
  try {
    const { tracks, lists, next: more } = await readShelf(next, offset);
    if (run !== searchRun) return;
    const rows = lists ? lists.map((l) => listRow({ ...l, kind: 'playlist' })) : tracks.map((t) => trackRow(t));
    $('results').append(...rows);
    note($('results').children.length ? null : next.kind === 'current' ? `Lance un titre dans ${SERVICE_NAMES[me().service]}, puis reviens ici.` : 'Rien ici pour l’instant.');
    $('more').hidden = more == null;
    $('more').onclick = () => browse(next, more);
  } catch (e) {
    if (run !== searchRun) return;
    note(e.message);
    if (e.code === 'auth') $('results').append(el('li', { className: 'single' }, el('button', { textContent: 'Reconnecter Spotify', onclick: () => { location.href = `/auth/spotify/login?room=${code}`; } })));
  }
}
function updateHelp() {
  note('Ton extension est une ancienne version. Télécharge la nouvelle, remplace les fichiers de ton dossier, puis clique la flèche ronde de l’extension dans chrome://extensions et recharge cette page.');
  $('results').replaceChildren(el('li', { className: 'single' }, el('a', { ...ZIP, textContent: 'Télécharger la nouvelle version' })));
}
for (const b of $('shelves').children) b.onclick = () => browse({ kind: b.dataset.kind });
$('back').onclick = () => {
  if (shelf?.kind !== 'album' || !found) return browse({ kind: 'playlists' });
  searchRun++; // la liste de l'album, si elle arrive en retard, est ignorée
  showFound();
};

// Quelqu'un a lancé un titre dans son app pendant le jam : un clic le propose à tous.
$('add-current').onclick = async () => {
  try {
    const { tracks: [t] } = await readShelf({ kind: 'current' });
    const playing = state.target.track;
    if (!t || (t.song ? playing?.apple?.id === t.song.id : playing?.spotify?.uri === t.key)) return toast('Lance d’abord un autre titre dans ton app.');
    await addTrack(t);
    rejoin();
  } catch (e) { toast(e.message); }
};

// ---------- Accueil ----------

async function loadConfig() {
  config = await (await fetch('/api/config')).json();
}

const welcome = createWelcome($('home'));
function showHome() {
  look(null);
  $('home-title').textContent = code ? 'Rejoins le jam.' : 'Le même son,\nau même moment.';
  $('home-lede').textContent = code ? 'Choisis où tu écoutes pour retrouver tes amis.' : 'Choisis où tu écoutes pour créer un jam.';
  Object.assign($('join-row'), { hidden: Boolean(code), open: false });
  showPage('home');
  welcome.play();
}

function goHome(message) {
  history.replaceState(null, '', '/');
  tab.set(null);
  code = state = null;
  waitingForExtension = false;
  openShelf(null);
  $('q').value = '';
  showHome();
  if (message) toast(message);
}

function enter(c, service = null) {
  code = c;
  left = false;
  pending = service;
  if (service) look(service === 'free' ? 'spotify' : service);
  else if (config.flash?.spotify === code) look('spotify');
  // « Spotify gratuit » survit à un rechargement et au passage par la connexion Spotify.
  const before = tab.get();
  tab.set({ code, service: service ?? (before.code === code && before.service === 'free' ? 'free' : null), installed: before.installed });
  history.replaceState(null, '', `/j/${code}`);
  showPage('room');
  connect();
}

// Un seul geste : crée le jam (ou rejoint celui du lien) et lance le service choisi.
// Toujours sur un clic : ouvrir un lien ne suffit jamais à lancer la musique.
async function begin(service) {
  if (service === 'spotify' && !config.spotifyReady) return spotifyHelp('home-help');
  store.set('jam-name', $('name').value.trim());
  try {
    let target = code;
    if (!target) {
      const res = await fetch('/api/rooms', { method: 'POST' });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      target = body.code;
    }
    if (service === 'spotify' && !config.spotifyConnected) { location.href = `/auth/spotify/login?room=${target}`; return; }
    enter(target, service);
  } catch (e) { toast(e.message); }
}
$('home-apple').onclick = () => begin('apple');
$('home-spotify').onclick = () => begin('spotify');
$('home-free').onclick = () => begin('free');
$('join').onclick = () => {
  const c = $('code').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c.length !== 10) return toast('Le code fait 10 caractères.');
  code = c;
  showHome();
};

async function start() {
  await loadConfig();
  if (config.flash?.error) toast(config.flash.error);
  $('name').value = store.get('jam-name') ?? '';
  code = /^\/j\/([A-Za-z0-9-]+)$/.exec(location.pathname)?.[1]?.replace(/-/g, '').toUpperCase() ?? null;
  const before = tab.get();
  if (code && config.flash?.spotify === code) return enter(code);
  // Le navigateur avait fermé l'onglet pour libérer de la mémoire : on reprend où on en était.
  const revived = document.wasDiscarded && before.service === 'free' ? 'free' : null;
  if (code && before.code === code) return enter(code, before.service === 'apple' ? 'apple' : revived);
  showHome();
}

frame();
start().catch(() => toast('Le serveur ne répond pas.'));
