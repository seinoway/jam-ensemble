import { appleCommand } from './apple-command.js';
import { createAppleDriver, extensionCommand, hasExtension, loadMusicKit } from './apple.js';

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
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => {
    retry = 0;
    send({ type: 'hello', code, name: store.get('jam-name') });
    syncClock();
  };
  ws.onmessage = ({ data }) => onMessage(JSON.parse(data));
  ws.onclose = async () => {
    if (left) return;
    toast('Connexion perdue, on revient…');
    setTimeout(async () => {
      // Renouvelle la session au passage si le serveur a redémarré.
      await loadConfig().catch(() => {});
      connect();
    }, Math.min(1000 * 2 ** retry++, 15000));
  };
}

function onMessage(m) {
  if (!code) return; // on a déjà quitté le jam
  if (m.type === 'clock') return onClock(m);
  if (m.type === 'state') {
    if (m.code !== code) { code = m.code; tab.set({ ...tab.get(), code }); history.replaceState(null, '', `/j/${code}`); }
    state = m; render(); apple?.setTarget(m.target); return;
  }
  if (m.type === 'welcome') return onWelcome(m);
  if (m.type === 'error') return toast(m.message);
  if (m.type === 'added') {
    $('q').value = '';
    $('results').replaceChildren();
    return toast(m.missing.length ? `« ${m.title} » ajouté, mais introuvable sur ${m.missing.join(' et ')}` : `« ${m.title} » ajouté`);
  }
  if (m.type === 'lookup') {
    const command = viaExtension ? extensionCommand : appleCommand;
    return command('catalog', m.query).then((r) => send({ type: 'lookup-result', id: m.id, songs: r?.songs ?? [] }));
  }
  if (m.type === 'devices') return showDevices(m);
  if (m.type === 'apple-elsewhere') {
    stopApple();
    return toast('Apple Music joue maintenant depuis un autre onglet.');
  }
  if (m.type === 'gone' || m.type === 'kicked') {
    left = true;
    ws.close();
    stopApple();
    goHome(m.type === 'gone' ? 'Ce jam n’existe pas ou plus. Demande un nouveau lien.' : 'Le créateur du jam t’en a retiré.');
  }
}

function onWelcome(m) {
  myId = m.id;
  // Retour de la connexion Spotify, confirmé par le serveur (jamais par l'adresse).
  if (config.flash?.spotify === code) { config.flash = null; pending = null; send({ type: 'service', service: 'spotify' }); return; }
  const wanted = pending;
  pending = null;
  if (wanted === 'spotify') return useSpotify();
  if (wanted === 'apple' && !apple) return useApple();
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
  stopApple();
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
      el('li', {}, el('a', { href: '/jam-apple-music.zip', download: 'jam-apple-music.zip', textContent: 'Télécharge l’extension' }), ', puis décompresse-la : sur Windows, clic droit et « Extraire tout » ; sur Mac, double-clic.'),
      el('li', {}, 'Ouvre un nouvel onglet à l’adresse ', el('code', { textContent: 'chrome://extensions' }), ' et active « Mode développeur » en haut à droite.'),
      el('li', { textContent: 'Clique « Charger l’extension non empaquetée » et choisis le dossier jam-apple-music, celui où se trouve manifest.json.' }),
      el('li', { textContent: 'Reviens ici : la suite se lance toute seule.' })),
    copyButton('Copier chrome://extensions', 'chrome://extensions', 'Adresse copiée, colle-la dans un nouvel onglet.'));
}
// L'extension n'apparaît qu'après un rechargement : on le fait au retour sur la page.
document.addEventListener('visibilitychange', () => {
  if (waitingForExtension && !document.hidden) location.reload();
});

$('use-spotify').onclick = useSpotify;
$('use-apple').onclick = useApple;

let lastStatus = null;
function startApple(ext) {
  stopApple();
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
  apple.setOffset(me()?.offsetMs ?? 0);
  if (state) apple.setTarget(state.target);
}
function stopApple() {
  apple?.stop();
  apple = null;
  lastStatus = null;
}

$('change-service').onclick = () => { choosing = true; render(); };

// ---------- Mon lecteur ----------

const ALERTS = {
  unavailable: 'Ce titre n’existe pas sur ton service. On te reprend au prochain.',
  detached: 'Tu as mis pause ou changé de titre de ton côté.',
  'no-device': 'Ouvre Spotify et lance n’importe quel titre : le jam prend le relais.',
};
const CALM = ['ok', 'idle', 'paused', 'starting', 'busy', 'not-ready'];
const PEOPLE = {
  idle: 'prêt', paused: 'en pause', starting: 'arrive…', busy: 'arrive…', 'not-ready': 'arrive…', unavailable: 'titre absent', detached: 'en pause de son côté',
  'no-device': 'doit ouvrir Spotify', 'no-tab': 'doit ouvrir Apple Music', 'signed-out': 'doit se connecter', gesture: 'son bloqué', premium: 'sans Premium',
};
const statusOf = (m) => (!m.service ? 'choisit son service'
  : m.status === 'ok' ? (Math.abs(m.driftMs) < 1000 ? 'en rythme' : 'se recale…') : PEOPLE[m.status] ?? 'a un souci');

