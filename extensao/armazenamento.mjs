// Armazenamento da extensão: chrome.storage.local, com a mesma interface do PWA
// (get, update, set, subscribe). O update roda sob um lock para duas janelas
// abertas não perderem lançamentos uma da outra.
const area = () => chrome.storage.local;

export const armazenamento = {
  get() { return area().get(null); },
  update(updater) {
    return navigator.locks.request('cripto-wallet', async () => {
      const previous = await area().get(null);
      const patch = updater(previous);
      if (!patch || typeof patch.then === 'function') throw new Error('Alteração inválida.');
      await area().set(patch);
      return { ...previous, ...patch };
    });
  },
  // Rascunho e caches: gravação direta, sem lock, como sempre foi na extensão.
  set(patch) { return area().set(patch); },
  subscribe(listener) {
    const ouvir = (changes, name) => { if (name === 'local') listener(Object.keys(changes)); };
    chrome.storage.onChanged.addListener(ouvir);
    return () => chrome.storage.onChanged.removeListener(ouvir);
  },
};
