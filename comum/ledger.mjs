import { COINS, parseAmount } from './model.mjs';

const SCALE = 100_000_000n;
const MAX_QUANTITY = 1_000_000_000_000n * SCALE;
const zero = () => ({ n: 0n, d: 1n });
function fraction(n, d = 1n) {
  let a = n < 0n ? -n : n;
  let b = d;
  while (b) [a, b] = [b, a % b];
  return { n: n / (a || 1n), d: d / (a || 1n) };
}
function add(a, b) { return fraction(a.n * b.d + b.n * a.d, a.d * b.d); }
function subtract(a, b) { return add(a, { n: -b.n, d: b.d }); }
function number(a) {
  return Number(a.n / a.d) + Number((a.n % a.d) * 1_000_000_000_000n / a.d) / 1e12;
}
function brl(a) { return number(fraction(a.n, a.d * SCALE)); }

// Quantidades e custos permanecem exatos durante o recálculo de todo o histórico.
// BigInt e frações existem só em memória; o armazenamento guarda os valores digitados.
function units(raw, label, allowZero = false) {
  const parsed = parseAmount(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || (!allowZero && parsed === 0)) {
    throw new Error(`${label}: informe ${allowZero ? 'zero ou um valor positivo' : 'um valor maior que zero'}, com vírgula nos decimais.`);
  }
  const [whole, decimals = ''] = String(raw).trim().replaceAll('.', '').split(',');
  const result = BigInt(whole) * SCALE + BigInt(decimals.padEnd(8, '0'));
  if (result > MAX_QUANTITY) throw new Error(`${label}: limite de 1 trilhão por campo.`);
  return result;
}

export function quantityText(value) {
  const whole = value / SCALE;
  const decimals = String(value % SCALE).padStart(8, '0').replace(/0+$/, '');
  return `${whole}${decimals ? `,${decimals}` : ''}`;
}

export function readLedger(value) {
  if (value === undefined) return { version: 1, opening: {}, entries: [] };
  if (!value || value.version !== 1 || !value.opening || !Array.isArray(value.entries)) {
    throw new Error('Não foi possível ler o histórico. Seus dados foram preservados.');
  }
  return value;
}

export function legacyPositions(stored) {
  return Object.fromEntries(COINS.map(coin => [coin, Object.fromEntries(['quantity', 'average'].map(field => {
    const value = stored[`position:${coin}:${field}`];
    return [field, typeof value === 'string' ? value : ''];
  }))]));
}

function openingState(coin, position = {}) {
  const q = units(position.quantity || '0', `Quantidade inicial de ${coin}`, true);
  if (q === 0n) return { q, cost: zero() };
  if (!Number.isFinite(parseAmount(position.average))) {
    throw new Error(`O saldo anterior de ${coin} está sem preço médio inicial. Não é possível calcular este lançamento.`);
  }
  const average = units(position.average, `Preço médio inicial de ${coin}`, true);
  return { q, cost: fraction(q * average, SCALE) };
}

function validateEntry(entry) {
  if (!entry || !COINS.includes(entry.coin) || !['buy', 'sell'].includes(entry.type) ||
      typeof entry.id !== 'string' || !entry.id || !Number.isFinite(entry.createdAt)) {
    throw new Error('Lançamento inválido. Confira ativo e operação.');
  }
  return { q: units(entry.quantity, 'Quantidade'), amount: units(entry.total, 'Valor total em reais') };
}

export function ledgerState(book, legacy = {}) {
  const ledger = readLedger(book);
  const balances = {};
  const ids = new Set();
  const history = [];
  let realized = zero();
  for (const entry of ledger.entries) {
    const { q, amount } = validateEntry(entry);
    if (ids.has(entry.id)) throw new Error('O histórico contém um lançamento duplicado.');
    ids.add(entry.id);
    if (!balances[entry.coin]) {
      if (!Object.hasOwn(ledger.opening, entry.coin)) throw new Error(`Saldo inicial de ${entry.coin} ausente.`);
      balances[entry.coin] = openingState(entry.coin, ledger.opening[entry.coin]);
    }
    const balance = balances[entry.coin];
    let result = null;
    if (entry.type === 'buy') {
      balance.q += q;
      if (balance.q > MAX_QUANTITY) throw new Error('O saldo ultrapassa o limite de 1 trilhão de unidades.');
      balance.cost = add(balance.cost, fraction(amount));
    } else {
      if (q > balance.q) {
        const error = new Error(`Saldo insuficiente: você tem ${quantityText(balance.q)} ${entry.coin}.`);
        error.code = 'INSUFFICIENT_BALANCE';
        error.entry = entry;
        throw error;
      }
      const removedCost = fraction(balance.cost.n * q, balance.cost.d * balance.q);
      const profit = subtract(fraction(amount), removedCost);
      balance.q -= q;
      balance.cost = balance.q === 0n ? zero() : subtract(balance.cost, removedCost);
      realized = add(realized, profit);
      result = brl(profit);
    }
    history.push({ ...entry, result });
  }
  const positions = Object.fromEntries(COINS.map(coin => {
    const balance = balances[coin];
    if (!balance) return [coin, { ...legacy[coin] }];
    return [coin, {
      quantity: Number(balance.q) / 1e8,
      quantityText: quantityText(balance.q),
      average: balance.q === 0n ? 0 : number(fraction(balance.cost.n, balance.cost.d * balance.q)),
      basis: brl(balance.cost),
      automatic: true
    }];
  }));
  return { positions, history, realized: brl(realized) };
}

export function appendEntry(book, legacy, entry) {
  const ledger = readLedger(book);
  const existing = ledger.entries.find(item => item.id === entry.id);
  if (existing) {
    if (['coin', 'type', 'quantity', 'total'].some(key => existing[key] !== entry[key])) {
      throw new Error('Este lançamento já foi salvo com outros valores. Reabra o formulário.');
    }
    return ledger; // Reenvio após fechar o popup não duplica a operação.
  }
  validateEntry(entry);
  const opening = { ...ledger.opening };
  if (!ledger.entries.some(item => item.coin === entry.coin)) {
    openingState(entry.coin, legacy[entry.coin]);
    opening[entry.coin] = { ...legacy[entry.coin] };
  }
  const next = { version: 1, opening, entries: [...ledger.entries, { ...entry }] };
  ledgerState(next, legacy);
  return next;
}

export function deleteEntry(book, expectedId, legacy = {}) {
  const ledger = readLedger(book);
  if (!expectedId || !ledger.entries.some(entry => entry.id === expectedId)) {
    throw new Error('O histórico mudou. Este lançamento não está mais disponível para excluir.');
  }
  ledgerState(ledger, legacy);
  const next = { ...ledger, entries: ledger.entries.filter(entry => entry.id !== expectedId) };
  try {
    // Recalcula em ordem: um saldo final positivo não basta se uma venda anterior
    // ficar sem cobertura. Só o lançamento selecionado pode ser removido.
    ledgerState(next, legacy);
  } catch (error) {
    if (error.code === 'INSUFFICIENT_BALANCE') {
      throw new Error(`Não é possível excluir: uma venda posterior de ${error.entry.quantity} ${error.entry.coin} ficaria sem saldo. Exclua primeiro essa venda.`, { cause: error });
    }
    throw new Error(`Não é possível excluir: ${error.message}`, { cause: error });
  }
  return next;
}