function fixFor(m) {
  if (m.status === 'detached') return ['Rejoindre le groupe', rejoin];
  if (m.status === 'auth') return ['Reconnecter Spotify', () => { location.href = `/auth/spotify/login?room=${code}`; }];
  if (m.status === 'no-device') return ['Ouvrir Spotify', () => window.open(state.target.track?.spotify?.url ?? 'https://open.spotify.com', '_blank', 'noopener')];
  if (['no-tab', 'signed-out'].includes(m.status)) return ['Ouvrir Apple Music', () => extensionCommand('open')];
  if (m.status === 'gesture') return ['Activer le son', async () => { if (viaExtension) { await extensionCommand('open'); toast('Appuie une fois sur lecture dans l’onglet Apple Music.'); } rejoin(); }];
  if (m.status === 'error') return ['Réessayer', rejoin];
  // Page rechargée : le navigateur exige un clic pour relancer le son.
  if (m.service === 'apple' && !apple) return ['Écouter ici', useApple];
  return null;
}
function rejoin() { apple ? apple.rejoin() : send({ type: 'rejoin' }); }

let devicesFor = null;
function renderMe(m) {
  $('setup').hidden = Boolean(m?.service) && !choosing;
  const silent = m?.service === 'apple' && !apple;
  $('alert').hidden = !m?.service || choosing || (CALM.includes(m.status) && !silent);
  if (!m?.service) { devicesFor = null; return; }
  $('alert-text').textContent = silent ? 'Le son n’est pas lancé dans cet onglet.' : ALERTS[m.status] ?? m.message ?? '';
  const fix = fixFor(m);
  $('fix').hidden = !fix;
  if (fix) { $('fix').textContent = fix[0]; $('fix').onclick = fix[1]; }
  if (document.activeElement !== $('offset')) showOffset(m.offsetMs);
  $('device-row').hidden = m.service !== 'spotify' || $('device').options.length < 2;
  const key = m.service === 'spotify' ? `${m.device}|${m.status === 'no-device'}` : null;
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
  apple?.setOffset(ms);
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

function renderQueue() {
  const used = new Set(state.members.map((m) => m.service).filter(Boolean));
  $('queue-card').hidden = !state.queue.length;
  $('queue').replaceChildren(...state.queue.map((t) => {
    const missing = [...used].filter((s) => !t[s]).map((s) => SERVICE_NAMES[s]);
    return el('li', {}, cover(t),
      el('div', {}, el('strong', { textContent: t.title }), el('span', { textContent: `${t.artist}, ajouté par ${t.addedBy}` }),
        missing.length ? el('span', { className: 'missing', textContent: `Introuvable sur ${missing.join(' et ')}` }) : null),
      el('div', { className: 'acts' },
        el('button', { className: 'quiet', textContent: 'Lire', ariaLabel: `Lire ${t.title} maintenant`, onclick: () => send({ type: 'play-now', id: t.id }) }),
        el('button', { className: 'quiet', textContent: 'Retirer', ariaLabel: `Retirer ${t.title}`, onclick: () => send({ type: 'remove', id: t.id }) })));
  }));
}

let queueKey = '';
function render() {
  const { target, queue, members } = state;
  const t = target.track;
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
  if (key !== queueKey) { queueKey = key; renderQueue(); }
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
$('invite').onclick = async () => {
  const url = `${location.origin}/j/${code}`;
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: 'Rejoins mon jam', url });
    else await copy(url, 'Lien copié, envoie-le à tes amis.');
  } catch (e) {
    if (e.name !== 'AbortError') toast(url);
  }
};
$('leave').onclick = () => {
  left = true;
  config.spotifyConnected = false; // le serveur oublie l'autorisation
  send({ type: 'leave' });
  stopApple();
  goHome();
};

let searchTimer;
let searchRun = 0;
$('q').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(search, 450); };
async function search() {
  const q = $('q').value.trim();
  const run = ++searchRun;
  const note = (text) => { $('search-note').textContent = text ?? ''; $('search-note').hidden = !text; };
  if (q.length < 2) { $('results').replaceChildren(); return note(); }
  try {
    const res = await fetch(`/api/search?${new URLSearchParams({ room: code, q })}`);
    const { tracks, error } = await res.json();
    if (run !== searchRun) return;
    if (error) throw new Error(error);
    note(tracks.length ? null : 'Aucun résultat.');
    $('results').replaceChildren(...tracks.map((t) => el('li', {}, cover(t),
      el('div', {}, el('strong', { textContent: t.title }), el('span', { textContent: `${t.artist}, ${time(t.durationMs)}` })),
      el('button', { textContent: 'Ajouter', ariaLabel: `Ajouter ${t.title}`, onclick: (e) => { e.target.disabled = true; send({ type: 'add', key: t.key }); setTimeout(() => { e.target.disabled = false; }, 3000); } }))));
  } catch (e) {
    if (run === searchRun) { $('results').replaceChildren(); note(e.message); }
  }
}

// ---------- Accueil ----------

async function loadConfig() {
  config = await (await fetch('/api/config')).json();
}

function showHome() {
  $('home-title').textContent = code ? 'Rejoins le jam. Tu écoutes sur :' : 'Crée un jam. Tu écoutes sur :';
  $('home-lede').textContent = code ? 'Tu es invité à écouter de la musique en direct avec tes amis.' : 'Un jam entre Spotify et Apple Music.';
  $('join-row').hidden = Boolean(code);
  $('room').hidden = true;
  $('home').hidden = false;
}

function goHome(message) {
  history.replaceState(null, '', '/');
  tab.set(null);
  code = state = null;
  waitingForExtension = false;
  showHome();
  if (message) toast(message);
}

function enter(c, service = null) {
  code = c;
  left = false;
  pending = service;
  tab.set({ code, service });
  history.replaceState(null, '', `/j/${code}`);
  $('home').hidden = true;
  $('room').hidden = false;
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
  if (code && before.code === code) return enter(code, before.service === 'apple' ? 'apple' : null);
  showHome();
}

frame();
start().catch(() => toast('Le serveur ne répond pas.'));
