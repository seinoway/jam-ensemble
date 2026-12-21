const $ = (id) => document.getElementById(id);
const { redirectUri } = await (await fetch('/api/config')).json();
$('uri').textContent = redirectUri;
$('copy-uri').onclick = async () => {
  try { await navigator.clipboard.writeText(redirectUri); } catch { getSelection().selectAllChildren($('uri')); return; }
  $('toast').textContent = 'Adresse copiée.';
  $('toast').hidden = false;
  setTimeout(() => { $('toast').hidden = true; }, 3000);
};
