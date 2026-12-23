// Pont entre la page du jam et l'extension. Inactif sur tout autre site.
if (document.querySelector('meta[name="jam-app"]')) {
  document.documentElement.dataset.jamExtension = chrome.runtime.getManifest().version;
  // Le canal est lié à ce document. Fermer l'onglet déconnecte aussi le lecteur.
  document.documentElement.dataset.jamAudio = '1';
  window.addEventListener('message', async (e) => {
    if (e.source !== window || e.origin !== location.origin || e.data?.jam !== 'audio' || !e.ports[0]) return;
    const page = e.ports[0];
    try {
      const opened = await chrome.runtime.sendMessage({ cmd: 'audio-open' });
      if (!opened?.ok) throw new Error();
      const audio = chrome.runtime.connect({ name: 'jam-audio' });
      const close = () => {
        window.removeEventListener('pagehide', close);
        audio.disconnect();
        page.close();
      };
      window.addEventListener('pagehide', close);
      audio.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        window.removeEventListener('pagehide', close);
        page.postMessage({ type: 'closed' });
        page.close();
      });
      audio.onMessage.addListener((data) => page.postMessage(data));
      page.onmessage = ({ data }) => {
        if (data?.type === 'destroy') close();
        else audio.postMessage(data);
      };
    } catch { page.postMessage({ type: 'error' }); page.close(); }
  });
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
