import { appleCommand } from './apple-command.js';
import { details, verdict } from './verdict.js';

const $ = (id) => document.getElementById(id);

// ---------- Jam ----------

const ask = (popup, more) => chrome.runtime.sendMessage({ popup, ...more });

const STATUS = {
  idle: 'Prêt. La musique partira avec le prochain titre.',
  paused: 'Le jam est en pause.',
  starting: 'Ça arrive…',
  ok: 'En rythme avec les autres.',
  unavailable: 'Ce titre n’existe pas sur ton service. On te reprend au prochain.',
  detached: 'Tu as mis pause ou changé de titre de ton côté.',
  gesture: 'Chrome bloque le son. Appuie une fois sur lecture dans l’onglet Apple Music.',
  login: 'Il reste à connecter ton compte Spotify.',
  auth: 'Spotify demande de te reconnecter.',
  'no-device': 'Ouvre ton app Spotify et lance n’importe quel titre : le jam prend le relais.',
  restricted: 'Apple Music bloque ce titre explicite. La vérification ci-dessous dit pourquoi.',
};
const FIX = {
  login: ['Connecter Spotify', 'login'],
  auth: ['Connecter Spotify', 'login'],
  'no-device': ['Ouvrir Spotify', 'spotify'],
  detached: ['Rejoindre le groupe', 'rejoin'],
  error: ['Réessayer', 'rejoin'],
  gesture: ['Ouvrir Apple Music', 'open'],
  'no-tab': ['Ouvrir Apple Music', 'open'],
  'signed-out': ['Ouvrir Apple Music', 'open'],
};

function showError(text) {
  $('join-error').textContent = text ?? '';
  $('join-error').hidden = !text;
}

function show(view) {
  $('join').hidden = view.active;
  $('jam').hidden = !view.active;
  const spotify = view.active && view.service === 'spotify';
  $('explicit').hidden = spotify;
  $('hint').textContent = spotify ? 'Le son sort de ton app Spotify. Tu peux fermer cette fenêtre et le site.' : 'Garde l’onglet Apple Music ouvert : c’est lui qui joue le son.';
  if (!view.active) return showError(view.error);
  $('heading').textContent = !view.connected ? 'Connexion au jam…' : view.people > 1 ? `Jam à ${view.people}` : 'Jam rejoint';
  $('song').textContent = view.track?.title ?? 'Aucun titre pour l’instant';
  $('artist').textContent = view.track?.artist ?? '';
  const art = /^https:\/\//.test(view.track?.artwork ?? '') ? view.track.artwork : null;
  $('artwork').hidden = !art;
  if (art && $('artwork').src !== art) $('artwork').src = art;
  $('status').textContent = STATUS[view.status] ?? view.message ?? 'Un instant…';
  const [label, action] = FIX[view.status] ?? [];
  $('fix').hidden = !label;
  $('fix').textContent = label ?? '';
  $('fix').onclick = () => ask(action);
}

$('join').onsubmit = async (e) => {
  e.preventDefault();
  $('go').disabled = true;
  const r = await ask('join', { invite: $('invite').value, name: $('name').value, service: $('join').elements.service.value });
  $('go').disabled = false;
  if (r.error) showError(r.error);
  else show(r.view);
};
$('leave').onclick = async () => {
  const r = await ask('leave');
  if (r.view) show(r.view);
};
chrome.runtime.onMessage.addListener((m) => { if (m.jamView) show(m.jamView); });

chrome.storage.local.get(['name', 'service']).then(({ name, service }) => {
  $('name').value = name ?? '';
  if (service) $('join').elements.service.value = service;
});
ask('view').then(({ view }) => {
  show(view ?? { active: false });
  if (!view?.active) $('invite').focus();
});

// ---------- Titres explicites ----------

async function check() {
  const tabs = await chrome.tabs.query({ url: 'https://music.apple.com/*' });
  const tab = tabs.find((t) => t.audible) ?? tabs[0];
  if (!tab) return { error: 'no-tab' };
  const [out] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: appleCommand, args: ['check', {}] });
  return out?.result ?? { error: 'not-ready' };
}

async function run() {
  $('again').disabled = true;
  const r = await check().catch((e) => ({ error: 'error', message: String(e?.message ?? e).slice(0, 200) }));
  const { title, text } = verdict(r);
  $('title').textContent = title;
  $('text').textContent = text;
  $('details').textContent = details(r, chrome.runtime.getManifest().version);
  $('details').hidden = $('copy').hidden = false;
  $('again').disabled = false;
}

$('again').onclick = run;
$('copy').onclick = async () => {
  await navigator.clipboard.writeText($('details').textContent);
  $('copy').textContent = 'Copié';
};
$('explicit').ontoggle = () => { if ($('explicit').open) run(); };
