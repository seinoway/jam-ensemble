// Pont entre la page du jam et l'extension. Inactif sur tout autre site.
if (document.querySelector('meta[name="jam-app"]')) {
  document.documentElement.dataset.jamExtension = chrome.runtime.getManifest().version;
  window.addEventListener('message', async (e) => {
    if (e.source !== window || e.origin !== location.origin || e.data?.jam !== 'command') return;
    const { id, cmd, args } = e.data;
    let result;
    try {
      result = await chrome.runtime.sendMessage({ cmd, args });
    } catch {
      result = { error: 'error', message: 'Extension rechargée : actualise cette page.' };
    }
    window.postMessage({ jam: 'reply', id, result }, location.origin);
  });
  window.postMessage({ jam: 'hello' }, location.origin);
}
