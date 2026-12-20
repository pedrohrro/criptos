import { COINS, SYMBOLS, parseAmount } from './model.mjs';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const INTERVAL_MS = 15 * 60 * 1000;
export const HISTORY_REFRESH_MS = 5 * 60 * 1000;
const API = 'https://data-api.binance.vision/api/v3/klines';
const partsFor = coin => coin === 'XLM' ? ['XLMUSDT', 'USDTBRL'] : [`${coin}BRL`];

function validPoints(points, fetchedAt) {
  return Array.isArray(points) && points.length >= 95 && points.length <= 97 &&
    points.every((point, index) => Array.isArray(point) && point.length === 2 &&
      Number.isSafeInteger(point[0]) && point[0] > 0 && point[0] <= fetchedAt &&
      Number.isFinite(point[1]) && point[1] > 0 &&
      (!index || point[0] - points[index - 1][0] === INTERVAL_MS)) &&
    points[0][0] <= fetchedAt - DAY_MS + INTERVAL_MS &&
    points.at(-1)[0] >= fetchedAt - INTERVAL_MS;
}

// Usa apenas candles fechados: as duas partes da XLM têm o mesmo instante.
// A ponta atual será acrescentada separadamente, com a cotação ao vivo.
export function normalizeHistory(rows, fetchedAt) {
  if (!Array.isArray(rows) || !Number.isSafeInteger(fetchedAt) || fetchedAt <= 0) throw new Error('Histórico inválido.');
  const points = [];
  for (const row of rows) {
    if (!Array.isArray(row)) throw new Error('Histórico inválido.');
    const start = Number(row[0]), end = Number(row[6]), price = Number(row[4]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end !== start + INTERVAL_MS - 1 ||
        !Number.isFinite(price) || price <= 0) throw new Error('Histórico inválido.');
    if (end <= fetchedAt && end > fetchedAt - DAY_MS) points.push([end, price]);
  }
  if (!validPoints(points, fetchedAt)) throw new Error('Histórico incompleto.');
  return { fetchedAt, points };
}

export function readHistoryCache(value, now = Date.now()) {
  if (value?.version !== 1 || !value.symbols) return {};
  return Object.fromEntries(SYMBOLS.flatMap(symbol => {
    const item = value.symbols[symbol];
    if (!item || !Number.isSafeInteger(item.fetchedAt) || item.fetchedAt > now + 5000 ||
        !validPoints(item.points, item.fetchedAt)) return [];
    return [[symbol, { fetchedAt: item.fetchedAt, points: item.points.map(point => [...point]) }]];
  }));
}

export function brlHistory(cache, quotes, now = Date.now(), online = true) {
  return Object.fromEntries(COINS.map(coin => {
    const symbols = partsFor(coin);
    const parts = symbols.map(symbol => cache[symbol]);
    if (parts.some(part => !part)) return [coin, null];
    let points = parts[0].points.map(point => [...point]);
    if (coin === 'XLM') {
      const rates = new Map(parts[1].points);
      points = points.filter(([at]) => rates.has(at)).map(([at, price]) => [at, price * rates.get(at)]);
    }
    if (points.length < 95 || points.some(([, price]) => !Number.isFinite(price) || price <= 0)) return [coin, null];
    const closedPoints = points;
    const fetchedAt = Math.min(...parts.map(part => part.fetchedAt));
    const quote = quotes[coin];
    const live = online && now - fetchedAt <= HISTORY_REFRESH_MS && now >= fetchedAt - 5000 &&
      quote && !quote.stale && quote.observedAt >= points.at(-1)[0] &&
      Number.isFinite(quote.open) && quote.open > 0;
    if (live) {
      const end = quote.observedAt, start = end - DAY_MS;
      points = points.filter(([at]) => at > start && at < end);
      // A abertura móvel de 24h mantém a linha e o percentual no mesmo período.
      points.unshift([start, quote.open]);
      points.push([end, quote.price]);
    }
    return [coin, { points, closedPoints, fetchedAt, stale: !live,
      change: live ? quote.change : (points.at(-1)[1] / points[0][1] - 1) * 100 }];
  }));
}

