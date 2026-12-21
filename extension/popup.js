import { appleCommand } from './apple-command.js';
import { details, verdict } from './verdict.js';

const $ = (id) => document.getElementById(id);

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
run();
