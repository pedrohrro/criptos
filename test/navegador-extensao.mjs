import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createBackup, parseBackup } from '../comum/backup.mjs';
import { appendEntry, legacyPositions, readLedger } from '../comum/ledger.mjs';

// Perfil isolado: não lê nem altera a carteira do Chrome usado pelo usuário.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../extensao/dist');
const artifacts = await mkdtemp(join(tmpdir(), 'criptos-mantine-test-'));
const report = {};
const errors = [];
const context = await chromium.launchPersistentContext(join(artifacts, 'profile'), {
  headless: true,
  // O headless shell não carrega extensão: o Chromium completo, no modo headless novo.
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chromium' }),
  viewport: { width: 400, height: 600 },
  args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
});
const money = value => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);
const percentage = value => new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' }).format(value);
const displayedCoins = ['BTC', 'XRP', 'XLM', 'WLT'];
const openingPrices = { BTC: 430000, XRP: 8.3, XLM: .223 * 5.21, WLT: .01 * 430000 + 100 * 8.3 + 10000 * (.223 * 5.21) };
const currentPrices = { BTC: 437696.99, XRP: 8.058, XLM: .2314 * 5.217, WLT: .01 * 437696.99 + 100 * 8.058 + 10000 * (.2314 * 5.217) };
context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
let offline = false;
let historyFailure = false;
let btcPrice = 437696.99;
let dollarFailure = false, dollarRequests = 0;
const historyRequests = {};
await context.route('https://economia.awesomeapi.com.br/**', route => {
  dollarRequests++;
  if (offline) return route.abort('internetdisconnected');
  if (dollarFailure) return route.fulfill({ status: 503, json: { message: 'Indisponível' } });
  return route.fulfill({ json: { USDBRL: { code: 'USD', codein: 'BRL', bid: '5.216', ask: '5.2167', timestamp: String(Math.floor(Date.now() / 1000) - 15) } } });
});
await context.route('https://data-api.binance.vision/**', route => {
  if (offline) return route.abort('internetdisconnected');
  const url = new URL(route.request().url());
  if (url.pathname.endsWith('/klines')) {
    const symbol = url.searchParams.get('symbol');
    historyRequests[symbol] = (historyRequests[symbol] || 0) + 1;
    if (historyFailure) return route.fulfill({ status: 503, json: { msg: 'Histórico indisponível' } });
    const start = Number(url.searchParams.get('startTime'));
    const base = { BTCBRL: 430000, XRPBRL: 8.3, XLMUSDT: .223, USDTBRL: 5.21 }[symbol];
    const direction = symbol === 'XRPBRL' ? -.035 : .02;
    return route.fulfill({ json: Array.from({ length: 97 }, (_, i) => {
      const price = base * (1 + direction * i / 96 + Math.sin(i * .63) * .004);
      return [start + i * 900000, String(base), String(price), String(price), String(price), '1', start + (i + 1) * 900000 - 1, '1', 1, '1', '1', '0'];
    }) });
  }
  return route.fulfill({ json:
  [['BTCBRL', btcPrice, 430000], ['XRPBRL', 8.058, 8.3], ['XLMUSDT', 0.2314, 0.223], ['USDTBRL', 5.217, 5.21]]
    .map(([symbol, price, open]) => ({ symbol, lastPrice: String(price), openPrice: String(open), closeTime: Date.now() }))
  });
});
await context.routeWebSocket('wss://data-stream.binance.vision/**', socket => socket.close());