// Carteira sintética: a composição atual é aplicada aos preços históricos em BRL.
// Soma candles do mesmo instante, sem misturar as pontas móveis de cada ticker.
// Não representa aportes, retiradas nem as quantidades que existiam no passado.
export function walletHistory(positions, charts, quotes) {
  const holdings = COINS.map(coin => {
    const value = positions[coin]?.quantity;
    return { coin, quantity: typeof value === 'number' ? value : parseAmount(value) ?? 0 };
  });
  if (holdings.some(({ quantity }) => !Number.isFinite(quantity) || quantity < 0)) return null;
  const active = holdings.filter(({ quantity }) => quantity > 0);
  if (!active.length || active.some(({ coin }) => !charts[coin]?.closedPoints)) return null;
  const parts = active.map(({ coin, quantity }) => ({ coin, quantity, chart: charts[coin], prices: new Map(charts[coin].closedPoints) }));
  let points = parts[0].chart.closedPoints
    .filter(([at]) => parts.every(part => part.prices.has(at)))
    .map(([at]) => [at, parts.reduce((sum, part) => sum + part.quantity * part.prices.get(at), 0)]);
  if (points.length < 95 || points.some(([, value]) => !Number.isFinite(value) || value <= 0)) return null;
  const live = parts.every(({ coin, chart }) => !chart.stale && quotes[coin] && !quotes[coin].stale &&
    Number.isFinite(quotes[coin].price) && quotes[coin].price > 0 &&
    Number.isFinite(quotes[coin].open) && quotes[coin].open > 0 &&
    Number.isSafeInteger(quotes[coin].observedAt) && quotes[coin].observedAt >= points.at(-1)[0]);
  if (live) {
    const end = Math.min(...parts.map(({ coin }) => quotes[coin].observedAt));
    const start = end - DAY_MS;
    const weighted = field => parts.reduce((sum, { coin, quantity }) => sum + quantity * quotes[coin][field], 0);
    points = points.filter(([at]) => at > start && at < end);
    points.unshift([start, weighted('open')]);
    points.push([end, weighted('price')]);
  }
  return { points, fetchedAt: Math.min(...parts.map(({ chart }) => chart.fetchedAt)), stale: !live,
    change: (points.at(-1)[1] / points[0][1] - 1) * 100 };
}

export function sparklineGeometry(points, width = 120, height = 36, padding = 3) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const values = points.map(([, price]) => price);
  const min = Math.min(...values), max = Math.max(...values);
  const duration = points.at(-1)[0] - points[0][0];
  if (!Number.isFinite(min) || !Number.isFinite(max) || duration <= 0) return null;
  const coordinates = points.map(([at, price]) => [
    padding + (at - points[0][0]) / duration * (width - padding * 2),
    max === min ? height / 2 : padding + (max - price) / (max - min) * (height - padding * 2),
  ]);
  return { path: coordinates.map(([x, y], index) => `${index ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`).join(' '),
    baseline: coordinates[0][1], end: coordinates.at(-1), coordinates };
}

// Independente do ticker: uma falha nos gráficos não interrompe as cotações.
// Cache por cinco minutos, sem processo em segundo plano ou novas permissões.
export function startHistory({ initial = {}, onChange, onCache }) {
  let cache = { ...initial }, stopped = false, request, timer, blockedUntil = 0;
  const loading = new Set(), errors = new Set(), retryAt = {};
  function emit() { if (!stopped) onChange({ cache, loading: [...loading], errors: [...errors] }); }
  async function refresh() {
    const now = Date.now();
    if (stopped || request || !navigator.onLine || now < blockedUntil) return;
    const due = SYMBOLS.filter(symbol => now >= (retryAt[symbol] || 0) &&
      (!cache[symbol] || now - cache[symbol].fetchedAt >= HISTORY_REFRESH_MS));
    if (!due.length) return;
    const controller = new AbortController();
    request = controller;
    const timeout = setTimeout(() => controller.abort(), 10000);
    const start = Math.floor((now - DAY_MS) / INTERVAL_MS) * INTERVAL_MS;
    due.forEach(symbol => { loading.add(symbol); errors.delete(symbol); retryAt[symbol] = now + 60000; });
    emit();
    try {
      const results = await Promise.allSettled(due.map(async symbol => {
        const params = new URLSearchParams({ symbol, interval: '15m', startTime: String(start), endTime: String(now), limit: '97' });
        const response = await fetch(`${API}?${params}`, { signal: controller.signal, cache: 'no-store', credentials: 'omit' });
        if (!response.ok) {
          if (response.status === 429 || response.status === 418) {
            const delay = Number(response.headers.get('Retry-After'));
            blockedUntil = Math.max(blockedUntil, Date.now() + Math.max(60, Number.isFinite(delay) ? delay : 60) * 1000);
          }
          throw new Error(`HTTP ${response.status}`);
        }
        return normalizeHistory(await response.json(), now);
      }));
      if (stopped) return;
      let updated = false;
      results.forEach((result, index) => {
        const symbol = due[index];
        if (result.status === 'fulfilled') {
          cache = { ...cache, [symbol]: result.value };
          retryAt[symbol] = now + HISTORY_REFRESH_MS;
          updated = true;
        } else {
          errors.add(symbol);
          retryAt[symbol] = Date.now() + 60000;
        }
      });
      if (updated) onCache?.({ version: 1, symbols: cache });
    } finally {
      clearTimeout(timeout);
      request = undefined;
      due.forEach(symbol => loading.delete(symbol));
      emit();
    }
  }
  function offline() { request?.abort(); emit(); }
  window.addEventListener('online', refresh);
  window.addEventListener('offline', offline);
  emit();
  void refresh();
  timer = setInterval(refresh, 15000);
  return () => {
    stopped = true;
    request?.abort();
    clearInterval(timer);
    window.removeEventListener('online', refresh);
    window.removeEventListener('offline', offline);
  };
}
