// Armazenamento do PWA: um único registro e uma transação de leitura/escrita por alteração evitam
// perder lançamentos quando duas janelas usam a mesma carteira.
const listeners = new Set();
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('wallet-local-v1') : null;
let opening;
function database() {
  if (!opening) opening = new Promise((resolve, reject) => {
    const request = indexedDB.open('wallet-local-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('settings');
    request.onerror = () => { opening = null; reject(request.error); };
    request.onblocked = () => { opening = null; reject(new Error('Feche as outras janelas da Wallet e tente novamente.')); };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); opening = null; };
      resolve(db);
    };
  });
  return opening;
}
function notify(keys) { for (const listener of listeners) listener(keys); }
if (channel) channel.onmessage = event => { if (Array.isArray(event.data)) notify(event.data); };

export const armazenamento = {
  async get() {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('settings', 'readonly');
      const request = tx.objectStore('settings').get('state');
      tx.oncomplete = () => resolve(request.result ?? {});
      tx.onabort = () => reject(tx.error || new Error('Não foi possível ler a carteira.'));
      tx.onerror = () => {};
    });
  },
  async update(updater) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('settings', 'readwrite');
      const objectStore = tx.objectStore('settings');
      let result, keys = [], error;
      const request = objectStore.get('state');
      request.onsuccess = () => {
        try {
          const previous = request.result ?? {};
          const patch = updater(previous);
          if (!patch || typeof patch.then === 'function') throw new Error('Alteração inválida.');
          result = { ...previous, ...patch };
          keys = Object.keys(patch);
          objectStore.put(result, 'state');
        } catch (caught) { error = caught; tx.abort(); }
      };
      tx.oncomplete = () => { notify(keys); channel?.postMessage(keys); resolve(result); };
      tx.onabort = () => reject(error || tx.error || new Error('Não foi possível salvar. Confira o armazenamento do aparelho.'));
      tx.onerror = () => {};
    });
  },
  set(patch) { return this.update(() => patch); },
  subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
};
