export const COINS = ['BTC', 'XRP', 'XLM'];
export const SYMBOLS = ['BTCBRL', 'XRPBRL', 'XLMUSDT', 'USDTBRL'];
export const STALE_MS = 45_000;

// Formato brasileiro: 1.234,56. Sem arredondar quantidades ou preços intermediários.
export function parseAmount(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{0,8})?$/.test(text)) return NaN;
  const value = Number(text.replaceAll('.', '').replace(',', '.'));
  return Number.isFinite(value) && value <= 1e12 ? value : NaN;
}

export function normalizeTicker(data, observedAt = Date.now()) {
  const symbol = data?.s ?? data?.symbol;
  const price = Number(data?.c ?? data?.lastPrice);
  const open = Number(data?.o ?? data?.openPrice);
  const eventAt = Number(data?.E ?? data?.closeTime);
  if (!SYMBOLS.includes(symbol) || !Number.isFinite(price) || price <= 0 ||
      !Number.isFinite(open) || open <= 0 || !Number.isFinite(eventAt) || eventAt <= 0) return null;
  return { symbol, price, open, eventAt, observedAt };
}

export function brlQuotes(tickers, now = Date.now()) {
  return Object.fromEntries(COINS.map(coin => {
    const parts = coin === 'XLM' ? [tickers.XLMUSDT, tickers.USDTBRL] : [tickers[`${coin}BRL`]];
    if (parts.some(part => !part || !Number.isFinite(part.price) || part.price <= 0 ||
        !Number.isFinite(part.open) || part.open <= 0 || !Number.isFinite(part.observedAt))) return [coin, null];
    const price = parts.reduce((total, part) => total * part.price, 1);
    const open = parts.reduce((total, part) => total * part.open, 1);
    const observedAt = Math.min(...parts.map(part => part.observedAt));
    return [coin, { price, open, change: (price / open - 1) * 100, observedAt,
      stale: now - observedAt > STALE_MS || observedAt > now + 5000 }];
  }));
}

export function portfolio(positions, quotes) {
  let current = 0;
  let invested = 0;
  let validCurrent = true;
  let validBasis = true;
  let stale = false;
  const rows = {};
  for (const coin of COINS) {
    const position = positions[coin] ?? {};
    const quantity = (typeof position.quantity === 'number' ? position.quantity : parseAmount(position.quantity)) ?? 0;
    const average = typeof position.average === 'number' ? position.average : parseAmount(position.average);
    const quote = quotes[coin];
    const value = quantity === 0 ? 0 : Number.isFinite(quantity) && quote ? quantity * quote.price : null;
    const basis = quantity === 0 ? 0 : Number.isFinite(position.basis) ? position.basis : Number.isFinite(quantity) && Number.isFinite(average) ? quantity * average : null;
    if (value === null) validCurrent = false; else current += value;
    if (basis === null) validBasis = false; else invested += basis;
    if (quantity > 0 && quote?.stale) stale = true;
    rows[coin] = { value, basis };
  }
  const profit = validCurrent && validBasis ? current - invested : null;
  return { rows, current: validCurrent ? current : null, invested: validBasis ? invested : null,
    profit, percent: profit !== null && invested > 0 ? profit / invested * 100 : null, stale };
}