try {
  let page = await context.newPage();
  await page.goto('chrome://extensions');
  await page.locator('extensions-item').waitFor();
  const id = await page.locator('extensions-item').evaluate(element => element.id);
  const url = `chrome-extension://${id}/popup.html`;
  async function ready(target = page) {
    await target.waitForFunction(() => document.querySelector('#launch') && !document.querySelector('#launch').disabled);
  }
  async function expand(target = page) {
    if (await target.locator('#details-toggle').getAttribute('aria-expanded') === 'false') await target.locator('#details-toggle').click();
  }
  async function count() { return page.evaluate(async () => (await chrome.storage.local.get('ledgerV1')).ledgerV1?.entries.length || 0); }
  async function entries() { return page.evaluate(async () => (await chrome.storage.local.get('ledgerV1')).ledgerV1?.entries || []); }
  async function allReadOnly() {
    assert.equal(await page.locator('#positions input').count(), 6);
    assert.equal(await page.locator('#positions input:not([readonly])').count(), 0);
  }
  async function requestDelete(entryId) {
    await page.locator(`[data-entry-id="${entryId}"] .delete-entry`).click();
    await page.locator('#delete-confirm').waitFor();
    await page.waitForFunction(() => document.activeElement?.id === 'delete-cancel');
  }
  async function confirmDelete() {
    await page.locator('#delete-save').click();
    await page.waitForFunction(() => !document.querySelector('#delete-confirm'));
  }
  async function fill(coin, type, quantity, total, target = page) {
    await expand(target);
    await target.locator('#launch').click();
    await target.locator('#asset-options label').filter({ hasText: new RegExp(`^${coin}$`) }).click();
    await target.locator('#type-options label').filter({ hasText: type === 'buy' ? /^Compra$/ : /^Venda$/ }).click();
    await target.locator('#entry-quantity').fill(quantity);
    await target.locator('#entry-total').fill(total);
  }
  async function save(target = page) {
    await target.locator('#entry-save').click();
    await target.locator('#overview').waitFor();
  }
  async function noOverflow(target = page) {
    assert.equal(await target.evaluate(() => document.documentElement.scrollWidth > 400), false);
  }
  await page.goto(url);
  await ready();
  await page.waitForFunction(() => document.querySelector('#dollar')?.textContent === 'USD R$\u00a05,22');
  await page.waitForFunction(async () => !!(await chrome.storage.local.get('usdBrlV1')).usdBrlV1);
  await allReadOnly();
  await page.waitForFunction(() => document.querySelectorAll('[data-coin-chart]').length === 3);
  assert.equal(await page.locator('.quote').count(), 4);
  assert.equal(await page.locator('#price-WLT').textContent(), money(0));
  assert.equal(await page.locator('.wallet-quote .sparkline-placeholder').textContent(), 'Sem saldo');
  await page.waitForFunction(async () => Object.keys((await chrome.storage.local.get('chartCacheV1')).chartCacheV1?.symbols || {}).length === 4);
  const legacy = {
    'position:BTC:quantity': '0,01', 'position:BTC:average': '400.000',
    'position:XRP:quantity': '100', 'position:XRP:average': '10',
    'position:XLM:quantity': '10.000', 'position:XLM:average': '0,91234567',
  };
  await page.evaluate(values => chrome.storage.local.set(values), legacy);
  await page.reload();
  await ready();
  await page.waitForFunction(() => document.querySelector('#status')?.textContent === 'Atualizado');
  await page.waitForFunction(() => document.querySelectorAll('.sparkline:not(.stale)').length === 4);
  assert.deepEqual(historyRequests, { BTCBRL: 1, XRPBRL: 1, XLMUSDT: 1, USDTBRL: 1 });
  assert.equal(dollarRequests, 1, 'Cache de um minuto evita repetir a consulta ao reabrir.');
  assert.equal(await page.locator('#dollar').textContent(), 'USD ' + money(5.216));
  const dollarLayout = await page.evaluate(() => {
    const status = document.querySelector('#status'), dollar = document.querySelector('#dollar'), updated = document.querySelector('#updated');
    const left = status.getBoundingClientRect(), center = dollar.getBoundingClientRect(), right = updated.getBoundingClientRect();
    return { between: center.left > left.right && center.right < right.left,
      centered: Math.abs((center.left + center.right) / 2 - 200) < 1,
      sameFont: ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight'].every(key => getComputedStyle(status)[key] === getComputedStyle(dollar)[key]) };
  });
  assert.deepEqual(dollarLayout, { between: true, centered: true, sameFont: true });
  report.commercialDollarCenteredWithSameFontAndCache = true;
  for (const coin of displayedCoins) {
    const row = page.locator(`.quote[data-coin="${coin}"]`);
    const chart = await row.locator('svg[data-coin-chart]').boundingBox();
    const label = await row.locator('.coin').boundingBox();
    const price = await row.locator('.price-block').boundingBox();
    assert.ok(chart.x > label.x + label.width && chart.x + chart.width <= price.x);
    assert.ok((await row.locator('.sparkline-line').getAttribute('d')).split('L').length >= 95);
    assert.ok(await row.locator(`.sparkline.${coin === 'XRP' ? 'negative' : 'positive'}`).count());
  }
  report.chartsAndFiveMinuteCache = true;
  // O popup real tem só a altura do conteúdo, não a altura inteira da aba de teste.
  const popupHeight = await page.locator('main').evaluate(element => element.offsetHeight);
  await page.setViewportSize({ width: 400, height: popupHeight });
  const chartCache = await page.evaluate(async () => (await chrome.storage.local.get('chartCacheV1')).chartCacheV1.symbols);
  for (const coin of displayedCoins) {
    const row = page.locator(`.quote[data-coin="${coin}"]`);
    const chart = await row.locator('[data-coin-chart]').boundingBox();
    const open = openingPrices[coin];
    const current = currentPrices[coin];
    const formatPrice = value => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL',
      minimumFractionDigits: coin === 'BTC' ? 0 : 2, maximumFractionDigits: coin === 'BTC' ? 0 : 2 }).format(value);
    let end;
    for (const fraction of [.995, .005, .25, .5, .75, .5]) {
      const mouseX = Math.round(chart.x + chart.width * fraction);
      const svgX = (mouseX - chart.x) / chart.width * 120;
      await page.mouse.move(mouseX, chart.y + chart.height / 2);
      // Leitura no próximo frame, sem espera pelo tooltip ou pelo próximo ticker.
      const hover = await page.evaluate(coin => new Promise(resolve => requestAnimationFrame(() => {
        const marker = document.querySelector(`[data-coin="${coin}"] .sparkline-selection`);
        const tooltip = [...document.querySelectorAll('.chart-tooltip')].find(node => getComputedStyle(node).display !== 'none');
        const dot = marker?.querySelector('circle');
        const bounds = tooltip?.getBoundingClientRect();
        resolve({ at: Number(marker?.dataset.time), price: Number(marker?.dataset.price),
          x: Number(dot?.getAttribute('cx')), y: Number(dot?.getAttribute('cy')),
          text: tooltip?.querySelector('strong')?.textContent, dateTime: tooltip?.querySelector('time')?.dateTime,
          visible: !!bounds?.width && !!bounds?.height, noTransition: tooltip && getComputedStyle(tooltip).transitionDuration === '0s',
          inside: bounds && bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight,
          noTitle: !document.querySelector(`[data-coin="${coin}"] .sparkline`).hasAttribute('title') });
      })), coin);
      assert.ok(hover.visible && hover.noTransition && hover.inside && hover.noTitle, JSON.stringify({ coin, fraction, hover }));
      assert.equal(hover.text, `${coin} · ${formatPrice(hover.price)}`);
      assert.equal(hover.dateTime, new Date(hover.at).toISOString());
      assert.ok(hover.y >= 3 && hover.y <= 33);
      if (fraction > .99) {
        end = hover.at;
        assert.ok(Math.abs(Date.now() - end) < 15000);
        assert.equal(hover.price, current);
        assert.equal(hover.x, 117);
      } else if (fraction < .01) {
        assert.equal(hover.at, end - 86400000);
        assert.equal(hover.price, open);
        assert.equal(hover.x, 3);
      } else {
        const points = coin === 'WLT' ? chartCache.BTCBRL.points.map(([at, price]) => [at,
          .01 * price + 100 * new Map(chartCache.XRPBRL.points).get(at) +
          10000 * (new Map(chartCache.XLMUSDT.points).get(at) * new Map(chartCache.USDTBRL.points).get(at))]) : coin === 'XLM' ? chartCache.XLMUSDT.points.map(([at, price]) =>
          [at, price * chartCache.USDTBRL.points.find(([time]) => time === at)[1]]) : chartCache[`${coin}BRL`].points;
        const targetTime = end - 86400000 + (svgX - 3) / 114 * 86400000;
        const expected = [...points].sort((a, b) => Math.abs(a[0] - targetTime) - Math.abs(b[0] - targetTime))[0];
        assert.deepEqual([hover.at, hover.price], expected);
        assert.ok(Math.abs(hover.x - svgX) <= 1);
      }
    }
    await noOverflow();
    await page.screenshot({ path: join(artifacts, `hover-${coin}.png`) });
    await page.mouse.move(10, 10);
    assert.equal(await row.locator('.sparkline-selection').count(), 0);
    assert.equal(await page.locator('.chart-tooltip:visible').count(), 0);
  }
  report.instantHoverPriceTimeAndMarker = true;
  async function comparison(coin) {
    return page.evaluate(coin => new Promise(resolve => requestAnimationFrame(() => {
      const row = document.querySelector(`[data-coin="${coin}"]`);
      const origin = row.querySelector('.sparkline-range');
      const end = row.querySelector('.sparkline-selection');
      const result = document.querySelector('[data-comparison-change]');
      const tooltip = result?.closest('.chart-tooltip');
      const bounds = tooltip?.getBoundingClientRect();
      const chart = row.querySelector('[data-coin-chart]').getBoundingClientRect();
      resolve({ start: Number(origin?.dataset.startPrice), startTime: Number(origin?.dataset.startTime),
        end: Number(end?.dataset.price), endTime: Number(end?.dataset.time), change: Number(result?.dataset.comparisonChange),
        positive: result?.classList.contains('positive'), negative: result?.classList.contains('negative'),
        text: result?.textContent, below: bounds?.top >= chart.bottom,
        inside: bounds && bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight,
        cursor: getComputedStyle(row.querySelector('.sparkline')).cursor,
        visible: tooltip && getComputedStyle(tooltip).display !== 'none',
        width: Number(origin?.querySelector('rect').getAttribute('width')) });
    })), coin);
  }
  for (const coin of displayedCoins) {
    const row = page.locator(`.quote[data-coin="${coin}"]`);
    const chart = await row.locator('[data-coin-chart]').boundingBox();
    const left = Math.round(chart.x + 1), right = Math.round(chart.x + chart.width - 1), y = chart.y + chart.height / 2;
    const open = openingPrices[coin];
    const current = currentPrices[coin];
    for (const reverse of [false, true]) {
      await page.mouse.move(reverse ? right : left, y);
      await page.mouse.down();
      const zero = await comparison(coin);
      assert.equal(zero.change, 0);
      assert.equal(zero.width, 0);
      await page.mouse.move(reverse ? left : right, y, { steps: 5 });
      const measured = await comparison(coin);
      assert.deepEqual([measured.start, measured.end], reverse ? [current, open] : [open, current]);
      const expectedChange = (measured.end / measured.start - 1) * 100;
      assert.equal(measured.change, expectedChange);
      assert.equal(measured.positive, expectedChange > 0);
      assert.equal(measured.negative, expectedChange < 0);
      assert.ok(measured.visible && measured.below && measured.inside && measured.width === 114 && measured.cursor === 'none', JSON.stringify(measured));
      assert.equal(measured.startTime, zero.startTime);
      if (!reverse) await page.screenshot({ path: join(artifacts, `drag-${coin}.png`) });
      await page.mouse.up();
      assert.equal(await row.locator('.sparkline-range').count(), 0);
      assert.equal(await page.locator('[data-comparison-change]').count(), 0);
    }
    // Captura do ponteiro limita a seleção à extremidade e encerra ao soltar fora.
    await page.mouse.move(left, y);
    await page.mouse.down();
    await page.mouse.move(right + 40, y);
    assert.equal(Number(await row.locator('.sparkline-selection').getAttribute('data-price')), current);
    await page.mouse.up();
    assert.equal(await row.locator('.sparkline-range').count(), 0);
    assert.equal(await row.locator('.sparkline-selection').count(), 0);
  }
  const btcChart = await page.locator('[data-coin-chart="BTC"]').boundingBox();
  const btcRight = Math.round(btcChart.x + btcChart.width - 1), btcY = btcChart.y + btcChart.height / 2;
  // A cotação ao vivo pode mudar; o denominador escolhido no clique não muda.
  await page.mouse.move(btcRight, btcY);
  await page.mouse.down();
  const frozen = await comparison('BTC');
  btcPrice = 450000;
  await page.waitForFunction(() => document.querySelector('#price-BTC')?.textContent === 'R$\u00a0450.000');
  assert.deepEqual(await page.locator('.quote[data-coin="BTC"] .sparkline-range').getAttribute('data-start-price'), String(frozen.start));
  assert.equal((await comparison('BTC')).change, 0);
  await page.mouse.up();
  assert.equal(Number(await page.locator('.quote[data-coin="BTC"] .sparkline-selection').getAttribute('data-price')), 450000);
  btcPrice = 437696.99;
  await page.waitForFunction(() => document.querySelector('#price-BTC')?.textContent === 'R$\u00a0437.697');
  for (const cancel of ['escape', 'blur']) {
    await page.mouse.move(btcRight, btcY);
    await page.mouse.down();
    assert.equal(await page.locator('.sparkline-range').count(), 1);
    if (cancel === 'escape') await page.keyboard.press('Escape');
    else await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    assert.equal(await page.locator('.sparkline-range').count(), 0);
    await page.mouse.up();
  }
  await page.mouse.move(10, 10);
  report.dragComparisonBothDirectionsAndCancellation = true;
  report.dragOriginStableDuringLiveUpdates = true;
  await page.setViewportSize({ width: 400, height: 600 });
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator('#details').isHidden(), true);
  assert.equal(await page.locator('#launch').isHidden(), true);
  assert.equal(await page.locator('#details-toggle').innerText(), 'Mostrar detalhes');
  assert.doesNotMatch(await page.locator('body').innerText(), /Binance|Cripto|\/ BRL/i);
  const header = await page.locator('.connection').boundingBox();
  const quotes = await page.locator('.quotes').boundingBox();
  const toggle = await page.locator('#details-toggle').boundingBox();
  assert.ok(header.y + header.height <= quotes.y && toggle.y >= quotes.y + quotes.height);
  assert.equal(await page.locator('#price-BTC').textContent(), 'R$\u00a0437.697');
  assert.equal(await page.locator('#price-XRP').textContent(), money(8.058));
  assert.equal(await page.locator('#price-XLM').textContent(), money(0.2314 * 5.217));
  assert.ok(await page.locator('.mantine-Paper-root').count() > 0);
  assert.equal(await page.evaluate(() => document.fonts.check('12px "Inter Variable"')), true);
  report.compactHeight = await page.locator('main').evaluate(element => element.offsetHeight);
  assert.ok(report.compactHeight < 350);
  await noOverflow();
  await page.locator('main').screenshot({ path: join(artifacts, 'compact.png') });
  report.layoutAndQuotes = true;

  await expand();
  await allReadOnly();
  for (const coin of ['BTC', 'XRP', 'XLM']) {
    for (const field of ['quantity', 'average']) assert.equal(await page.locator(`#${field}-${coin}`).inputValue(), legacy[`position:${coin}:${field}`]);
  }
  const expectedTotal = currentPrices.WLT;
  const expectedCost = 4000 + 1000 + 10000 * .91234567;
  const expectedProfit = expectedTotal - expectedCost;
  assert.equal(await page.locator('#price-WLT').textContent(), money(expectedTotal));
  assert.equal(await page.locator('#change-WLT').textContent(), '+' + money(expectedProfit) + `(${percentage(expectedProfit / expectedCost * 100)}%)`);
  assert.match(await page.locator('#change-WLT').getAttribute('title'), /sobre o custo/);
  assert.equal(await page.locator('.wallet-summary').count(), 0);
  assert.equal(await page.locator('#details .mantine-Paper-root').count(), 1);
  assert.ok(await page.locator('#details .positions-card #launch').isVisible());
  assert.match(await page.locator('[data-coin-chart="WLT"]').getAttribute('aria-label'), /quantidades atuais/);
  report.syntheticWalletValueProfitAndChart = true;
  report.detailsHeight = await page.locator('main').evaluate(element => element.offsetHeight);
  assert.ok(report.detailsHeight <= 600, String(report.detailsHeight));
  await page.locator('main').screenshot({ path: join(artifacts, 'details.png') });
  report.preservedLegacyAndFullPrecision = true;
  await page.locator('#backup-open').click();
  await page.locator('#backup-view').waitFor();
  const exportDownload = page.waitForEvent('download');
  await page.locator('#backup-export').click();
  const backupFile = await exportDownload;
  const exported = parseBackup(await readFile(await backupFile.path(), 'utf8'));
  assert.equal(exported.data['position:XLM:average'], '0,91234567');
  assert.equal(exported.data['position:XRP:quantity'], '100');
  assert.equal(exported.data.ledgerV1.entries.length, 0);
  assert.deepEqual(await page.evaluate(keys => chrome.storage.local.get(keys), Object.keys(legacy)), legacy);
  await page.locator('#backup-view .back').click();
  await page.locator('#overview').waitFor();
  report.exportBackupPreservesWallet = true;
  await page.locator('#quantity-BTC').focus();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('999');
  assert.equal(await page.locator('#quantity-BTC').inputValue(), '0,01');
  assert.deepEqual(await page.evaluate(keys => chrome.storage.local.get(keys), Object.keys(legacy)), legacy);
  report.allAssetsLocked = true;

  await fill('XRP', 'buy', '100', '2.000');
  assert.deepEqual(await page.locator('#asset-options label').allTextContents(), ['BTC', 'XRP', 'XLM']);
  assert.equal(await page.locator('#preview-quantity').textContent(), '200 XRP');
  assert.equal(await page.locator('#preview-average').textContent(), 'R$ 15');
  await page.waitForFunction(() => ['entry-quantity', 'entry-total'].every(id => {
    const label = document.querySelector(`label[for="${id}"]`).getBoundingClientRect();
    return label.bottom <= document.getElementById(id).getBoundingClientRect().top + 1;
  }));
  for (const id of ['entry-quantity', 'entry-total']) {
    const label = await page.locator(`label[for="${id}"]`).boundingBox();
    const input = await page.locator(`#${id}`).boundingBox();
    assert.ok(label.y + label.height <= input.y + 1);
  }
  await page.locator('main').screenshot({ path: join(artifacts, 'entry.png') });
  await page.evaluate(() => { const form = document.querySelector('#entry-form'); form.requestSubmit(); form.requestSubmit(); });
  await page.locator('#overview').waitFor();
  assert.equal(await count(), 1);
  assert.equal(await page.locator('#quantity-XRP').inputValue(), '200');
  assert.equal(await page.locator('#average-XRP').inputValue(), '15');
  assert.equal(await page.locator('#price-WLT').textContent(), money(.01 * btcPrice + 200 * 8.058 + 10000 * (.2314 * 5.217)));
  assert.equal(await page.locator('#quantity-XRP').evaluate(element => element.readOnly), true);
  await allReadOnly();
  await fill('XRP', 'sell', '50', '1.000');
  assert.equal(await page.locator('#preview-average').textContent(), 'R$ 15');
  assert.equal(await page.locator('#preview-result').textContent(), '+' + money(250));
  await save();
  assert.equal(await count(), 2);
  assert.equal(await page.locator('#quantity-XRP').inputValue(), '150');
  assert.equal(await page.locator('#average-XRP').inputValue(), '15');
  assert.equal(await page.locator('#price-WLT').textContent(), money(.01 * btcPrice + 150 * 8.058 + 10000 * (.2314 * 5.217)));
  const changedProfit = .01 * btcPrice + 150 * 8.058 + 10000 * (.2314 * 5.217) - (4000 + 2250 + 10000 * .91234567);
  assert.equal(await page.locator('#change-WLT span').first().textContent(), '+' + money(changedProfit));
  assert.ok(await page.locator('#change-WLT.positive').count());
  await noOverflow();
  report.buySellAndDuplicateSubmit = true;

  await fill('XRP', 'sell', '151', '1.000');
  await page.locator('#entry-save').click();
  await page.waitForFunction(() => document.querySelector('#entry-error')?.textContent.includes('Saldo insuficiente'));
  assert.equal(await count(), 2);
  await page.locator('#entry-quantity').fill('152,12345678');
  await page.close();
  page = await context.newPage();
  await page.goto(url);
  await ready();
  assert.equal(await page.locator('#details').isHidden(), true);
  await expand();
  await page.locator('#launch').click();
  assert.equal(await page.locator('#entry-quantity').inputValue(), '152,12345678');
  assert.equal(await page.getByRole('radio', { name: 'Venda', exact: true }).isChecked(), true);
  assert.equal(await count(), 2);
  await page.locator('.back').click();
  await page.locator('#history-open').click();
  assert.equal(await page.locator('#invested').textContent(), money(4000 + 2250 + 10000 * .91234567));
  assert.equal(await page.locator('#realized').textContent(), '+' + money(250));
  assert.equal(await page.locator('.history-item').count(), 2);
  assert.equal(await page.locator('.delete-entry').count(), 2);
  await page.locator('main').screenshot({ path: join(artifacts, 'history.png') });
  const [purchase, sale] = await entries();
  await requestDelete(purchase.id); // A compra é anterior à venda: não é a última.
  assert.match(await page.locator('#delete-description').textContent(), /compra de 100 XRP/);
  await page.locator('main').screenshot({ path: join(artifacts, 'delete-confirm.png') });
  await page.locator('#delete-cancel').click();
  assert.equal(await count(), 2);
  await requestDelete(purchase.id);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#delete-confirm').count(), 0);
  assert.equal(await count(), 2);

  await requestDelete(purchase.id);
  await page.evaluate(() => {
    const original = chrome.storage.local.set.bind(chrome.storage.local);
    window.restoreStorage = () => { chrome.storage.local.set = original; };
    chrome.storage.local.set = patch => patch.ledgerV1 ? Promise.reject(new Error('Falha de exclusão simulada')) : original(patch);
  });
  await page.locator('#delete-save').click();
  await page.waitForFunction(() => document.querySelector('#history-error')?.textContent.includes('Falha de exclusão'));
  assert.equal(await count(), 2);
  await page.evaluate(() => window.restoreStorage());
  await confirmDelete();
  assert.equal(await count(), 1);
  assert.match(await page.locator('.history-item p').textContent(), /500,00/);
  assert.equal(await page.locator('#realized').textContent(), '+' + money(500));
  await page.locator('.back').click();
  assert.equal(await page.locator('#quantity-XRP').inputValue(), '50');
  assert.equal(await page.locator('#average-XRP').inputValue(), '10');
  assert.equal(await page.locator('#price-WLT').textContent(), money(.01 * btcPrice + 50 * 8.058 + 10000 * (.2314 * 5.217)));
  await allReadOnly();
  await page.locator('#history-open').click();
  await requestDelete(sale.id);
  await confirmDelete();
  assert.equal(await count(), 0);
  await page.locator('.back').click();
  assert.equal(await page.locator('#quantity-XRP').inputValue(), '100');
  assert.equal(await page.locator('#average-XRP').inputValue(), '10');
  await allReadOnly();
  report.draftOversellAndIndividualDeletion = true;
  report.cancelAndDeleteFailurePreserveData = true;

  // Saldo final positivo não permite remover uma compra que cobre uma venda anterior.
  await fill('XLM', 'buy', '100', '100');
  await save();
  await fill('XLM', 'sell', '10.050', '10.050');
  await save();
  await fill('XLM', 'buy', '100', '100');
  await save();
  const [oldBuy, coveredSale, newerBuy] = await entries();
  await page.locator('#history-open').click();
  await requestDelete(oldBuy.id);
  await page.locator('#delete-save').click();
  await page.waitForFunction(() => document.querySelector('#history-error')?.textContent.includes('venda posterior'));
  assert.equal(await count(), 3);
  await page.locator('main').screenshot({ path: join(artifacts, 'blocked-delete.png') });
  await page.locator('#delete-cancel').click();
  for (const item of [coveredSale, oldBuy, newerBuy]) {
    await requestDelete(item.id);
    await confirmDelete();
  }
  assert.equal(await count(), 0);
  await page.reload();
  await ready();
  await expand();
  assert.equal(await count(), 0);
  assert.equal(await page.locator('#quantity-XLM').inputValue(), '10.000');
  await allReadOnly();
  report.invalidDeletionBlockedAndRemovalPersisted = true;

  // Falha ao gravar uma operação deve preservar a carteira e permitir tentar de novo.
  await page.evaluate(() => {
    const original = chrome.storage.local.set.bind(chrome.storage.local);
    window.restoreStorage = () => { chrome.storage.local.set = original; };
    chrome.storage.local.set = patch => patch.ledgerV1 ? Promise.reject(new Error('Falha de gravação simulada')) : original(patch);
  });
  await fill('BTC', 'buy', '0,01', '4.000');
  await page.locator('#entry-save').click();
  await page.waitForFunction(() => document.querySelector('#entry-error')?.textContent.includes('Falha de gravação'));
  assert.equal(await count(), 0);
  await page.evaluate(() => window.restoreStorage());
  await save();
  assert.equal(await count(), 1);
  await page.locator('#history-open').click();
  await requestDelete((await entries())[0].id);
  await confirmDelete();
  await page.locator('.back').click();
  assert.equal(await page.locator('#quantity-BTC').inputValue(), '0,01');
  await allReadOnly();
  report.failedSaveAndRetry = true;

  // Duas janelas gravando ativos distintos não podem perder um lançamento.
  await fill('BTC', 'buy', '0,01', '4.000');
  const second = await context.newPage();
  await second.goto(url);
  await ready(second);
  // Um novo rascunho deve ter outro ID; o valor salvo representa o mesmo rascunho.
  await second.evaluate(() => chrome.storage.local.remove('tradeDraftV1'));
  await second.reload();
  await ready(second);
  await fill('XLM', 'buy', '100', '100', second);
  await Promise.all([save(page), save(second)]);
  await page.waitForFunction(async () => (await chrome.storage.local.get('ledgerV1')).ledgerV1.entries.length === 2);
  await page.waitForFunction(() => document.querySelector('#quantity-XLM')?.value === '10100');
  assert.equal(await page.locator('#quantity-BTC').inputValue(), '0,02');
  await second.close();
  report.concurrentWrites = true;

  offline = true;
  await context.setOffline(true);
  await page.reload();
  await ready();
  await page.waitForFunction(() => document.querySelector('#status')?.textContent.includes('preços anteriores'));
  assert.equal(await page.locator('.sparkline.stale').count(), 4);
  assert.equal(await page.locator('.sparkline-note').first().textContent(), 'Anterior');
  assert.equal(await page.locator('#price-XLM').textContent(), money(0.2314 * 5.217));
  await expand();
  assert.equal(await page.locator('#dollar').textContent(), 'USD ' + money(5.216) + '*');
  assert.equal(await page.locator('#dollar').getAttribute('data-stale'), 'true');
  assert.match(await page.locator('#price-WLT').getAttribute('title'), /preços anteriores/);
  assert.equal(await page.locator('.wallet-quote.stale').count(), 1);
  await fill('XRP', 'buy', '10', '100');
  await save();
  assert.equal(await count(), 3);
  assert.equal(await page.locator('#quantity-XRP').inputValue(), '110');
  await noOverflow();
  report.offlineCacheAndTrade = true;
  offline = false;
  historyFailure = true;
  await context.setOffline(false);
  await page.evaluate(() => chrome.storage.local.remove('chartCacheV1'));
  await page.reload();
  await ready();
  await page.waitForFunction(() => document.querySelectorAll('.sparkline-placeholder').length === 4 &&
    [...document.querySelectorAll('.sparkline-placeholder')].every(node => node.textContent === 'Sem gráfico'));
  await page.waitForFunction(() => document.querySelector('#status')?.textContent === 'Atualizado');
  assert.equal(await page.locator('#price-XRP').textContent(), money(8.058));
  assert.equal(await count(), 3);
  await noOverflow();
  report.historyFailureDoesNotBlockQuotesOrWallet = true;
  dollarFailure = true;
  await page.evaluate(async () => {
    const cache = (await chrome.storage.local.get('usdBrlV1')).usdBrlV1;
    await chrome.storage.local.set({ usdBrlV1: { ...cache, eventAt: Date.now() - 180000, observedAt: Date.now() - 120000 } });
  });
  await page.reload();
  await ready();
  await page.waitForFunction(() => document.querySelector('#dollar')?.dataset.stale === 'true');
  assert.equal(await page.locator('#dollar').textContent(), 'USD ' + money(5.216) + '*');
  await page.evaluate(() => chrome.storage.local.remove('usdBrlV1'));
  await page.reload();
  await ready();
  await page.waitForFunction(() => document.querySelector('#status')?.textContent === 'Atualizado');
  assert.equal(await page.locator('#dollar').textContent(), 'USD —');
  assert.equal(await page.locator('#price-XLM').textContent(), money(0.2314 * 5.217));
  assert.equal(await count(), 3);
  await noOverflow();
  report.dollarUnavailableAndOfflineDoNotAffectCryptoOrWallet = true;

  // Exemplos de perda e de uma carteira maior, sempre no perfil temporário.
  historyFailure = false;
  dollarFailure = false;
  await page.evaluate(() => chrome.storage.local.set({ ledgerV1: { version: 1, opening: {}, entries: [] }, tradeDraftV1: null,
    'position:BTC:quantity': '', 'position:BTC:average': '',
    'position:XRP:quantity': '100', 'position:XRP:average': '20',
    'position:XLM:quantity': '', 'position:XLM:average': '' }));
  await page.reload();
  await ready();
  await page.waitForFunction(() => document.querySelectorAll('.sparkline:not(.stale)').length === 4);
  assert.equal(await page.locator('#price-WLT').textContent(), money(100 * 8.058));
  assert.equal(await page.locator('#change-WLT').textContent(), money(100 * 8.058 - 2000) + `(${percentage((100 * 8.058 - 2000) / 2000 * 100)}%)`);
  assert.equal(await page.locator('#change-WLT.negative').count(), 1);
  assert.equal(await page.locator('.wallet-quote .sparkline.negative').count(), 1);
  await page.evaluate(() => chrome.storage.local.set({
    'position:XRP:quantity': '15.432,11', 'position:XRP:average': '7,41234567',
    'position:XLM:quantity': '21.876,54', 'position:XLM:average': '0,91234567' }));
  await page.reload();
  await ready();
  await page.waitForFunction(() => document.querySelectorAll('.sparkline:not(.stale)').length === 4);
  const largeTotal = 15432.11 * 8.058 + 21876.54 * (.2314 * 5.217);
  assert.equal(await page.locator('#price-WLT').textContent(), money(largeTotal));
  assert.equal(await page.locator('#price-WLT').evaluate(node => {
    const range = document.createRange(); range.selectNodeContents(node);
    return range.getClientRects().length === 1 && range.getBoundingClientRect().width <= node.getBoundingClientRect().width;
  }), true, 'Total de seis dígitos deve caber em uma linha.');
  await noOverflow();
  await page.locator('main').screenshot({ path: join(artifacts, 'wallet-compact.png') });
  await expand();
  await allReadOnly();
  assert.equal(await page.locator('#quantity-XRP').inputValue(), '15.432,11');
  assert.equal(await page.locator('#quantity-XLM').inputValue(), '21.876,54');
  await page.locator('main').screenshot({ path: join(artifacts, 'wallet-details.png') });
  await page.locator('#details-toggle').click();
  assert.equal(await page.locator('#details').isHidden(), true);
  assert.equal(await page.locator('#launch').isHidden(), true);
  assert.equal(await page.locator('#price-WLT').isVisible(), true);
  report.walletLossColorLargeAmountsAndCollapsedDetails = true;

  // Código de recuperação da Wallet web: confere, só grava na confirmação e guarda a carteira anterior.
  const stored = () => page.evaluate(() => chrome.storage.local.get(null));
  const beforeCode = await stored();
  await expand();
  await page.locator('#backup-open').click();
  await page.locator('#backup-view').waitFor();
  await page.locator('#recovery-code').fill('WLT1;BTC=0@0');
  await page.locator('#recovery-preview').click();
  await page.locator('#backup-error').waitFor();
  await page.locator('#recovery-code').fill('WLT1;BTC=0@0;XRP=15432,11@7,41234567;XLM=21876,54@0,91234567');
  await page.locator('#recovery-preview').click();
  await page.locator('#backup-preview').waitFor();
  assert.match(await page.locator('#backup-XRP').textContent(), /15\.432,11/);
  assert.match(await page.locator('#backup-XLM').textContent(), /21\.876,54/);
  await page.locator('#backup-cancel').click();
  assert.deepEqual((await stored())['position:XRP:quantity'], beforeCode['position:XRP:quantity']);
  await page.locator('#recovery-code').fill('WLT1;BTC=0,01@400000;XRP=100@10;XLM=10000@0,91234567');
  await page.locator('#recovery-preview').click();
  await page.locator('#backup-preview').waitFor();
  await page.locator('main').screenshot({ path: join(artifacts, 'backup-code.png') });
  await page.locator('#backup-confirm').click();
  await page.locator('#overview').waitFor();
  assert.equal(await page.locator('#quantity-XRP').inputValue(), '100');
  assert.equal(await page.locator('#average-XLM').inputValue(), '0,91234567');
  const afterCode = await stored();
  assert.equal(afterCode.ledgerV1.entries.length, 0);
  assert.equal(afterCode.beforeImportV1['position:XRP:quantity'], '15.432,11');
  await page.locator('#backup-open').click();
  assert.ok(await page.locator('#backup-previous').isVisible());
  await noOverflow();
  report.recoveryCodeImportsWithPreviewAndKeepsPrevious = true;

  // Importar arquivo: o popup abre a extensão numa aba (o seletor de arquivo fecha o popup) e o
  // arquivo traz saldos E histórico.
  const comLancamento = { 'position:BTC:quantity': '0,01', 'position:BTC:average': '400.000',
    'position:XRP:quantity': '100', 'position:XRP:average': '10',
    'position:XLM:quantity': '10.000', 'position:XLM:average': '0,91234567' };
  comLancamento.ledgerV1 = appendEntry(readLedger(), legacyPositions(comLancamento),
    { id: 'teste-arquivo-1', coin: 'XRP', type: 'buy', quantity: '50', total: '500', createdAt: Date.now() - 60_000 });
  const arquivo = createBackup(comLancamento);
  const [aba] = await Promise.all([context.waitForEvent('page'), page.locator('#backup-import').click()]);
  assert.match(aba.url(), /popup\.html\?aba=backup$/);
  await aba.locator('#backup-view').waitFor();
  await aba.locator('#backup-file').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(arquivo)) });
  await aba.locator('#backup-preview').waitFor();
  assert.match(await aba.locator('#backup-preview').textContent(), /1 lançamento\(s\)/);
  assert.match(await aba.locator('#backup-XRP').textContent(), /150/);
  await aba.locator('#backup-confirm').click();
  await aba.locator('#overview').waitFor();
  const depoisDoArquivo = await aba.evaluate(() => chrome.storage.local.get(null));
  assert.equal(depoisDoArquivo.ledgerV1.entries.length, 1);
  assert.equal(depoisDoArquivo.ledgerV1.entries[0].id, 'teste-arquivo-1');
  assert.equal(depoisDoArquivo.beforeImportV1['position:XRP:quantity'], '100');
  report.fileImportOpensTabAndKeepsHistory = true;
  assert.deepEqual(errors, []);
  report.errors = errors;
  await writeFile(join(artifacts, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ artifacts, ...report }, null, 2));
} finally {
  await context.close();
}
