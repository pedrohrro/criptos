import { COINS, SYMBOLS, brlQuotes } from './model.mjs';
import { startMarket } from './market.mjs';
import { DOLLAR_REFRESH_MS, readDollarCache, startDollar } from './dollar.mjs';
import { brlHistory, readHistoryCache, startHistory } from './history.mjs';
import { appendEntry, deleteEntry, ledgerState, legacyPositions, readLedger } from './ledger.mjs';
import { BACKUP_LIMIT, backupPositions, downloadBackup, parseBackup, parseRecoveryCode, walletData } from './backup.mjs';

// Estado da carteira, separado do React e igual na extensão e no PWA.
// Cada plataforma entrega o armazenamento (get, update, set, subscribe) e as frases
// que dizem onde a carteira fica: "neste Chrome" ou "neste aparelho".
export function createPopupStore({ storage, textos }) {
  const { salvo, rascunho, reabrir } = textos;
  const listeners = new Set();
  let openedAt = Date.now();
  let positions = Object.fromEntries(COINS.map(coin => [coin, { quantity: '', average: '' }]));
  let ledger = readLedger();
  let draft = newDraft();
  let market = { tickers: {}, lastRest: 0, lastStream: 0, connected: false };
  let history = { cache: {}, loading: [], errors: [] };
  let dollar = { quote: null, failed: false };
  let view = 'overview', expanded = false, ready = false, busy = false;
  let notice = '', entryError = '', historyError = '', deleteId = null;
  let draftStatus = rascunho, saveStatus = salvo;
  let backupPreview = null, backupError = '', backupBase = '', backupFromCode = false, previousBackup = false;
  let readFailed = false, draftVersion = 0;
  let lastPaint = 0, lastCache = 0, disposed = false, stopMarket, stopHistory, stopDollar;
  let feedsRunning = false, initialized = false;

  function newDraft() { return { id: crypto.randomUUID(), coin: 'BTC', type: 'buy', quantity: '', total: '' }; }
  function snapshot() {
    const quotes = brlQuotes(market.tickers);
    const all = COINS.map(coin => quotes[coin]);
    const fresh = all.every(quote => quote && !quote.stale && quote.observedAt >= openedAt);
    const streamLive = navigator.onLine && fresh && market.connected && Date.now() - market.lastStream < 15_000;
    const restFresh = navigator.onLine && fresh && Date.now() - market.lastRest < 15_000;
    const status = streamLive ? 'Ao vivo' : restFresh ? 'Atualizado' : !navigator.onLine
      ? 'Sem internet · preços anteriores' : all.some(Boolean) ? 'Reconectando · preços anteriores' : 'Conectando…';
    let preview = null, previewError = '';
    if (draft.quantity && draft.total) {
      try {
        const next = ledgerState(appendEntry(ledger, positions, { ...draft, createdAt: Date.now() }), positions);
        preview = { position: next.positions[draft.coin], result: next.history.at(-1).result };
      } catch (error) { previewError = error.message; }
    }
    return {
      positions, ledger, wallet: ledgerState(ledger, positions), draft, view, expanded, ready, busy,
      notice, entryError: entryError || previewError, historyError, deleteId, preview,
      draftStatus, saveStatus, saveError: readFailed,
      backupPreview, backupError, previousBackup,
      quotes, fresh, status, live: streamLive || restFresh,
      dollar: dollar.quote ? { ...dollar.quote, stale: dollar.failed || !navigator.onLine || Date.now() - dollar.quote.observedAt > DOLLAR_REFRESH_MS * 2 } : null,
      charts: brlHistory(history.cache, quotes, Date.now(), navigator.onLine), history,
      updatedAt: all.every(Boolean) ? Math.min(...all.map(quote => quote.observedAt)) : null,
    };
  }
  let current = snapshot();
  function emit() {
    if (disposed) return;
    lastPaint = Date.now();
    current = snapshot();
    listeners.forEach(listener => listener());
  }
  function applyStored(stored) {
    const nextLedger = readLedger(stored.ledgerV1);
    const nextPositions = legacyPositions(stored);
    ledgerState(nextLedger, nextPositions); // Valida antes de substituir o estado visível.
    ledger = nextLedger;
    positions = nextPositions;
    previousBackup = Boolean(stored.beforeImportV1);
    ready = true;
  }
  function showView(next) {
    if (busy) return;
    view = next;
    entryError = '';
    historyError = '';
    deleteId = null;
    backupPreview = null;
    backupError = '';
    emit();
  }
  function setDraft(field, value) {
    if (busy || !ready || !['coin', 'type', 'quantity', 'total'].includes(field)) return;
    if (field === 'coin' && !COINS.includes(value)) return;
    if (field === 'type' && !['buy', 'sell'].includes(value)) return;
    draft = { ...draft, [field]: value };
    entryError = '';
    draftStatus = 'Salvando rascunho…';
    const version = ++draftVersion;
    emit();
    storage.set({ tradeDraftV1: { ...draft } }).then(() => {
      if (version !== draftVersion) return;
      draftStatus = rascunho;
      emit();
    }).catch(() => {
      if (version !== draftVersion) return;
      draftStatus = 'Falha ao salvar rascunho. Mantenha aberto.';
      emit();
    });
  }
  async function saveEntry() {
    if (busy || !ready) return;
    const entry = { ...draft, createdAt: Date.now() };
    busy = true;
    entryError = '';
    emit();
    try {
      const stored = await storage.update(stored => {
        const next = appendEntry(readLedger(stored.ledgerV1), legacyPositions(stored), entry);
        return { ledgerV1: next, tradeDraftV1: null };
      });
      applyStored(stored);
      draftVersion++;
      draft = newDraft();
      draftStatus = rascunho;
      notice = `${entry.type === 'buy' ? 'Compra' : 'Venda'} de ${entry.coin} salva.`;
      view = 'overview';
      expanded = true;
    } catch (error) { entryError = error.message || 'Não foi possível salvar. Tente novamente.'; }
    finally { busy = false; emit(); }
  }
  async function removeEntry() {
    if (busy || !ready || !deleteId) return;
    busy = true;
    historyError = '';
    emit();
    try {
      const stored = await storage.update(stored => {
        const previous = readLedger(stored.ledgerV1);
        const next = deleteEntry(previous, deleteId, legacyPositions(stored));
        const coin = previous.entries.find(entry => entry.id === deleteId).coin;
        const patch = { ledgerV1: next };
        if (!next.entries.some(entry => entry.coin === coin)) {
          for (const field of ['quantity', 'average']) patch[`position:${coin}:${field}`] = previous.opening[coin][field] || '';
        }
        ledgerState(next, legacyPositions({ ...stored, ...patch }));
        return patch;
      });
      applyStored(stored);
      deleteId = null;
      notice = 'Lançamento excluído. Carteira recalculada.';
    } catch (error) { historyError = error.message || 'Não foi possível excluir. Tente novamente.'; }
    finally { busy = false; emit(); }
  }
  async function changed(keys) {
    if (!keys.includes('ledgerV1') || disposed) return;
    try { applyStored(await storage.get()); emit(); }
    catch (error) { notice = error.message; emit(); }
  }
  async function start() {
    try {
      const stored = await storage.get();
      if (disposed) return;
      applyStored(stored);
      history.cache = readHistoryCache(stored.chartCacheV1);
      dollar.quote = readDollarCache(stored.usdBrlV1);
      const saved = stored.tradeDraftV1;
      if (saved && typeof saved.id === 'string' && COINS.includes(saved.coin) &&
          ['buy', 'sell'].includes(saved.type) && !ledger.entries.some(entry => entry.id === saved.id)) {
        draft = { id: saved.id, coin: saved.coin, type: saved.type,
          quantity: String(saved.quantity || '').slice(0, 32), total: String(saved.total || '').slice(0, 32) };
      }
      for (const symbol of SYMBOLS) {
        const ticker = stored.marketCache?.[symbol];
        if (ticker && Number.isFinite(ticker.price) && Number.isFinite(ticker.open) &&
            Number.isFinite(ticker.eventAt) && Number.isFinite(ticker.observedAt)) market.tickers[symbol] = ticker;
      }
    } catch (error) {
      ready = false;
      readFailed = true;
      notice = error.message || `Falha ao ler carteira. ${reabrir}`;
      saveStatus = `Falha ao ler carteira. ${reabrir}`;
    }
    if (disposed) return;
    initialized = true;
    storage.subscribe(changed);
    emit();
    if (!document.hidden) startFeeds();
  }
  function startFeeds() {
    if (disposed || feedsRunning) return;
    feedsRunning = true;
    openedAt = Date.now();
    lastCache = 0;
    stopMarket = startMarket({ initial: market.tickers, onChange: state => {
      market = state;
      if (Date.now() - lastPaint >= 200) emit();
      if (Date.now() - lastCache >= 5000 && (state.lastRest || state.lastStream)) {
        lastCache = Date.now();
        storage.set({ marketCache: state.tickers }).catch(() => {});
      }
    } });
    stopHistory = startHistory({ initial: history.cache,
      onChange: state => { history = state; emit(); },
      onCache: cache => { storage.set({ chartCacheV1: cache }).catch(() => {}); },
    });
    stopDollar = startDollar({ initial: dollar.quote,
      onChange: state => { dollar = state; emit(); },
      onCache: cache => { storage.set({ usdBrlV1: cache }).catch(() => {}); },
    });
  }
  const pause = () => {
    stopMarket?.();
    stopHistory?.();
    stopDollar?.();
    feedsRunning = false;
    market = { ...market, connected: false, lastRest: 0, lastStream: 0 };
    emit();
  };
  const resume = () => { if (initialized && !document.hidden) { startFeeds(); void changed(['ledgerV1']); } };
  const visibility = () => document.hidden ? pause() : resume();
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', pause);
  window.addEventListener('pageshow', resume);

  async function exportBackup(previous = false) {
    try {
      const stored = await storage.get();
      downloadBackup(previous ? stored.beforeImportV1 : stored);
      backupError = '';
    } catch (error) { backupError = error.message || 'Não foi possível exportar o backup.'; }
    emit();
  }
  async function previewImport(file, recoveryCode) {
    if (!file || busy) return;
    busy = true; backupError = ''; backupPreview = null; emit();
    try {
      if (file.size > BACKUP_LIMIT) throw new Error('Arquivo muito grande. Escolha um backup de até 5 MB.');
      const parsed = recoveryCode === undefined ? parseBackup(await file.text()) : parseRecoveryCode(recoveryCode);
      backupFromCode = recoveryCode !== undefined;
      backupBase = JSON.stringify(walletData(await storage.get()));
      backupPreview = { ...parsed, positions: backupPositions(parsed.data), entries: parsed.data.ledgerV1.entries.length };
    } catch (error) { backupError = error.message; }
    finally { busy = false; emit(); }
  }
  async function confirmImport() {
    if (!backupPreview || busy) return;
    busy = true; backupError = ''; emit();
    try {
      const imported = backupPreview.data;
      const stored = await storage.update(current => {
        const previous = walletData(current);
        if (JSON.stringify(previous) !== backupBase) throw new Error(`A carteira mudou durante a conferência. ${backupFromCode ? 'Confira o código novamente.' : 'Selecione o arquivo novamente.'}`);
        return { ...imported, tradeDraftV1: null, beforeImportV1: previous };
      });
      applyStored(stored);
      draftVersion++; draft = newDraft();
      backupPreview = null;
      notice = 'Carteira importada. Cópia anterior disponível em Backup.';
      view = 'overview'; expanded = true;
      void navigator.storage?.persist?.().catch(() => {});
    } catch (error) { backupError = error.message; }
    finally { busy = false; emit(); }
  }
  void start();
  return {
    getSnapshot: () => current,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    actions: {
      setDraft, saveEntry, removeEntry, exportBackup, previewImport, confirmImport,
      previewRecovery(code) { return previewImport({ size: 0 }, code); },
      backup() { if (ready) showView('backup'); },
      cancelImport() { if (!busy) { backupPreview = null; backupError = ''; emit(); } },
      refresh() { if (!document.hidden) { pause(); startFeeds(); } },
      toggleDetails() { expanded = !expanded; notice = ''; emit(); },
      launch() { if (ready) showView('entry'); },
      history() { if (ready) showView('history'); },
      back() { showView('overview'); },
      requestDelete(id) {
        if (!busy && ready && ledger.entries.some(entry => entry.id === id)) {
          deleteId = id;
          historyError = '';
          emit();
        }
      },
      cancelDelete() { if (!busy) { deleteId = null; historyError = ''; emit(); } },
    },
  };
}
