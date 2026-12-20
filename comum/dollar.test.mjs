import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDollar, readDollarCache } from './dollar.mjs';

const now = 1790710000000;
const usd = { code: 'USD', codein: 'BRL', bid: '5.216', ask: '5.2167', timestamp: String((now - 15000) / 1000) };

test('dólar comercial usa USD/BRL de compra, com data da cotação separada da consulta', () => {
  assert.deepEqual(normalizeDollar({ USDBRL: usd }, now), { price: 5.216, eventAt: now - 15000, observedAt: now });
  assert.equal(normalizeDollar({ USDBRL: { ...usd, code: 'USDT' } }, now), null);
  assert.equal(normalizeDollar({ USDTBRL: usd }, now), null);
});

test('cotação ausente, zero, inválida ou do futuro não é exibida como dólar atual', () => {
  for (const bid of ['', '0', '-1', 'NaN', 'Infinity', null]) {
    assert.equal(normalizeDollar({ USDBRL: { ...usd, bid } }, now), null);
  }
  for (const timestamp of ['', '0', 'NaN', String((now + 60000) / 1000)]) {
    assert.equal(normalizeDollar({ USDBRL: { ...usd, timestamp } }, now), null);
  }
});

test('cache mantém a data original para consulta offline e ignora dados corrompidos', () => {
  const quote = normalizeDollar({ USDBRL: usd }, now);
  assert.deepEqual(readDollarCache({ version: 1, ...quote }, now + 86400000), quote);
  for (const value of [null, {}, { version: 2, ...quote }, { version: 1, ...quote, price: null },
    { version: 1, ...quote, observedAt: now + 60000 }, { version: 1, ...quote, eventAt: now + 60000 }]) {
    assert.equal(readDollarCache(value, now), null);
  }
});
