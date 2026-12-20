import test from 'node:test';
import assert from 'node:assert/strict';
import { brlQuotes, portfolio } from './model.mjs';
import { DAY_MS, INTERVAL_MS, HISTORY_REFRESH_MS, normalizeHistory, readHistoryCache, brlHistory, walletHistory, sparklineGeometry } from './history.mjs';

const now = Math.floor(1_800_000_000_000 / INTERVAL_MS) * INTERVAL_MS + 7 * 60 * 1000;
function rows(price = index => 100 + index, at = now) {
  const start = Math.floor((at - DAY_MS) / INTERVAL_MS) * INTERVAL_MS;
  return Array.from({ length: 97 }, (_, index) => [start + index * INTERVAL_MS, '1', '1', '1', String(price(index)), '0', start + (index + 1) * INTERVAL_MS - 1, '0', 0, '0', '0', '0']);
}
const history = (price, at = now) => normalizeHistory(rows(price, at), at);
const ticker = (price, open) => ({ price, open, observedAt: now });
const quotes = () => brlQuotes({ BTCBRL: ticker(210, 100), XRPBRL: ticker(10, 15), XLMUSDT: ticker(.4, .2), USDTBRL: ticker(6, 5) }, now);

test('histórico usa somente fechamentos válidos de 15 minutos, sem o candle em formação', () => {
  const result = history();
  assert.equal(result.points.length, 96);
  assert.deepEqual(result.points[0], [rows()[0][6], 100]);
  assert.equal(result.points.at(-1)[1], 195);
  assert.ok(result.points.at(-1)[0] < now);
});

test('dados incompletos, duplicados ou inválidos não viram uma linha fictícia', () => {
  const duplicate = rows(); duplicate[5] = duplicate[4];
  const invalid = rows(); invalid[20][4] = 'NaN';
  const wrongInterval = rows(); wrongInterval[4][6] += 100;
  for (const data of [[], rows().slice(20), duplicate, invalid, wrongInterval, [{ price: 100 }]]) {
    assert.throws(() => normalizeHistory(data, now), /Histórico/);
  }
});

test('XLM converte cada fechamento com o câmbio do mesmo instante, mesmo com caches desalinhados', () => {
  const xlm = history(index => .2 + index / 1000);
  const fx = history(index => 5 + index / 100, now - INTERVAL_MS);
  const result = brlHistory({ XLMUSDT: xlm, USDTBRL: fx }, quotes(), now).XLM;
  // A série anterior do câmbio tem um candle a mais no início. Não multiplicar por índice.
  const at = xlm.points[30][0];
  const rate = new Map(fx.points).get(at);
  const price = new Map(result.points).get(at);
  assert.equal(price, xlm.points[30][1] * rate);
  assert.notEqual(price, xlm.points[30][1] * 6);
  assert.notEqual(price, xlm.points[30][1] * fx.points[30][1]);
});

test('a ponta usa o preço atual e a abertura de 24h, coerente com a direção do percentual', () => {
  const result = brlHistory({ BTCBRL: history(), XRPBRL: history(index => 15 - index / 20) }, quotes(), now);
  assert.deepEqual(result.BTC.points[0], [now - DAY_MS, 100]);
  assert.deepEqual(result.BTC.points.at(-1), [now, 210]);
  assert.equal(result.BTC.change, quotes().BTC.change);
  assert.equal(result.BTC.stale, false);
  assert.equal(result.XRP.change < 0, true);
  assert.deepEqual(result.XRP.points.at(-1), [now, 10]);
});

test('câmbio ausente ou sem 24h de sobreposição mantém XLM sem gráfico', () => {
  const cache = { XLMUSDT: history(index => .2 + index / 1000) };
  assert.equal(brlHistory(cache, quotes(), now).XLM, null);
  cache.USDTBRL = history(index => 5 + index / 100, now - 3 * INTERVAL_MS);
  assert.equal(brlHistory(cache, quotes(), now).XLM, null);
});

test('cache vencido, cotação antiga e modo offline não esticam uma série antiga até agora', () => {
  const cache = { BTCBRL: history() };
  for (const result of [brlHistory(cache, quotes(), now + HISTORY_REFRESH_MS + 1).BTC,
    brlHistory(cache, quotes(), now, false).BTC,
    brlHistory(cache, { BTC: { ...quotes().BTC, stale: true } }, now).BTC]) {
    assert.equal(result.stale, true);
    assert.deepEqual(result.points, cache.BTCBRL.points);
    assert.equal(result.points.at(-1)[1], 195);
  }
});

test('cache corrompido ou do futuro é ignorado por par sem impedir os outros gráficos', () => {
  const valid = history();
  const restored = readHistoryCache({ version: 1, symbols: { BTCBRL: valid, XRPBRL: { ...valid, points: [] }, XLMUSDT: { ...valid, fetchedAt: now + 60000 } } }, now);
  assert.deepEqual(Object.keys(restored), ['BTCBRL']);
  assert.deepEqual(restored.BTCBRL, valid);
  assert.notEqual(restored.BTCBRL.points, valid.points);
  assert.deepEqual(readHistoryCache(null, now), {});
});

test('gráfico plano fica centralizado e distâncias horizontais seguem o tempo', () => {
  const geometry = sparklineGeometry([[1000, 5], [2000, 5], [5000, 5]]);
  assert.equal(geometry.path, 'M3.00,18.00 L31.50,18.00 L117.00,18.00');
  assert.equal(geometry.baseline, 18);
  assert.deepEqual(geometry.end, [117, 18]);
  assert.equal(sparklineGeometry([]), null);
  assert.equal(sparklineGeometry([[1000, 1], [1000, 2]]), null);
});

