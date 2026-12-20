export function registerApp() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(new URL('./sw.js', document.baseURI), { scope: './', updateViaCache: 'none' })
      .then(registration => {
        const update = () => { if (!document.hidden) void registration.update().catch(() => {}); };
        document.addEventListener('visibilitychange', update);
        // A versão nova só ativa quando todas as janelas antigas forem fechadas.
        // Nenhuma recarga automática interrompe lançamentos ou importações.
      }).catch(() => {});
  }, { once: true });
}
