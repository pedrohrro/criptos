import test from 'node:test';
import assert from 'node:assert/strict';
import { appendEntry, deleteEntry, ledgerState, readLedger } from './ledger.mjs';
import { portfolio } from './model.mjs';

const initial = { BTC: { quantity: '0,01', average: '400.000' }, XRP: { quantity: '100', average: '10' }, XLM: { quantity: '', average: '' } };
let sequence = 0;
const trade = (coin, type, quantity, total) => ({ id: `t-${++sequence}`, createdAt: Date.now(), coin, type, quantity, total });
function add(book, entry, opening = initial) { return appendEntry(book, opening, entry); }

test('saldo existente é preservado e a primeira compra calcula a média ponderada', () => {
  const original = JSON.stringify(initial);
  const book = add(readLedger(), trade('XRP', 'buy', '100', '2.000'));
  const state = ledgerState(book, initial);
  assert.equal(state.positions.XRP.quantity, 200);
  assert.equal(state.positions.XRP.average, 15);
  assert.equal(state.positions.XRP.basis, 3000);
  assert.equal(state.positions.BTC.automatic, undefined);
  assert.deepEqual(book.opening.XRP, initial.XRP);
  assert.equal(JSON.stringify(initial), original);
});

test('venda parcial mantém o custo médio e apura resultado realizado separadamente', () => {
  let book = add(readLedger(), trade('XRP', 'buy', '100', '2.000'));
  book = add(book, trade('XRP', 'sell', '50', '1.000'));
  const state = ledgerState(book, initial);
  assert.equal(state.positions.XRP.quantity, 150);
  assert.equal(state.positions.XRP.average, 15);
  assert.equal(state.positions.XRP.basis, 2250);
  assert.equal(state.realized, 250);
  assert.equal(state.history.at(-1).result, 250);
  const total = portfolio(state.positions, { BTC: { price: 400000 }, XRP: { price: 20 } });
  assert.equal(total.current, 7000);
  assert.equal(total.invested, 6250);
  assert.equal(total.profit, 750);
});

test('compra depois de venda pondera somente o saldo que ainda existe', () => {
  let book = add(readLedger(), trade('XRP', 'sell', '50', '400'));
  book = add(book, trade('XRP', 'buy', '50', '1.000'));
  const state = ledgerState(book, initial);
  assert.equal(state.positions.XRP.quantity, 100);
  assert.equal(state.positions.XRP.average, 15);
  assert.equal(state.positions.XRP.basis, 1500);
  assert.equal(state.realized, -100);
});

test('venda total zera quantidade e custo; nova compra inicia uma nova média', () => {
  let book = add(readLedger(), trade('BTC', 'sell', '0,01', '5.000'));
  let state = ledgerState(book, initial);
  assert.equal(state.positions.BTC.quantity, 0);
  assert.equal(state.positions.BTC.average, 0);
  assert.equal(state.positions.BTC.basis, 0);
  book = add(book, trade('BTC', 'buy', '0,02', '12.000'));
  state = ledgerState(book, initial);
  assert.equal(state.positions.BTC.average, 600000);
  assert.equal(state.realized, 1000);
});

test('quantidades fracionárias fecham exatamente, sem saldo fantasma de ponto flutuante', () => {
  let book = add(readLedger(), trade('XLM', 'buy', '0,1', '1'));
  book = add(book, trade('XLM', 'buy', '0,2', '2'));
  assert.equal(ledgerState(book, initial).positions.XLM.quantityText, '0,3');
  book = add(book, trade('XLM', 'sell', '0,3', '4'));
  const state = ledgerState(book, initial);
  assert.equal(state.positions.XLM.quantityText, '0');
  assert.equal(state.realized, 1);
});

test('média com dízima permanece a mesma nas vendas e o custo não é arredondado a centavos', () => {
  let book = add(readLedger(), trade('XLM', 'buy', '3', '10'));
  const average = ledgerState(book, initial).positions.XLM.average;
  book = add(book, trade('XLM', 'sell', '1', '4'));
  assert.equal(ledgerState(book, initial).positions.XLM.average, average);
  book = add(book, trade('XLM', 'sell', '2', '8'));
  assert.equal(ledgerState(book, initial).realized, 2);
});

test('impede saldo negativo, entradas inválidas e média inicial ausente', () => {
  for (const entry of [trade('XRP', 'sell', '101', '10'), trade('XLM', 'sell', '1', '10'),
    trade('XRP', 'buy', '-1', '10'), trade('XRP', 'buy', '0', '10'),
    trade('XRP', 'buy', '1', '0'), trade('XRP', 'buy', '1', ''),
    trade('XRP', 'buy', 'NaN', '10'), trade('OUTRO', 'buy', '1', '10')]) {
    assert.throws(() => add(readLedger(), entry));
  }
  assert.throws(() => add(readLedger(), trade('XRP', 'buy', '1', '10'), { XRP: { quantity: '10', average: '' } }), /preço médio inicial/);
});

test('reenvio do mesmo lançamento é idempotente e não aceita trocar os valores', () => {
  const entry = trade('XRP', 'buy', '10', '100');
  const book = add(readLedger(), entry);
  assert.equal(add(book, entry).entries.length, 1);
  assert.throws(() => add(book, { ...entry, total: '200' }), /outros valores/);
});