const walletCache = () => ({ BTCBRL: history(), XRPBRL: history(i => 15 - i / 20),
  XLMUSDT: history(i => .2 + i / 1000), USDTBRL: history(i => 5 + i / 100) });
const positions = () => ({ BTC: { quantity: '0,125', average: '150' },
  XRP: { quantity: 120, average: 14 }, XLM: { quantity: '10.000,12345678', average: '1' } });

test('WLT soma valores em BRL com quantidades completas e a ponta coincide com a carteira', () => {
  const cache = walletCache(), prices = quotes(), holdings = positions();
  const result = walletHistory(holdings, brlHistory(cache, prices, now), prices);
  const opening = .125 * 100 + 120 * 15 + 10000.12345678;
  const current = portfolio(holdings, prices).current;
  assert.deepEqual(result.points[0], [now - DAY_MS, opening]);
  assert.deepEqual(result.points.at(-1), [now, current]);
  assert.equal(result.change, (current / opening - 1) * 100);
  assert.equal(result.stale, false);
  const at = cache.BTCBRL.points[30][0];
  const atPrice = symbol => new Map(cache[symbol].points).get(at);
  assert.equal(new Map(result.points).get(at), .125 * atPrice('BTCBRL') +
    120 * atPrice('XRPBRL') + 10000.12345678 * (atPrice('XLMUSDT') * atPrice('USDTBRL')));
  assert.notEqual(result.change, Object.values(prices).reduce((sum, quote) => sum + quote.change, 0) / 3);
});

test('WLT alinha candles por horário e separa as pontas de tickers recebidos em instantes diferentes', () => {
  const cache = walletCache(), prices = quotes();
  // Dois caches ainda válidos, porém coletados em lados opostos da virada do candle.
  cache.XRPBRL = history(i => 15 - i / 20, now + INTERVAL_MS);
  cache.BTCBRL.fetchedAt = cache.XLMUSDT.fetchedAt = cache.USDTBRL.fetchedAt = now + INTERVAL_MS;
  for (const [index, quote] of Object.values(prices).entries()) quote.observedAt = now + INTERVAL_MS + index * 1000;
  const charts = brlHistory(cache, prices, now + INTERVAL_MS);
  const result = walletHistory(positions(), charts, prices);
  const at = cache.BTCBRL.points[30][0];
  const expected = .125 * cache.BTCBRL.points[30][1] + 120 * new Map(cache.XRPBRL.points).get(at) +
    10000.12345678 * new Map(charts.XLM.closedPoints).get(at);
  assert.equal(new Map(result.points).get(at), expected);
  assert.equal(result.points.at(-1)[0], now + INTERVAL_MS);
  assert.equal(result.points.at(-1)[1], portfolio(positions(), prices).current);
  assert.equal(result.points.length, 97); // 95 fechamentos comuns, abertura e ponta.
  assert.ok(result.points.every(([at], i) => !i || at > result.points[i - 1][0]));
});

test('WLT depende somente do histórico dos ativos com saldo e não inventa dados ausentes', () => {
  const prices = quotes(), charts = brlHistory(walletCache(), prices, now);
  assert.equal(walletHistory(positions(), { ...charts, XRP: null }, prices), null);
  const holdings = { ...positions(), BTC: { quantity: 0 }, XRP: { quantity: '' } };
  const result = walletHistory(holdings, { XLM: charts.XLM }, { XLM: prices.XLM });
  assert.equal(result.points.at(-1)[1], 10000.12345678 * prices.XLM.price);
  assert.equal(walletHistory({}, charts, prices), null);
  assert.equal(walletHistory({ BTC: { quantity: 'inválida' } }, charts, prices), null);
  assert.equal(walletHistory({ BTC: { quantity: -1 } }, charts, prices), null);
});

test('WLT com cache antigo ou offline mostra só os fechamentos comuns, sem ponta atual fictícia', () => {
  const prices = quotes(), cache = walletCache();
  for (const charts of [brlHistory(cache, prices, now, false),
    brlHistory(cache, { ...prices, XRP: { ...prices.XRP, stale: true } }, now)]) {
    const result = walletHistory(positions(), charts, prices);
    assert.equal(result.stale, true);
    assert.equal(result.points.length, 96);
    assert.equal(result.points[0][0], cache.BTCBRL.points[0][0]);
    assert.equal(result.points.at(-1)[0], cache.BTCBRL.points.at(-1)[0]);
    assert.notEqual(result.points.at(-1)[1], portfolio(positions(), prices).current);
  }
  cache.XRPBRL = history(i => 15 - i / 20, now - 3 * INTERVAL_MS);
  assert.equal(walletHistory(positions(), brlHistory(cache, prices, now), prices), null);
});

test('WLT recalcula a composição após mudança do saldo sem modificar o histórico de mercado', () => {
  const prices = quotes(), charts = brlHistory(walletCache(), prices, now), holdings = positions();
  const before = structuredClone(charts);
  const original = walletHistory(holdings, charts, prices);
  const changed = walletHistory({ ...holdings, XRP: { quantity: 170 } }, charts, prices);
  assert.equal(changed.points.at(-1)[1], original.points.at(-1)[1] + 50 * prices.XRP.price);
  assert.equal(changed.points[0][1], original.points[0][1] + 50 * prices.XRP.open);
  assert.deepEqual(charts, before);
});
