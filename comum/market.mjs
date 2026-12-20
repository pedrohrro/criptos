import { normalizeTicker, SYMBOLS } from './model.mjs';

const REST = `https://data-api.binance.vision/api/v3/ticker/24hr?type=MINI&symbols=${encodeURIComponent(JSON.stringify(SYMBOLS))}`;
const STREAM = `wss://data-stream.binance.vision/stream?streams=${SYMBOLS.map(symbol => `${symbol.toLowerCase()}@miniTicker`).join('/')}`;

// Vive apenas enquanto o popup está aberto: nenhum processo ou polling em segundo plano.
export function startMarket({ initial = {}, onChange }) {
  const tickers = { ...initial };
  let socket;
  let stopped = false;
  let reconnectTimer;
  let retry = 0;
  let request;
  let nextFetch = 0;
  let lastStream = 0;
  let lastRest = 0;
  let connectedAt = 0;

  function emit() {
    if (!stopped) onChange({ tickers, lastStream, lastRest, connected: socket?.readyState === WebSocket.OPEN });
  }

  function accept(data) {
    const ticker = normalizeTicker(data);
    if (!ticker) return;
    // Um snapshot REST atrasado não pode substituir um evento mais recente do socket.
    const previous = tickers[ticker.symbol];
    if (previous && previous.eventAt > ticker.eventAt) return;
    tickers[ticker.symbol] = ticker;
  }

  async function snapshot() {
    if (stopped || request || Date.now() < nextFetch || !navigator.onLine) return;
    request = new AbortController();
    const timeout = setTimeout(() => request?.abort(), 8000);
    nextFetch = Date.now() + 5000;
    try {
      const response = await fetch(REST, { signal: request.signal, cache: 'no-store', credentials: 'omit' });
      if (!response.ok) {
        if (response.status === 429 || response.status === 418) {
          const delay = Number(response.headers.get('Retry-After'));
          nextFetch = Date.now() + Math.max(60, Number.isFinite(delay) ? delay : 60) * 1000;
        }
        throw new Error(`HTTP ${response.status}`);
      }
      const data = await response.json();
      if (!Array.isArray(data) || !SYMBOLS.every(symbol => data.some(row => row.symbol === symbol && normalizeTicker(row)))) {
        throw new Error('Cotações incompletas');
      }
      if (stopped) return;
      data.forEach(accept);
      lastRest = Date.now();
      nextFetch = lastRest + (socket?.readyState === WebSocket.OPEN ? 20_000 : 5000);
    } catch {
      // Mantém os últimos preços; a UI informa a falta de atualização.
    } finally {
      clearTimeout(timeout);
      request = undefined;
      emit();
    }
  }

  function connect() {
    if (stopped || !navigator.onLine) return;
    clearTimeout(reconnectTimer);
    const current = new WebSocket(STREAM);
    socket = current;
    connectedAt = Date.now();
    current.onopen = () => { retry = 0; connectedAt = Date.now(); emit(); };
    current.onmessage = event => {
      if (socket !== current || stopped) return;
      try {
        const message = JSON.parse(event.data);
        if (message.data?.e === 'serverShutdown') { current.close(); return; }
        if (!normalizeTicker(message.data)) return;
        accept(message.data);
        lastStream = Date.now();
        emit();
      } catch { /* Mensagem inválida não apaga a última cotação. */ }
    };
    current.onerror = () => current.close();
    current.onclose = () => {
      if (socket !== current || stopped) return;
      socket = undefined;
      emit();
      reconnectTimer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** retry++));
    };
  }

  function online() { if (!socket) connect(); snapshot(); }
  function offline() { socket?.close(); emit(); }
  window.addEventListener('online', online);
  window.addEventListener('offline', offline);
  connect();
  snapshot();
  const heartbeat = setInterval(() => {
    snapshot();
    if (socket && Date.now() - Math.max(connectedAt, lastStream) > 30_000) socket.close();
    emit();
  }, 1000);

  return () => {
    stopped = true;
    clearInterval(heartbeat);
    clearTimeout(reconnectTimer);
    request?.abort();
    socket?.close();
    window.removeEventListener('online', online);
    window.removeEventListener('offline', offline);
  };
}