test('excluir todos os lançamentos recupera o saldo inicial sem depender do preço de mercado', () => {
  let book = add(readLedger(), trade('XRP', 'buy', '100', '2.000'));
  const buyId = book.entries[0].id;
  book = add(book, trade('XRP', 'sell', '50', '1.000'));
  book = deleteEntry(book, book.entries.at(-1).id, initial);
  assert.equal(ledgerState(book, initial).positions.XRP.quantity, 200);
  assert.equal(ledgerState(book, initial).realized, 0);
  book = deleteEntry(book, buyId, initial);
  assert.deepEqual(ledgerState(book, initial).positions.XRP, initial.XRP);
  assert.throws(() => deleteEntry(book, buyId, initial), /histórico mudou/);
});

test('excluir uma compra antiga recalcula vendas posteriores e preserva os outros ativos', () => {
  const selected = trade('XRP', 'buy', '100', '2.000');
  let book = add(readLedger(), selected);
  book = add(book, trade('BTC', 'buy', '0,01', '5.000'));
  book = add(book, trade('XRP', 'buy', '50', '500'));
  book = add(book, trade('XRP', 'sell', '50', '1.000'));
  const before = JSON.stringify(book);
  const next = deleteEntry(book, selected.id, initial);
  const state = ledgerState(next, initial);
  assert.deepEqual(next.entries.map(entry => entry.id), book.entries.slice(1).map(entry => entry.id));
  assert.equal(state.positions.XRP.quantity, 100);
  assert.equal(state.positions.XRP.average, 10);
  assert.equal(state.positions.XRP.basis, 1000);
  assert.equal(state.realized, 500);
  assert.deepEqual(state.positions.BTC, ledgerState(book, initial).positions.BTC);
  assert.equal(JSON.stringify(book), before);
});

test('excluir uma venda intermediária recompõe o custo e recalcula a média da compra seguinte', () => {
  let book = add(readLedger(), trade('XRP', 'buy', '100', '2.000'));
  const selected = trade('XRP', 'sell', '100', '1.800');
  book = add(book, selected);
  book = add(book, trade('XRP', 'buy', '100', '1.000'));
  assert.equal(ledgerState(book, initial).positions.XRP.average, 12.5);
  const state = ledgerState(deleteEntry(book, selected.id, initial), initial);
  assert.equal(state.positions.XRP.quantity, 300);
  assert.equal(state.positions.XRP.basis, 4000);
  assert.ok(Math.abs(state.positions.XRP.average - 4000 / 300) < 1e-10);
  assert.equal(state.realized, 0);
});

test('exclusão não aceita venda sem cobertura intermediária, mesmo com saldo final positivo', () => {
  const selected = trade('XLM', 'buy', '10', '100');
  let book = add(readLedger(), selected);
  book = add(book, trade('XLM', 'sell', '10', '110'));
  book = add(book, trade('XLM', 'buy', '20', '160'));
  const before = JSON.stringify(book);
  assert.throws(() => deleteEntry(book, selected.id, initial), /venda posterior de 10 XLM ficaria sem saldo/);
  assert.equal(JSON.stringify(book), before);
  assert.equal(ledgerState(book, initial).positions.XLM.quantity, 20);
});

test('exclusão por ID preserva lançamentos novos e rejeita um ID já removido', () => {
  const selected = trade('XRP', 'buy', '10', '100');
  let book = add(readLedger(), selected);
  book = add(book, trade('XLM', 'buy', '20', '50'));
  const newer = trade('BTC', 'buy', '0,01', '3.000');
  book = add(book, newer);
  const next = deleteEntry(book, selected.id, initial);
  assert.deepEqual(next.entries.at(-1), newer);
  assert.equal(next.entries.length, 2);
  assert.throws(() => deleteEntry(next, selected.id, initial), /histórico mudou/);
  assert.throws(() => deleteEntry(next, '', initial), /histórico mudou/);
});

test('excluir uma venda também respeita o limite máximo das compras posteriores', () => {
  const empty = { XLM: { quantity: '', average: '' } };
  let book = add(readLedger(), trade('XLM', 'buy', '1.000.000.000.000', '100'), empty);
  const selected = trade('XLM', 'sell', '500.000.000.000', '60');
  book = add(book, selected, empty);
  book = add(book, trade('XLM', 'buy', '500.000.000.000', '50'), empty);
  assert.throws(() => deleteEntry(book, selected.id, empty), /Não é possível excluir: O saldo ultrapassa/);
});

test('histórico persiste como JSON e saldo inicial fica independente dos campos antigos', () => {
  const book = add(readLedger(), trade('XRP', 'buy', '100', '2.000'));
  const restored = JSON.parse(JSON.stringify(book));
  assert.equal(ledgerState(restored, { XRP: { quantity: '0', average: '0' } }).positions.XRP.quantity, 200);
  assert.throws(() => readLedger(null), /dados foram preservados/);
  assert.throws(() => ledgerState({ ...book, opening: {} }), /ausente/);
});

test('taxas entram pelo total líquido informado e pelo saldo efetivamente recebido', () => {
  let book = add(readLedger(), trade('XLM', 'buy', '99', '101'));
  book = add(book, trade('XLM', 'sell', '99', '110'));
  assert.equal(ledgerState(book, initial).realized, 9);
});
