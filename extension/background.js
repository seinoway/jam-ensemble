import { appleCommand } from './apple-command.js';
import { Jam, parseInvite } from './jam.js';

const APPLE = 'https://music.apple.com/';
const COMMANDS = new Set(['open', 'prepare', 'start', 'pause', 'seek', 'read', 'catalog', 'library', 'current', 'spotify', 'audio-open']);
const PLAYBACK = new Set(['prepare', 'start', 'pause', 'seek']);

// Seuls les sites écrits dans le manifeste peuvent piloter la musique.
const siteOf = (url) => { const u = new URL(url); return `${u.protocol}//${u.hostname}`; };
const SITES = chrome.runtime.getManifest().content_scripts[0].matches.map((m) => siteOf(m.replace(/\*$/, '')));

async function appleTab() {
  const tabs = await chrome.tabs.query({ url: `${APPLE}*` });
  return tabs.find((t) => t.audible) ?? tabs[0] ?? null;
}

async function openApple() {
  const tab = await appleTab();
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else await chrome.tabs.create({ url: APPLE });
}

async function command(cmd, args) {
  const tab = await appleTab();
  if (!tab) return { error: 'no-tab' };
  const [out] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, world: 'MAIN', func: appleCommand, args: [cmd, args ?? {}],
  });
  return out?.result ?? { error: 'not-ready' };
}

// ---------- Jam rejoint par code ----------

const ALARM = 'jam';
const NEEDS_YOU = ['login', 'auth', 'no-device', 'premium', 'not-allowed', 'no-tab', 'signed-out', 'gesture', 'detached', 'restricted', 'error'];

const openLogin = (site) => chrome.tabs.create({ url: `${site}/extension-spotify` });

const jam = new Jam({
  command,
  onLogin: openLogin,
  // Oublié à la fermeture du navigateur : la musique ne repart pas toute seule ensuite.
  save: async (info) => {
    if (info) {
      await chrome.storage.session.set({ jam: info });
      await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
    } else {
      await chrome.storage.session.remove('jam');
      await chrome.alarms.clear(ALARM);
    }
  },
  onChange: () => {
    const { active, status } = jam.view;
    chrome.action.setBadgeBackgroundColor({ color: '#C9321B' });
    chrome.action.setBadgeText({ text: active && NEEDS_YOU.includes(status) ? '!' : '' });
    chrome.runtime.sendMessage({ jamView: jam.view }).catch(() => {}); // fenêtre fermée
  },
});

// Si Chrome arrête quand même l'extension, l'alarme la relance et le jam reprend ici.
chrome.alarms.onAlarm.addListener(() => {});
const ready = chrome.storage.session.get('jam').then(({ jam: info }) => info && jam.start(info)).catch(console.error);

const randomKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replaceAll('+', '-').replaceAll('/', '_');

async function fromPopup({ popup, invite, name, service: wanted }) {
  await ready;
  if (popup === 'join') {
    const found = parseInvite(invite, SITES);
    if (!found) return { error: 'Ce code n’est pas valable. Colle les 10 caractères, ou le lien d’invitation entier.' };
    const cleanName = String(name ?? '').trim().slice(0, 24);
    const service = wanted === 'spotify' ? 'spotify' : 'apple';
    await chrome.storage.local.set({ name: cleanName, service });
    await jam.start({ ...found, name: cleanName, key: randomKey(), service });
    // En arrière-plan : au premier plan, il fermerait la fenêtre de l'extension.
    if (service === 'apple' && !(await appleTab())) await chrome.tabs.create({ url: APPLE, active: false });
  }
  if (popup === 'leave') await jam.leave();
  if (popup === 'rejoin') jam.rejoin();
  if (popup === 'open') await openApple();
  if (popup === 'login' && jam.site) await openLogin(jam.site);
  if (popup === 'spotify') await chrome.tabs.create({ url: 'https://open.spotify.com/' });
  return { view: jam.view };
}

// ---------- Commandes de la page du jam ----------

// Chrome ferme le document après 30 s de silence. Deux onglets peuvent en
// demander un en même temps, mais il n'y en a qu'un par profil.
let opening;
async function openAudio() {
  const url = chrome.runtime.getURL('audio.html');
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] });
  if (!contexts.length) await chrome.offscreen.createDocument({
    url, reasons: ['AUDIO_PLAYBACK'],
    justification: 'Continuer la lecture Spotify demandée dans Jam quand son onglet passe en arrière-plan.',
  });
  return { ok: true };
}

async function fromPage({ cmd, args }, sender) {
  if (!sender.origin || !SITES.includes(siteOf(sender.origin))) return { error: 'not-approved' };
  if (!COMMANDS.has(cmd)) return { error: 'error', message: 'Commande inconnue' };
  if (cmd === 'audio-open') {
    if (!sender.tab || sender.frameId !== 0 || !chrome.offscreen) return { error: 'not-approved' };
    opening ??= openAudio().finally(() => { opening = null; });
    return opening;
  }
  if (cmd === 'open') { await openApple(); return { ok: true }; }
  await ready;
  if (cmd === 'spotify') {
    const message = await jam.claim(String(args?.token ?? ''));
    return message ? { error: 'error', message } : { ok: true };
  }
  // Un seul pilote à la fois : le jam rejoint par code garde la main.
  if (jam.service === 'apple' && PLAYBACK.has(cmd)) {
    if (cmd === 'pause') return { ok: true };
    return { error: 'error', message: 'L’extension suit déjà un jam. Pour écouter depuis cette page, clique sur l’icône Jam, puis « Quitter ».' };
  }
  return command(cmd, args);
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  // La fenêtre de l'extension, et elle seule, peut rejoindre ou quitter un jam.
  const popup = sender.url?.startsWith(chrome.runtime.getURL('popup.html'));
  (popup ? fromPopup(msg) : fromPage(msg, sender))
    .then(reply, (e) => reply({ error: popup ? 'L’extension a eu un souci, réessaie.' : 'error', message: String(e?.message ?? e) }));
  return true;
});
