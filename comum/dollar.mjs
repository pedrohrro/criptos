const API = 'https://economia.awesomeapi.com.br/json/last/USD-BRL';
export const DOLLAR_REFRESH_MS = 60000;

export function normalizeDollar(data, observedAt = Date.now()) {
  const item = data?.USDBRL;
  const price = Number(item?.bid), eventAt = Number(item?.timestamp) * 1000;
  if (item?.code !== 'USD' || item?.codein !== 'BRL' || !Number.isFinite(price) || price <= 0 ||
      !Number.isSafeInteger(observedAt) || observedAt <= 0 || !Number.isSafeInteger(eventAt) ||
      eventAt <= 0 || eventAt > observedAt + 5000) return null;
  return { price, eventAt, observedAt };
}

export function readDollarCache(value, now = Date.now()) {
  if (value?.version !== 1 || !Number.isFinite(value.price) || value.price <= 0 ||
      !Number.isSafeInteger(value.eventAt) || value.eventAt <= 0 ||
      !Number.isSafeInteger(value.observedAt) || value.observedAt <= 0 ||
      value.eventAt > value.observedAt + 5000 || value.observedAt > now + 5000) return null;
  return { price: value.price, eventAt: value.eventAt, observedAt: value.observedAt };
}

// Dólar comercial independente das criptos: falhas não interrompem a carteira.
// Sem chave de API, o provedor mantém as respostas em cache por um minuto.
export function startDollar({ initial = null, onChange, onCache }) {
  let quote = initial, failed = false, stopped = false, request, timer;
  let nextFetch = quote ? quote.observedAt + DOLLAR_REFRESH_MS : 0;
  function emit() { if (!stopped) onChange({ quote, failed }); }
  function schedule() {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(refresh, Math.max(1000, nextFetch - Date.now()));
  }
  async function refresh() {
    if (stopped || request) return;
    if (!navigator.onLine) { emit(); return; }
    if (Date.now() < nextFetch) { schedule(); return; }
    const controller = new AbortController();
    request = controller;
    const timeout = setTimeout(() => controller.abort(), 8000);
    nextFetch = Date.now() + DOLLAR_REFRESH_MS;
    try {
      const response = await fetch(API, { signal: controller.signal, cache: 'no-store', credentials: 'omit' });
      if (!response.ok) {
        if (response.status === 429) {
          const retry = response.headers.get('Retry-After');
          const delay = Number(retry);
          const retryAt = Number.isFinite(delay) ? Date.now() + delay * 1000 : Date.parse(retry);
          if (Number.isFinite(retryAt)) nextFetch = Math.max(nextFetch, retryAt);
        }
        throw new Error(`HTTP ${response.status}`);
      }
      const next = normalizeDollar(await response.json());
      if (!next) throw new Error('Cotação USD/BRL inválida.');
      if (stopped) return;
      if (quote && next.eventAt < quote.eventAt) throw new Error('Cotação USD/BRL anterior ao cache.');
      quote = next;
      failed = false;
      onCache?.({ version: 1, ...quote });
    } catch { failed = true; }
    finally {
      clearTimeout(timeout);
      request = undefined;
      emit();
      schedule();
    }
  }
  function offline() { request?.abort(); emit(); }
  window.addEventListener('online', refresh);
  window.addEventListener('offline', offline);
  emit();
  void refresh();
  return () => {
    stopped = true;
    clearTimeout(timer);
    request?.abort();
    window.removeEventListener('online', refresh);
    window.removeEventListener('offline', offline);
  };
}
