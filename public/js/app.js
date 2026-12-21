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
    if (m.code !== code) { code = m.code; history.replaceState(null, '', `/j/${code}`); }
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
  if (config.flash?.spotify === code) { config.flash = null; send({ type: 'service', service: 'spotify' }); return; }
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

function help(...nodes) {
  $('setup-help').replaceChildren(...nodes);
  $('setup-help').hidden = !nodes.length;
}

$('use-spotify').onclick = () => {
  if (!config.spotifyReady) {
    return help(
      el('p', { textContent: 'Spotify n’est pas encore configuré sur ce serveur. Le propriétaire doit créer une app Spotify (voir README.md) et y déclarer exactement cette adresse de retour :' }),
      el('code', { textContent: config.redirectUri }),
    );
  }
  stopApple();
  choosing = false;
  if (config.spotifyConnected) send({ type: 'service', service: 'spotify' });
  else location.href = `/auth/spotify/login?room=${code}`;
};

$('use-apple').onclick = async () => {
  try {
    if (config.appleToken) {
      const mk = await loadMusicKit(config.appleToken);
      if (!mk.isAuthorized) await mk.authorize();
      return startApple(false);
    }
    if (hasExtension()) {
      const r = await extensionCommand('read', { id: null });
      if (['no-tab', 'signed-out', 'not-ready'].includes(r?.error)) await extensionCommand('open');
      return startApple(true);
    }
    help(
      el('p', { textContent: 'Sur ordinateur, avec Chrome, Edge ou Brave, installe l’extension fournie :' }),
      el('ol', {},
        el('li', {}, 'Ouvre ', el('code', { textContent: 'chrome://extensions' }), ' et active le « Mode développeur ».'),
        el('li', {}, 'Clique « Charger l’extension non empaquetée » et choisis le dossier ', el('code', { textContent: 'extension' }), ' du projet.'),
        el('li', { textContent: 'Connecte-toi sur music.apple.com, puis recharge cette page.' })),
      el('p', { textContent: 'C’est gratuit. Sur iPhone, Apple exige un compte développeur payant : utilise plutôt un ordinateur.' }),
    );
  } catch (e) {
    toast(`Apple Music : ${e?.message || e?.description || 'connexion impossible'}`);
  }
};

