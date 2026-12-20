import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackup, parseBackup, parseRecoveryCode, walletData, backupPositions } from './backup.mjs';
import { appendEntry, readLedger, legacyPositions } from './ledger.mjs';
const initial = { 'position:XRP:quantity': '15.432,11', 'position:XRP:average': '7,41234567',
  'position:XLM:quantity': '21.876,54', 'position:XLM:average': '0,91234567' };

test('código recupera saldos sem arredondar e exige os três ativos sem duplicatas', () => {
  const code = 'WLT1;BTC=0@0;XRP=123,45678901@7,12345678;XLM=42,01@0,98765432';
  const parsed = parseRecoveryCode('  ' + code + '\n');
  assert.equal(parsed.data['position:XRP:quantity'], '123,45678901');
  assert.equal(parsed.data['position:XLM:average'], '0,98765432');
  assert.equal(parsed.balancesOnly, true);
  assert.deepEqual(parsed.data.ledgerV1.entries, []);
  for (const bad of ['', code.replace('WLT1', 'WLT2'), code.replace('XLM=', 'XRP='),
    code.replace('42,01', '-42,01'), code.replace('42,01', '42.01'),
    code.replace('42,01', '42,012345678'), code.replace(';BTC=0@0', ''), code + ';BTC=0@0']) {
    assert.throws(() => parseRecoveryCode(bad));
  }
});
test('backup preserva saldos e média sem arredondar e não inclui caches ou rascunhos', () => {
  const backup = createBackup({ ...initial, marketCache: { secret: 1 }, tradeDraftV1: { secret: 2 } });
  const restored = parseBackup(JSON.stringify(backup));
  assert.equal(restored.data['position:XRP:average'], '7,41234567');
  assert.equal(restored.data['position:XLM:quantity'], '21.876,54');
  assert.deepEqual(Object.keys(restored.data).sort(), ['ledgerV1', 'position:BTC:average', 'position:BTC:quantity', 'position:XLM:average', 'position:XLM:quantity', 'position:XRP:average', 'position:XRP:quantity'].sort());
  assert.deepEqual(backupPositions(restored.data).XRP.quantity, '15.432,11');
});
test('backup transporta o histórico e mantém o recálculo após compra e venda', () => {
  let book = appendEntry(readLedger(), legacyPositions(initial), { id: 'buy', coin: 'BTC', type: 'buy', quantity: '0,01', total: '4000', createdAt: 1800000000000 });
  book = appendEntry(book, legacyPositions(initial), { id: 'sell', coin: 'BTC', type: 'sell', quantity: '0,001', total: '500', createdAt: 1800000000001 });
  const data = parseBackup(JSON.stringify(createBackup({ ...initial, ledgerV1: book }))).data;
  assert.equal(data.ledgerV1.entries.length, 2);
  assert.equal(backupPositions(data).BTC.quantityText, '0,009');
  assert.equal(backupPositions(data).BTC.average, 400000);
});
test('backup rejeita JSON inválido, versão desconhecida, ativos extras e saldos inválidos', () => {
  const valid = createBackup(initial);
  const invalidCoin = structuredClone(valid);
  invalidCoin.data.ledgerV1.opening.WLT = { quantity: '1', average: '1' };
  for (const value of ['{', '{}', JSON.stringify({ ...valid, version: 2 }), JSON.stringify(invalidCoin),
    JSON.stringify({ ...valid, data: { ...valid.data, 'position:XRP:quantity': '-2' } })]) assert.throws(() => parseBackup(value));
  assert.throws(() => walletData({ ledgerV1: null }));
});
test('backup rejeita venda sem cobertura e identificadores duplicados', () => {
  const valid = createBackup(initial);
  valid.data.ledgerV1.opening.BTC = { quantity: '0', average: '0' };
  valid.data.ledgerV1.entries = [{ id: 'x', coin: 'BTC', type: 'sell', quantity: '1', total: '100', createdAt: 1800000000000 }];
  assert.throws(() => parseBackup(JSON.stringify(valid)), /Saldo insuficiente/);
  valid.data.ledgerV1.entries[0].type = 'buy';
  valid.data.ledgerV1.entries.push({ ...valid.data.ledgerV1.entries[0] });
  assert.throws(() => parseBackup(JSON.stringify(valid)), /duplicado/);
});
