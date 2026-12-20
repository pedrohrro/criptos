import { COINS, parseAmount } from './model.mjs';
import { readLedger, ledgerState, legacyPositions } from './ledger.mjs';

export const BACKUP_LIMIT = 5 * 1024 * 1024;
const invalid = () => new Error('Backup inválido ou incompatível. Exporte um novo arquivo na extensão ou na Wallet.');
function field(value, blank = true) {
  if (typeof value !== 'string' || value.length > 32 || (!blank && !value.trim()) || Number.isNaN(parseAmount(value))) throw invalid();
  return value;
}

// Lista explícita: cotações, rascunhos e outros dados do navegador não são exportados.
export function walletData(stored) {
  const data = {};
  for (const coin of COINS) for (const name of ['quantity', 'average']) {
    const key = `position:${coin}:${name}`;
    data[key] = field(stored[key] ?? '');
  }
  const book = readLedger(stored.ledgerV1);
  if (book.entries.length > 20000 || !book.opening || Array.isArray(book.opening)) throw invalid();
  const opening = {};
  for (const [coin, value] of Object.entries(book.opening)) {
    if (!COINS.includes(coin) || !value) throw invalid();
    opening[coin] = { quantity: field(value.quantity ?? ''), average: field(value.average ?? '') };
  }
  const entries = book.entries.map(entry => {
    if (!entry || !COINS.includes(entry.coin) || !['buy', 'sell'].includes(entry.type) ||
      typeof entry.id !== 'string' || !entry.id || entry.id.length > 200 ||
      !Number.isSafeInteger(entry.createdAt) || entry.createdAt <= 0) throw invalid();
    return { id: entry.id, coin: entry.coin, type: entry.type, quantity: field(entry.quantity, false),
      total: field(entry.total, false), createdAt: entry.createdAt };
  });
  data.ledgerV1 = { version: 1, opening, entries };
  ledgerState(data.ledgerV1, legacyPositions(data)); // Valida saldo, precisão e cobertura das vendas.
  return data;
}
export function createBackup(stored, now = Date.now()) {
  return { format: 'criptos-wallet', version: 1, exportedAt: new Date(now).toISOString(), data: walletData(stored) };
}
export function parseBackup(text) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > BACKUP_LIMIT) throw invalid();
  let value;
  try { value = JSON.parse(text); } catch { throw invalid(); }
  if (value?.format !== 'criptos-wallet' || value.version !== 1 || !value.data || typeof value.data !== 'object') throw invalid();
  return { data: walletData(value.data), exportedAt: Number.isFinite(Date.parse(value.exportedAt)) ? value.exportedAt : null };
}
export function backupPositions(data) {
  return ledgerState(data.ledgerV1, legacyPositions(data)).positions;
}
// Código de saldos iniciais: não transporta o histórico de compras e vendas.
export function parseRecoveryCode(text) {
  if (typeof text !== 'string' || text.length > 512) throw invalid();
  const parts = text.trim().split(';');
  if (parts.shift() !== 'WLT1' || parts.length !== COINS.length) throw invalid();
  const data = {}, seen = new Set();
  for (const part of parts) {
    const match = /^(BTC|XRP|XLM)=([0-9]+(?:,[0-9]{1,8})?)@([0-9]+(?:,[0-9]{1,8})?)$/.exec(part.trim());
    if (!match || seen.has(match[1])) throw invalid();
    const [, coin, quantity, average] = match;
    seen.add(coin);
    data[`position:${coin}:quantity`] = quantity;
    data[`position:${coin}:average`] = average;
  }
  return { data: walletData(data), exportedAt: null, balancesOnly: true };
}
export function downloadBackup(stored, prefix = 'wallet') {
  const backup = createBackup(stored);
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url;
  link.download = `${prefix}-${backup.exportedAt.replace(/[:.]/g, '-')}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return backup;
}
