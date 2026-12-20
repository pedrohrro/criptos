import test from 'node:test';
import assert from 'node:assert/strict';
import { brlQuotes, normalizeTicker, parseAmount, portfolio, STALE_MS } from './model.mjs';

const now = 1_800_000_000_000;
const ticker = (price, open = price, observedAt = now) => ({ price, open, observedAt });
const quotes = () => brlQuotes({ BTCBRL: ticker(500000), XRPBRL: ticker(12),
  XLMUSDT: ticker(0.25), USDTBRL: ticker(5.2) }, now);

test('quantidades fracionárias e reais no formato brasileiro, sem truncar os decimais', () => {
  assert.equal(parseAmount('0,00000001'), 0.00000001);
  assert.equal(parseAmount('1.234,56789012'), 1234.56789012);
  assert.equal(parseAmount('1.000'), 1000);
  assert.equal(parseAmount(' 500000,00 '), 500000);
  assert.equal(parseAmount(''), null);
  for (const invalid of ['-1', 'Infinity', '1e3', '1,2,3', '12.34', 'abc', '0,000000001', '1000000000001']) {
    assert.ok(Number.isNaN(parseAmount(invalid)), invalid);
  }
});

test('XLM em reais e variação de 24h incluem os dois lados da conversão', () => {
  const result = brlQuotes({ XLMUSDT: ticker(0.25, 0.2), USDTBRL: ticker(5.2, 5) }, now).XLM;
  assert.equal(result.price, 1.3);
  assert.ok(Math.abs(result.change - 30) < 1e-10);
});

test('ausência ou envelhecimento do câmbio não produz uma cotação XLM atual falsa', () => {
  assert.equal(brlQuotes({ XLMUSDT: ticker(0.25) }, now).XLM, null);
  const result = brlQuotes({ XLMUSDT: ticker(0.25), USDTBRL: ticker(5.2, 5, now - STALE_MS - 1) }, now).XLM;
  assert.equal(result.stale, true);
  assert.equal(result.observedAt, now - STALE_MS - 1);
});

test('carteira soma quantidade vezes preço e compara com o custo de aquisição', () => {
  const result = portfolio({ BTC: { quantity: '0,01', average: '400.000' },
    XRP: { quantity: '100', average: '10' }, XLM: { quantity: '1000', average: '1' } }, quotes());
  assert.equal(result.current, 7500);
  assert.equal(result.invested, 6000);
  assert.equal(result.profit, 1500);
  assert.equal(result.percent, 25);
});

test('cotação ausente para uma moeda sem posição não bloqueia a carteira', () => {
  const result = portfolio({ BTC: { quantity: '0,01', average: '600.000' } }, { BTC: quotes().BTC });
  assert.equal(result.current, 5000);
  assert.equal(result.profit, -1000);
  assert.ok(result.percent < 0);
});

test('moeda com saldo e sem cotação não é silenciosamente excluída do total', () => {
  const result = portfolio({ XLM: { quantity: '1000', average: '1' } }, {});
  assert.equal(result.current, null);
  assert.equal(result.profit, null);
  assert.equal(result.invested, 1000);
});

test('preço médio vazio não vira custo zero nem lucro fictício', () => {
  const result = portfolio({ XRP: { quantity: '10', average: '' } }, quotes());
  assert.equal(result.current, 120);
  assert.equal(result.invested, null);
  assert.equal(result.profit, null);
  assert.equal(result.percent, null);
});

test('custo explicitamente zero não gera percentual infinito', () => {
  const result = portfolio({ XRP: { quantity: '10', average: '0' } }, quotes());
  assert.equal(result.profit, 120);
  assert.equal(result.percent, null);
});

test('valor inválido interrompe o cálculo em vez de virar zero', () => {
  const result = portfolio({ BTC: { quantity: 'texto', average: '1' } }, quotes());
  assert.equal(result.current, null);
  assert.equal(result.invested, null);
  assert.equal(result.profit, null);
});

test('normalização aceita REST e WebSocket e rejeita dados ausentes ou inválidos', () => {
  assert.deepEqual(normalizeTicker({ s: 'XRPBRL', c: '12', o: '10', E: now }, now),
    normalizeTicker({ symbol: 'XRPBRL', lastPrice: '12', openPrice: '10', closeTime: now }, now));
  for (const data of [{}, { s: 'BTCBRL', c: 'NaN', o: '1', E: now },
    { s: 'BTCBRL', c: '1', o: '0', E: now }, { s: 'OTHER', c: '1', o: '1', E: now }]) {
    assert.equal(normalizeTicker(data, now), null);
  }
});