let lastStatus = null;
function startApple(ext) {
  stopApple();
  viaExtension = ext;
  choosing = false;
  help();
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

const STATUS = {
  idle: 'Prêt. En attente d’un titre.',
  paused: 'En pause avec le groupe.',
  starting: 'Lancement…',
  unavailable: 'Ce titre n’existe pas sur ton service. On te reprend au prochain.',
  detached: 'Tu as mis pause ou changé de titre de ton côté.',
};
const SHORT = {
  idle: 'prêt', paused: 'en pause', starting: 'se lance…', unavailable: 'titre absent', detached: 'à part',
  'no-device': 'Spotify fermé', 'no-tab': 'Apple Music fermé', gesture: 'son bloqué', 'signed-out': 'déconnecté',
  'not-approved': 'à autoriser', premium: 'sans Premium', auth: 'à reconnecter', 'not-allowed': 'non autorisé', busy: 'patiente…', 'not-ready': 'charge…',
};
const signed = (ms) => (Math.abs(ms) < 100 ? 'calé' : `${ms > 0 ? '+' : '−'}${(Math.abs(ms) / 1000).toLocaleString('fr', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} s`);

function fixFor(m) {
  if (m.status === 'detached') return ['Rejoindre le groupe', rejoin];
  if (m.status === 'auth') return ['Reconnecter Spotify', () => { location.href = `/auth/spotify/login?room=${code}`; }];
  if (m.status === 'no-device') return ['Ouvrir Spotify', () => window.open('https://open.spotify.com', '_blank', 'noopener')];
  if (['no-tab', 'signed-out'].includes(m.status)) return ['Ouvrir Apple Music', () => extensionCommand('open')];
  if (m.status === 'gesture') return ['Activer le son', async () => { if (viaExtension) { await extensionCommand('open'); toast('Appuie une fois sur lecture dans l’onglet Apple Music.'); } rejoin(); }];
  if (m.status === 'error') return ['Réessayer', rejoin];
  // Page rechargée : le navigateur exige un clic pour relancer le son.
  if (m.service === 'apple' && !apple) return ['Écouter ici', () => $('use-apple').click()];
  return null;
}
function rejoin() { apple ? apple.rejoin() : send({ type: 'rejoin' }); }

let devicesFor = null;
function renderMe(m) {
  $('setup').hidden = Boolean(m?.service) && !choosing;
  $('me').hidden = !m?.service;
  if (!m?.service) { devicesFor = null; return; }
  $('me-title').textContent = `Ton lecteur : ${SERVICE_NAMES[m.service]}`;
  const idleApple = m.service === 'apple' && !apple;
  $('me-status').textContent = idleApple ? 'Le son n’est pas lancé dans cet onglet.'
    : m.status === 'ok' ? `Synchronisé (${signed(m.driftMs)})${m.device ? `, sur ${m.device}` : ''}.`
      : m.message || STATUS[m.status] || '';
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

const lanes = new Map();
function renderLanes() {
  for (const [id, l] of lanes) if (!state.members.some((m) => m.id === id)) { l.row.remove(); lanes.delete(id); }
  for (const m of state.members) {
    let l = lanes.get(m.id);
    if (!l) {
      const name = el('b'); const text = el('em'); const fill = el('i'); const rail = el('div', { className: 'rail' }, fill);
      const kick = el('button', { className: 'kick', textContent: 'Exclure', onclick: () => {
        if (confirm(`Exclure ${name.textContent} ? Le lien d’invitation changera.`)) send({ type: 'kick', id: m.id });
      } });
      l = { row: el('div', { className: 'lane' }, name, text, kick, rail), kick, name, text, fill, rail };
      lanes.set(m.id, l);
      $('lanes').append(l.row);
    }
    l.name.replaceChildren(m.id === myId ? `${m.name} (toi)` : m.name, el('span', { textContent: m.service ? `  ${SERVICE_NAMES[m.service]}` : '' }));
    l.kick.hidden = state.owner !== myId || m.id === myId;
    l.text.textContent = !m.service ? 'choisit son service' : m.status === 'ok' ? signed(m.driftMs) : SHORT[m.status] ?? 'problème';
    l.text.className = m.service && !['ok', 'idle', 'paused', 'starting'].includes(m.status) ? 'warn' : '';
    l.rail.className = `rail ${m.status === 'ok' ? 'ok' : ''}`;
  }
}

function cover(t) {
  return t.artwork ? el('img', { src: t.artwork, alt: '', loading: 'lazy' }) : el('div', { className: 'blank' });
}

function renderQueue() {
  const used = new Set(state.members.map((m) => m.service).filter(Boolean));
  $('queue-empty').hidden = state.queue.length > 0;
  $('queue').replaceChildren(...state.queue.map((t, i) => {
    const missing = [...used].filter((s) => !t[s]).map((s) => SERVICE_NAMES[s]);
    return el('li', {}, cover(t),
      el('div', {}, el('strong', { textContent: t.title }), el('span', { textContent: t.artist }),
        el('span', { textContent: `Ajouté par ${t.addedBy}` }),
        missing.length ? el('span', { className: 'missing', textContent: `Introuvable sur ${missing.join(' et ')}` }) : null),
      el('div', { className: 'acts' },
        el('button', { className: 'quiet', textContent: 'Lire', ariaLabel: `Lire ${t.title} maintenant`, onclick: () => send({ type: 'play-now', id: t.id }) }),
        i > 0 ? el('button', { className: 'quiet', textContent: 'Monter', ariaLabel: `Monter ${t.title}`, onclick: () => send({ type: 'up', id: t.id }) }) : null,
        el('button', { className: 'quiet', textContent: 'Retirer', ariaLabel: `Retirer ${t.title}`, onclick: () => send({ type: 'remove', id: t.id }) })));
  }));
}

let queueKey = '';
function render() {
  const { target, queue, members } = state;
  const t = target.track;
  $('room-code').textContent = `${code.slice(0, 5)}-${code.slice(5)}`;
  $('track-title').textContent = t?.title ?? 'Rien pour l’instant';
  $('track-artist').textContent = t?.artist ?? 'Cherche un titre pour lancer le jam.';
  $('art').hidden = !t?.artwork;
  if (t?.artwork && $('art').src !== t.artwork) $('art').src = t.artwork;
  $('toggle').disabled = $('skip').disabled = $('seek').disabled = !t;
  $('toggle').textContent = target.playing ? 'Pause' : 'Lecture';
  $('total').textContent = time(t?.durationMs ?? 0);
  renderLanes();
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
    for (const m of state.members) {
      const live = m.status === 'ok' || (m.status === 'paused' && d);
      const p = live ? Math.max(0, pos + (m.status === 'ok' ? m.driftMs : 0)) : 0;
      lanes.get(m.id)?.fill.style.setProperty('transform', `scaleX(${d ? Math.min(1, p / d) : 0})`);
    }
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
    else { await navigator.clipboard.writeText(url); toast('Lien copié, envoie-le à tes amis.'); }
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

function goHome(message) {
  history.replaceState(null, '', '/');
  code = null;
  state = null;
  $('room').hidden = true;
  $('home').hidden = false;
  $('join-row').hidden = false;
  $('create').textContent = 'Créer un jam';
  if (message) toast(message);
}

function enter(c) {
  code = c;
  left = false;
  store.set('jam-name', $('name').value.trim() || store.get('jam-name') || '');
  if (!location.pathname.startsWith('/j/')) history.replaceState(null, '', `/j/${code}`);
  $('home').hidden = true;
  $('room').hidden = false;
  connect();
}

$('home-form').onsubmit = async (e) => {
  e.preventDefault();
  if (code) return enter(code); // arrivé par un lien d'invitation
  try {
    const res = await fetch('/api/rooms', { method: 'POST' });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    enter(body.code);
  } catch (err) { toast(err.message); }
};
$('join').onclick = () => {
  if (!$('home-form').reportValidity()) return;
  const c = $('code').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c.length !== 10) return toast('Le code fait 10 caractères.');
  enter(c);
};

async function start() {
  await loadConfig();
  if (config.flash?.error) toast(config.flash.error);
  $('name').value = store.get('jam-name') ?? '';
  const invited = /^\/j\/([A-Za-z0-9-]+)$/.exec(location.pathname)?.[1]?.replace(/-/g, '').toUpperCase();
  if (invited && store.get('jam-name')) return enter(invited);
  if (invited) {
    code = invited;
    $('join-row').hidden = true;
    $('create').textContent = `Rejoindre le jam ${invited}`;
  }
  $('home').hidden = false;
}

frame();
start().catch(() => toast('Le serveur ne répond pas.'));
