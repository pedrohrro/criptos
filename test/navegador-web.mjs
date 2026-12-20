import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';
import { startServer } from '../scripts/serve.mjs';
import { createBackup, parseBackup } from '../comum/backup.mjs';

const artifacts = await mkdtemp(join(tmpdir(), 'wallet-iphone-test-'));
const { server, url } = await startServer();
const report = {};
const money = value => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);
const fixture = createBackup({ 'position:BTC:quantity': '0,01', 'position:BTC:average': '400.000',
  'position:XRP:quantity': '100', 'position:XRP:average': '10',
  'position:XLM:quantity': '10.000', 'position:XLM:average': '0,91234567' });
try {
  for (const engine of (process.env.TEST_ENGINES || 'chromium,webkit').split(',')) {
    const browser = await (engine === 'chromium' ? chromium : webkit).launch({ headless: true,
      ...(engine === 'chromium' && process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, acceptDownloads: true });
    const btcPrice = 437696.99;
    const errors = [];
    context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    // Fixtures no contexto da página: requisições controladas pelo service worker
    // do WebKit podem escapar de context.route. Não entram no pacote publicado.
    await context.addInitScript(() => {
      window.testBtcPrice = 437696.99;
      window.testMarketRequests = 0;
      const online = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine').get;
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => localStorage.getItem('__test-offline') === '1' ? false : online.call(navigator) });
      // Simula o Safari do iPhone, que fecha a conexão do banco quando o app vai para segundo plano.
      window.__fecharBanco = 0;
      const transacao = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...args) {
        if (window.__fecharBanco > 0) {
          window.__fecharBanco--;
          this.close();
          throw new DOMException("Failed to execute 'transaction' on 'IDBDatabase': The database connection is closing.", 'InvalidStateError');
        }
        return transacao.apply(this, args);
      };
      const nativeFetch = window.fetch.bind(window);
      window.WebSocket = class {
        static OPEN = 1;
        readyState = 3;
        constructor() { setTimeout(() => this.onclose?.(), 0); }
        close() { this.readyState = 3; }
      };
      window.fetch = async (input, options) => {
        const query = new URL(typeof input === 'string' ? input : input.url, location.href);
        if (!['data-api.binance.vision', 'economia.awesomeapi.com.br'].includes(query.hostname)) return nativeFetch(input, options);
        if (!navigator.onLine || options?.signal?.aborted) throw new TypeError('Offline');
        let json;
        if (query.hostname === 'economia.awesomeapi.com.br') json = { USDBRL: { code: 'USD', codein: 'BRL', bid: '5.216', timestamp: String(Math.floor(Date.now() / 1000) - 10) } };
        else if (query.pathname.endsWith('/klines')) {
          const symbol = query.searchParams.get('symbol'), start = Number(query.searchParams.get('startTime'));
          const base = { BTCBRL: 430000, XRPBRL: 8.3, XLMUSDT: .223, USDTBRL: 5.21 }[symbol];
          json = Array.from({ length: 97 }, (_, i) => [start + i * 900000, '1', '1', '1',
            String(base * (1 + (symbol === 'XRPBRL' ? -.03 : .02) * i / 96 + Math.sin(i * .7) * .004)), '1', start + (i + 1) * 900000 - 1]);
        } else {
          window.testMarketRequests++;
          json = [['BTCBRL', window.testBtcPrice, 430000], ['XRPBRL', 8.058, 8.3], ['XLMUSDT', .2314, .223], ['USDTBRL', 5.217, 5.21]]
            .map(([symbol, lastPrice, openPrice]) => ({ symbol, lastPrice, openPrice, closeTime: Date.now() }));
        }
        return new Response(JSON.stringify(json), { status: 200, headers: { 'content-type': 'application/json' } });
      };
    });
    let page = await context.newPage();
    async function ready(target = page) { await target.waitForFunction(() => document.querySelector('#launch') && !document.querySelector('#launch').disabled); }
    async function expand(target = page) { if (await target.locator('#details-toggle').getAttribute('aria-expanded') === 'false') await target.locator('#details-toggle').click(); }
    async function backup() { await expand(); await page.locator('#backup-open').click(); }
    async function selectFile(value) { await page.locator('#backup-file').setInputFiles({ name: 'wallet.json', mimeType: 'application/json', buffer: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)) }); }
    async function data(target = page) {
      return target.evaluate(() => new Promise((resolve, reject) => {
        const open = indexedDB.open('wallet-local-v1', 1);
        open.onsuccess = () => { const db = open.result; const tx = db.transaction('settings'); const req = tx.objectStore('settings').get('state');
          tx.oncomplete = () => { resolve(req.result); db.close(); }; tx.onabort = () => reject(tx.error); };
      }));
    }
    async function fill(coin, type, quantity, total, target = page) {
      await expand(target); await target.locator('#launch').click();
      await target.locator('#asset-options label').filter({ hasText: new RegExp(`^${coin}$`) }).click();
      await target.locator('#type-options label').filter({ hasText: type === 'buy' ? /^Compra$/ : /^Venda$/ }).click();
      await target.locator('#entry-quantity').fill(quantity); await target.locator('#entry-total').fill(total);
    }
    async function save(target = page) { await target.locator('#entry-save').click(); await target.locator('#overview').waitFor(); }
    try {
      await page.goto(url); await ready();
      await page.waitForFunction(() => document.querySelectorAll('[data-coin-chart]').length === 3);
      assert.equal(await page.locator('#price-WLT').textContent(), money(0));
      assert.equal(await page.locator('#details').isHidden(), true);
      await backup(); await selectFile('{'); await page.locator('#backup-error').waitFor();
      assert.equal((await data()).ledgerV1, undefined);
      await selectFile(fixture); await page.locator('#backup-preview').waitFor();
      assert.match(await page.locator('#backup-XRP').textContent(), /100/);
      await page.locator('#backup-cancel').click(); assert.equal((await data()).ledgerV1, undefined);
      await page.locator('#recovery-code').fill('WLT1;BTC=0@0');
      await page.locator('#recovery-preview').click(); await page.locator('#backup-error').waitFor();
      assert.equal((await data()).ledgerV1, undefined);
      await page.locator('#recovery-code').fill('WLT1;BTC=0,01@400000;XRP=100@10;XLM=10000@0,91234567');
      await page.locator('#recovery-preview').click(); await page.locator('#backup-preview').waitFor();
      await page.locator('#backup-cancel').click(); assert.equal((await data()).ledgerV1, undefined);
      // Voltou da Câmera: a conexão está fechada na conferência e de novo na gravação.
      await page.evaluate(() => { window.__fecharBanco = 1; });
      await page.locator('#recovery-preview').click(); await page.locator('#backup-preview').waitFor();
      assert.equal(await page.evaluate(() => window.__fecharBanco), 0);
      await page.evaluate(() => { window.__fecharBanco = 1; });
      await page.locator('#backup-confirm').click(); await page.locator('#overview').waitFor();
      assert.equal(await page.evaluate(() => window.__fecharBanco), 0);
      assert.equal(await page.locator('#average-XLM').inputValue(), '0,91234567');
      assert.equal((await data()).ledgerV1.entries.length, 0);
      await backup();
      await selectFile(fixture); await page.locator('#backup-preview').waitFor();
      await page.locator('#backup-confirm').click(); await page.locator('#overview').waitFor();
      await page.waitForFunction(() => document.querySelectorAll('[data-coin-chart]').length === 4);
      const expectedTotal = .01 * btcPrice + 100 * 8.058 + 10000 * (.2314 * 5.217);
      assert.equal(await page.locator('#price-WLT').textContent(), money(expectedTotal));
      assert.equal(await page.locator('#average-XLM').inputValue(), '0,91234567');
      assert.equal(await page.locator('#positions input:not([readonly])').count(), 0);
      assert.equal(await page.locator('.wallet-summary').count(), 0);
      for (const width of [320, 375, 390, 430]) {
        await page.setViewportSize({ width, height: 844 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${engine} overflow ${width}`);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: join(artifacts, `${engine}-details.png`), fullPage: true });
      await page.locator('#details-toggle').click();
      await page.screenshot({ path: join(artifacts, `${engine}-compact.png`), fullPage: true });
      // Eventos de toque reais no Chromium; PointerEvents equivalentes no WebKit desktop.
      const chart = page.locator('.wallet-quote .sparkline');
      const box = await chart.boundingBox();
      const left = Math.ceil(box.x + 2), right = Math.floor(box.x + box.width - 2), y = Math.round(box.y + box.height / 2);
      if (engine === 'chromium') {
        const cdp = await context.newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: left, y }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: right, y }] });
        await page.locator('[data-comparison-change]').waitFor();
        assert.ok(Math.abs(Number(await page.locator('[data-comparison-change]').getAttribute('data-comparison-change')) -
          (expectedTotal / (.01 * 430000 + 100 * 8.3 + 10000 * (.223 * 5.21)) - 1) * 100) < 1e-8);
        await page.screenshot({ path: join(artifacts, `${engine}-touch.png`) });
        const tooltip = await page.locator('.chart-tooltip').boundingBox();
        assert.ok(tooltip.y >= box.y + box.height && tooltip.x >= 0 && tooltip.x + tooltip.width <= 390);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await cdp.detach();
      } else {
        await page.mouse.move(left, y); await page.mouse.down(); await page.mouse.move(right, y);
        await page.locator('[data-comparison-change]').waitFor(); await page.mouse.up();
      }
      await fill('XRP', 'buy', '100', '2000');
      assert.deepEqual(await page.locator('#asset-options label').allTextContents(), ['BTC', 'XRP', 'XLM']);
      await save();
      assert.equal(await page.locator('#quantity-XRP').inputValue(), '200');
      assert.equal(await page.locator('#average-XRP').inputValue(), '15');
      await fill('XRP', 'sell', '50', '1000'); await save();
      assert.equal(await page.locator('#quantity-XRP').inputValue(), '150');
      await page.locator('#history-open').click();
      assert.equal(await page.locator('.delete-entry').count(), 2);
      assert.equal(await page.locator('#realized').textContent(), '+' + money(250));
      await page.locator('.history-item').last().locator('.delete-entry').click();
      await page.locator('#delete-save').click(); await page.waitForFunction(() => !document.querySelector('#delete-confirm'));
      assert.equal(await page.locator('#realized').textContent(), '+' + money(500));
      await page.locator('.back').click();
      assert.equal(await page.locator('#quantity-XRP').inputValue(), '50');
      // Rascunho e carteira sobrevivem à reabertura.
      await fill('BTC', 'buy', '0,12345678', '123');
      await page.waitForFunction(() => document.querySelector('#draft-status')?.textContent.includes('salvo'));
      await page.reload(); await ready(); await expand(); await page.locator('#launch').click();
      assert.equal(await page.locator('#entry-quantity').inputValue(), '0,12345678');
      await page.locator('.back').click();
      await backup();
      const downloadWait = page.waitForEvent('download'); await page.locator('#backup-export').click();
      const download = await downloadWait;
      const exported = parseBackup(await readFile(await download.path(), 'utf8'));
      assert.equal(exported.data.ledgerV1.entries.length, 1);
      assert.equal(exported.data['position:XLM:average'], '0,91234567');
      // Arquivo inválido não substitui uma carteira existente.
      const before = createBackup(await data()).data;
      await selectFile(JSON.stringify({ format: 'criptos-wallet', version: 99, data: {} }));
      await page.locator('#backup-error').waitFor();
      assert.deepEqual(createBackup(await data()).data, before);
      // A confirmação detecta um lançamento salvo depois da prévia da importação.
      await selectFile(fixture); await page.locator('#backup-preview').waitFor();
      const second = await context.newPage(); await second.goto(url); await ready(second);
      await fill('XLM', 'buy', '1', '1', second); await save(second);
      await page.locator('#backup-confirm').click();
      await page.waitForFunction(() => document.querySelector('#backup-error')?.textContent.includes('mudou'));
      assert.equal((await data()).ledgerV1.entries.length, 2);
      await second.close();
      await page.locator('#backup-cancel').click(); await page.locator('.back').click();
      // Ao voltar de outro aplicativo, a consulta acontece sem aguardar o polling.
      const previousRequests = await page.evaluate(() => window.testMarketRequests);
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.evaluate(() => {
        window.testBtcPrice = 450000;
        Object.defineProperty(document, 'hidden', { configurable: true, value: false });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForFunction(() => document.querySelector('#price-BTC')?.textContent === 'R$\u00a0450.000');
      assert.ok(await page.evaluate(() => window.testMarketRequests) > previousRequests);
      // A instalação guarda somente o aplicativo, nunca respostas de mercado ou backups.
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
      const cached = await page.evaluate(async () => {
        const names = await caches.keys(); return (await Promise.all(names.filter(name => name.startsWith('wallet-shell-')).map(async name => (await (await caches.open(name)).keys()).map(request => request.url)))).flat();
      });
      assert.ok(cached.some(asset => asset.endsWith('/index.html')));
      assert.ok(cached.every(asset => asset.startsWith(url)));
      if (engine === 'webkit') {
        // Playwright #42775: setOffline bloqueia até respostas locais do SW no WebKit.
        // Desligar o servidor comprova que a navegação realmente vem do cache.
        await page.evaluate(() => { localStorage.setItem('__test-offline', '1'); window.dispatchEvent(new Event('offline')); });
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      } else await context.setOffline(true);
      await page.reload(); await ready();
      await page.waitForFunction(() => document.querySelector('#status')?.textContent.includes('Sem internet'));
      await expand(); assert.equal(await page.locator('#quantity-XRP').inputValue(), '50');
      assert.equal(await page.locator('.wallet-quote .sparkline.stale').count(), 1);
      await fill('XRP', 'buy', '1', '10'); await save();
      assert.equal(await page.locator('#quantity-XRP').inputValue(), '51');
      if (engine === 'webkit') {
        await new Promise(resolve => server.listen(Number(new URL(url).port), '127.0.0.1', resolve));
        await page.evaluate(() => { localStorage.removeItem('__test-offline'); window.dispatchEvent(new Event('online')); });
      } else await context.setOffline(false);
      await page.reload(); await ready(); await expand();
      assert.equal(await page.locator('#quantity-XRP').inputValue(), '51');
      assert.deepEqual(errors, []);
      report[engine] = { importExport: true, preservesPrecision: true, responsive: true, charts: true,
        buySellDelete: true, draft: true, concurrentImportProtection: true, refreshOnResume: true, closedConnectionRecovers: true, offlineShellAndTrades: true,
        offlineStrategy: engine === 'webkit' ? 'origin-server-stopped' : 'network-offline', errors };
      console.log(engine, 'OK');
    } catch (error) {
      await page.screenshot({ path: join(artifacts, `${engine}-failure.png`), fullPage: true }).catch(() => {});
      console.error('Artefatos:', artifacts, 'Erros de página:', errors);
      throw error;
    } finally { await context.close(); await browser.close(); }
  }
  await writeFile(join(artifacts, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ artifacts, ...report }, null, 2));
} finally { await new Promise(resolve => server.close(resolve)); }
