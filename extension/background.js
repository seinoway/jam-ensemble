import { appleCommand } from './apple-command.js';

const APPLE = 'https://music.apple.com/';
const COMMANDS = new Set(['open', 'prepare', 'start', 'pause', 'seek', 'read', 'catalog']);

async function appleTab() {
  const tabs = await chrome.tabs.query({ url: `${APPLE}*` });
  return tabs.find((t) => t.audible) ?? tabs[0] ?? null;
}

// Un seul site peut piloter la musique : celui où tu as cliqué sur l'icône.
chrome.action.onClicked.addListener(async (tab) => {
  let origin;
  try { origin = new URL(tab.url).origin; } catch { return; }
  await chrome.storage.local.set({ origin });
  await chrome.action.setBadgeText({ tabId: tab.id, text: 'OK' });
});

async function run({ cmd, args }, sender) {
  const { origin } = await chrome.storage.local.get('origin');
  if (!origin || sender.origin !== origin) return { error: 'not-approved' };
  if (!COMMANDS.has(cmd)) return { error: 'error', message: 'Commande inconnue' };
  const tab = await appleTab();
  if (cmd === 'open') {
    if (tab) await chrome.tabs.update(tab.id, { active: true });
    else await chrome.tabs.create({ url: APPLE });
    return { ok: true };
  }
  if (!tab) return { error: 'no-tab' };
  const [out] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, world: 'MAIN', func: appleCommand, args: [cmd, args ?? {}],
  });
  return out?.result ?? { error: 'not-ready' };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  run(msg, sender).then(reply, (e) => reply({ error: 'error', message: String(e?.message ?? e) }));
  return true;
});
