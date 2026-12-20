import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { MantineProvider, createTheme, Paper, Group, Stack, Text, Title, Button, TextInput, SegmentedControl, ThemeIcon, ActionIcon, FocusTrap, Tooltip } from '@mantine/core';
import { ArrowLeft, Bitcoin, ChevronDown, Clock3, History, Plus, Trash2, Wallet, Download, Upload, RefreshCw, ShieldCheck } from 'lucide-react';
import '@mantine/core/styles.css';
import '@fontsource-variable/inter/index.css';
import '../popup.css';
import { createPopupStore } from '../../comum/carteira.mjs';
import { COINS, parseAmount, portfolio } from '../../comum/model.mjs';
import { sparklineGeometry, walletHistory } from '../../comum/history.mjs';
import { armazenamento } from '../armazenamento.mjs';
import { registerApp } from '../pwa.mjs';

const theme = createTheme({
  fontFamily: 'Inter Variable, Inter, sans-serif', primaryColor: 'blue', defaultRadius: 'md',
  colors: { dark: ['#e8edf3', '#c8d0db', '#a3acb9', '#778291', '#303640', '#252b34', '#191c22', '#101216', '#0c0e12', '#080a0d'] },
  headings: { fontFamily: 'Inter Variable, Inter, sans-serif' },
  components: {
    Paper: { defaultProps: { withBorder: true, radius: 'md' }, styles: { root: { backgroundColor: 'var(--surface)' } } },
    Button: { defaultProps: { size: 'xs' } },
    TextInput: { defaultProps: { size: 'xs', radius: 'sm' } },
  },
});
const store = createPopupStore({ storage: armazenamento,
  textos: { salvo: 'Salvo neste aparelho', rascunho: 'Rascunho salvo neste aparelho', reabrir: 'Reabra o aplicativo.' } });
const actions = store.actions;
registerApp();
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const bitcoinMoney = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 0, maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const decimal = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 8 });
const time = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const fullTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'medium' });
const chartTime = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const formatMoney = value => value === null ? '—' : money.format(value);
const signedMoney = value => `${value > 0 ? '+' : ''}${money.format(value)}`;
const resultClass = value => value < 0 ? 'negative' : value > 0 ? 'positive' : '';
const quantityOf = position => (typeof position.quantity === 'number' ? position.quantity : parseAmount(position.quantity)) ?? 0;

function CoinIcon({ coin }) {
  if (coin === 'BTC') return <Bitcoin size={20} strokeWidth={1.7} />;
  if (coin === 'WLT') return <Wallet size={19} strokeWidth={1.7} />;
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
    {coin === 'XRP' ? <><path d="m4 5 4 4a5.7 5.7 0 0 0 8 0l4-4" /><path d="m4 19 4-4a5.7 5.7 0 0 1 8 0l4 4" /></>
      : <><path d="M5.5 13.7A7 7 0 0 1 17.7 7.1M18.5 10.3A7 7 0 0 1 6.3 16.9M3 16 21 6M3 19 21 9" /></>}
  </svg>;
}

function Connection({ state }) {
  const dollar = state.dollar;
  const dollarDescription = dollar
    ? `Dólar comercial USD/BRL · compra · AwesomeAPI. Cotação de ${fullTime.format(dollar.eventAt)}. Consultada em ${fullTime.format(dollar.observedAt)}.${dollar.stale ? ' Consulta indisponível; mostrando o último valor salvo.' : ''}`
    : 'Dólar comercial USD/BRL indisponível. Aguardando cotação da AwesomeAPI.';
  return <header className="connection">
    <Text component="span" id="status" role="status" className={state.live ? 'live' : ''}>{state.status}</Text>
    <Text component="span" id="dollar" title={dollarDescription} aria-label={dollar ? `Dólar comercial: ${money.format(dollar.price)}${dollar.stale ? ', cotação anterior' : ''}` : dollarDescription}
      data-stale={dollar?.stale || undefined}>USD {dollar ? money.format(dollar.price) : '—'}{dollar?.stale ? '*' : ''}</Text>
    {state.updatedAt && <span className="updated-wrap"><Clock3 size={11} aria-hidden="true" />
      <time id="updated" dateTime={new Date(state.updatedAt).toISOString()} title={`Última consulta completa: ${fullTime.format(state.updatedAt)}`} aria-label={`Última atualização: ${time.format(state.updatedAt)}`}>{time.format(state.updatedAt)}</time>
      <ActionIcon id="refresh" variant="subtle" color="gray" size={30} aria-label="Atualizar cotações" onClick={actions.refresh}><RefreshCw size={13} /></ActionIcon>
    </span>}
  </header>;
}

function Sparkline({ coin, series, loading, empty = false }) {
  const [cursorX, setCursorX] = useState(null);
  const [drag, setDrag] = useState(null);
  const dragRef = useRef(null);
  const [tooltipAt, setTooltipAt] = useState(null);
  const [touching, setTouching] = useState(false);
  // Congela somente o gráfico consultado durante o arraste, inclusive o preço inicial.
  // As cotações e os outros gráficos continuam recebendo atualizações normalmente.
  const chartSeries = drag?.series ?? series;
  const geometry = chartSeries && sparklineGeometry(chartSeries.points);
  function finishDrag(event, cancelled = false) {
    const active = dragRef.current;
    if (!active || (event?.pointerId != null && event.pointerId !== active.pointerId)) return;
    dragRef.current = null;
    setDrag(null);
    if (active.node.hasPointerCapture(active.pointerId)) active.node.releasePointerCapture(active.pointerId);
    const bounds = active.node.getBoundingClientRect();
    if (cancelled || !event || event.pointerType === 'touch' || event.clientX < bounds.left || event.clientX >= bounds.right ||
        event.clientY < bounds.top || event.clientY >= bounds.bottom) setCursorX(null);
  }
  useEffect(() => {
    const cancel = () => finishDrag(null, true);
    const escape = event => { if (event.key === 'Escape' && dragRef.current) { event.preventDefault(); cancel(); } };
    const hidden = () => { if (document.hidden) cancel(); };
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', escape);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, []);
  if (!geometry) return <div className="sparkline-placeholder" title={empty ? 'Adicione ativos em Mostrar detalhes → Lançar' : loading ? 'Consultando o histórico das últimas 24 horas' : 'Histórico das últimas 24 horas indisponível'}>{empty ? 'Sem saldo' : loading ? 'Carregando…' : 'Sem gráfico'}</div>;
  // A mesma escala temporal da linha, inclusive nas extremidades parciais de 24h.
  // Recalcular a seleção mantém o marcador alinhado quando chega uma cotação nova.
  const nearestPoint = cursor => geometry.coordinates.reduce((nearest, [x], current, points) =>
    Math.abs(x - cursor) < Math.abs(points[nearest][0] - cursor) ? current : nearest, 0);
  const index = cursorX === null ? null : nearestPoint(cursorX);
  const selected = index === null ? null : chartSeries.points[index];
  const marker = index === null ? null : geometry.coordinates[index];
  const origin = drag && chartSeries.points[drag.startIndex];
  const originMarker = drag && geometry.coordinates[drag.startIndex];
  const change = origin && selected ? (selected[1] / origin[1] - 1) * 100 : null;
  const priceFormat = coin === 'BTC' ? bitcoinMoney : money;
  function cursorPosition(event) {
    const bounds = event.currentTarget.getBoundingClientRect();
    setTooltipAt({ x: event.clientX, y: bounds.bottom + 10 });
    return Math.max(0, Math.min(120, (event.clientX - bounds.left) / bounds.width * 120));
  }
  function followCursor(event) {
    if (dragRef.current && event.pointerId !== dragRef.current.pointerId) return;
    if (dragRef.current && !(event.buttons & 1)) finishDrag(event);
    setCursorX(cursorPosition(event));
  }
  function startDrag(event) {
    if (event.button !== 0 || !event.isPrimary || dragRef.current) return;
    const cursor = cursorPosition(event);
    setTouching(event.pointerType === 'touch');
    const active = { series: chartSeries, startIndex: nearestPoint(cursor), node: event.currentTarget, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = active;
    setCursorX(cursor);
    setDrag(active);
  }
  const description = (chartSeries.stale
    ? `${coin}: histórico anterior, de ${fullTime.format(chartSeries.points[0][0])} a ${fullTime.format(chartSeries.points.at(-1)[0])}.`
    : `${coin}: últimas 24 horas em reais. ${chartSeries.change < 0 ? 'Queda' : 'Alta'} de ${percent.format(Math.abs(chartSeries.change)).replace('+', '')}%.`) +
    (coin === 'WLT' ? ' Valor das quantidades atuais aos preços de cada horário; não inclui compras e vendas passadas.' : '') +
    ' Toque e arraste para comparar dois pontos.';
  const tooltip = selected && <>
    {origin ? <>
      <strong className="chart-comparison"><span className={resultClass(change)} data-comparison-change={change}>{coin} · {percent.format(change)}%</span>
        <span>{priceFormat.format(origin[1])} → {priceFormat.format(selected[1])}</span></strong>
      <span className="chart-period">{chartTime.format(origin[0])} → {chartTime.format(selected[0])}{chartSeries.stale ? ' · Anterior' : ''}</span>
    </> : <>
      <strong>{coin} · {priceFormat.format(selected[1])}</strong>
      <time dateTime={new Date(selected[0]).toISOString()}>{chartTime.format(selected[0])}{chartSeries.stale ? ' · Anterior' : ''}</time>
    </>}
  </>;
  return <>
    <div className={`sparkline ${chartSeries.change < 0 ? 'negative' : 'positive'}${chartSeries.stale ? ' stale' : ''}`}
      onPointerEnter={followCursor} onPointerMove={followCursor} onPointerLeave={() => { if (!dragRef.current) setCursorX(null); }}
      onPointerDown={startDrag} onPointerUp={finishDrag} onPointerCancel={event => finishDrag(event, true)}
      onLostPointerCapture={event => finishDrag(event, true)} onDragStart={event => event.preventDefault()}
      tabIndex={0} aria-label={description} onBlur={() => { if (!dragRef.current) setCursorX(null); }}
      onKeyDown={event => {
        if (event.key === 'Escape') { setCursorX(null); return; }
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? chartSeries.points.length - 1
          : Math.max(0, Math.min(chartSeries.points.length - 1, (index ?? 0) + (event.key === 'ArrowRight' ? 1 : -1)));
        const rect = event.currentTarget.getBoundingClientRect();
        setTooltipAt({ x: rect.left + rect.width / 2, y: rect.bottom + 10 });
        setCursorX(geometry.coordinates[next][0]);
      }}>
    <svg viewBox="0 0 120 36" role="img" aria-label={description} data-coin-chart={coin} preserveAspectRatio="none">
      {originMarker && marker && <g className={`sparkline-range ${resultClass(change)}`} data-start-time={origin[0]} data-start-price={origin[1]}>
        <rect x={Math.min(originMarker[0], marker[0])} y="0" width={Math.abs(marker[0] - originMarker[0])} height="36" />
        <line className="sparkline-origin" x1={originMarker[0]} x2={originMarker[0]} y1="0" y2="36" />
        <circle className="sparkline-start-dot" cx={originMarker[0]} cy={originMarker[1]} r="2.5" />
      </g>}
      <line className="sparkline-baseline" x1="3" x2="117" y1={geometry.baseline} y2={geometry.baseline} />
      <path className="sparkline-line" d={geometry.path} />
      {marker ? <g className={`sparkline-selection${origin ? ` ${resultClass(change)}` : ''}`} data-time={selected[0]} data-price={selected[1]}>
        <line className="sparkline-guide" x1={marker[0]} x2={marker[0]} y1="0" y2="36" />
        <circle className="sparkline-dot" cx={marker[0]} cy={marker[1]} r="3" />
      </g> : <circle cx={geometry.end[0]} cy={geometry.end[1]} r="2" fill="currentColor" />}
    </svg>
    {chartSeries.stale && <span className="sparkline-note">Anterior</span>}
    </div>
    {selected && tooltipAt && <div className={`chart-tooltip${touching ? ' touch-tooltip' : ''}`} role="status"
      style={{ left: Math.max(12, Math.min(window.innerWidth - Math.min(340, window.innerWidth - 24) - 12,
        tooltipAt.x - Math.min(340, window.innerWidth - 24) / 2)), top: Math.min(tooltipAt.y, window.innerHeight - 65) }}>{tooltip}</div>}
  </>;
}

function WalletQuote({ state, total }) {
  const series = walletHistory(state.wallet.positions, state.charts, state.quotes);
  const hasPosition = COINS.some(coin => (typeof state.wallet.positions[coin].quantity === 'number'
    ? state.wallet.positions[coin].quantity : parseAmount(state.wallet.positions[coin].quantity)) > 0);
  const stale = hasPosition && (!state.fresh || total.stale);
  const resultDescription = `Resultado em aberto sobre o custo dos ativos atuais: ${total.invested === null ? 'custo indisponível' : money.format(total.invested)}. Não inclui resultados de vendas anteriores.`;
  return <article className={`quote wallet-quote${stale ? ' stale' : ''}`} data-coin="WLT">
    <Group gap={9} wrap="nowrap">
      <ThemeIcon variant="light" color="blue" size={32} radius="md" aria-hidden="true"><CoinIcon coin="WLT" /></ThemeIcon>
      <div className="coin"><Text className="symbol">WLT</Text><Text className="coin-name" title="Wallet · representação da sua carteira">Wallet</Text></div>
    </Group>
    <Sparkline coin="WLT" series={series} loading={!state.ready || state.history.loading.length > 0} empty={state.ready && !hasPosition && total.current === 0} />
    <div className="price-block">
      <strong id="price-WLT" title={`Valor total da carteira${stale ? ' · preços anteriores' : ''}`}>{state.ready ? formatMoney(total.current) : '—'}</strong>
      <span id="change-WLT" className={`change ${resultClass(total.profit)}`} title={resultDescription}>
        {!state.ready ? 'Carregando carteira' : total.profit === null ? 'Resultado indisponível' : <>
          <span>{signedMoney(total.profit)}</span>{total.percent !== null && <span>({percent.format(total.percent)}%)</span>}
        </>}
      </span>
    </div>
  </article>;
}

function Quotes({ state, total }) {
  const { quotes, charts, history } = state;
  return <Paper component="section" aria-label="Cotações em reais" className="quotes">
    {COINS.map(coin => {
      const quote = quotes[coin];
      return <article className={`quote${quote?.stale ? ' stale' : ''}`} data-coin={coin} key={coin}>
        <Group gap={9} wrap="nowrap">
          <ThemeIcon variant="light" color="blue" size={32} radius="md" aria-hidden="true"><CoinIcon coin={coin} /></ThemeIcon>
          <div className="coin"><Text className="symbol">{coin}</Text><Text className="coin-name" title={coin === 'XLM' ? 'Cotação em reais: XLM/USDT × USDT/BRL' : undefined}>{coin === 'BTC' ? 'Bitcoin' : coin === 'XLM' ? 'Stellar' : 'XRP'}</Text></div>
        </Group>
        <Sparkline coin={coin} series={charts[coin]} loading={(coin === 'XLM' ? ['XLMUSDT', 'USDTBRL'] : [`${coin}BRL`]).some(symbol => history.loading.includes(symbol))} />
        <div className="price-block">
          <strong id={`price-${coin}`}>{quote ? (coin === 'BTC' ? bitcoinMoney : money).format(quote.price) : '—'}</strong>
          <span id={`change-${coin}`} className={`change ${quote ? resultClass(quote.change) : ''}`} title={coin === 'XLM' ? 'Variação em reais calculada com os dois pares' : undefined}>{quote ? `${percent.format(quote.change)}% · 24h` : 'Aguardando cotação'}</span>
        </div>
      </article>;
    })}
    <WalletQuote state={state} total={total} />
  </Paper>;
}

function SummaryRow({ label, id, value, className = '', hidden = false }) {
  return <div className="summary-line" hidden={hidden}><span>{label}</span><span id={id} className={className}>{value}</span></div>;
}

function Details({ state, total }) {
  const { wallet, ledger } = state;
  const invalid = COINS.some(coin => !wallet.positions[coin].automatic && ['quantity', 'average'].some(field => Number.isNaN(parseAmount(state.positions[coin][field]))));
  return <section id="details" aria-label="Minha carteira" hidden={!state.expanded}>
    <Paper p={10} className="positions-card">
      <Group className="positions-heading" justify="space-between" wrap="nowrap" gap={6}>
        <Text className="section-label">Meus ativos</Text>
        <Button id="launch" variant="light" leftSection={<Plus size={13} />} disabled={!state.ready} onClick={actions.launch}>Lançar</Button>
      </Group>
      <div className="fields-heading"><span>Ativo</span><span>Quantidade</span><span>Preço médio · R$</span></div>
      <div id="positions">
        {COINS.map(coin => {
          const position = wallet.positions[coin];
          return <div className="position" key={coin}>
            <div className="position-fields"><Text className="position-name">{coin}</Text>
              {['quantity', 'average'].map(field => <TextInput key={field} id={`${field}-${coin}`} data-coin={coin} data-field={field}
                aria-label={field === 'quantity' ? `Quantidade de ${coin}` : `Preço médio de ${coin} em reais`} aria-describedby="input-hint"
                inputMode="decimal" autoComplete="off" spellCheck={false} maxLength={32} placeholder={field === 'quantity' ? '0,00000000' : '0,00'}
                classNames={{ input: 'position-input' }} readOnly disabled={!state.ready}
                title="Somente leitura. Use Lançar para atualizar."
                error={!position.automatic && Number.isNaN(parseAmount(state.positions[coin][field]))}
                value={position.automatic ? field === 'quantity' ? position.quantityText : decimal.format(position.average) : state.positions[coin][field]} />)}
            </div>
            <div className="position-value"><span>Valor atual</span><span id={`value-${coin}`}>{formatMoney(total.rows[coin].value)}</span></div>
          </div>;
        })}
      </div>
      <Text id="input-hint" className={`hint${invalid ? ' negative' : ''}`}>{invalid ? 'Há valores inválidos no saldo anterior.' : 'Campos somente para consulta. Para alterar, use Lançar.'}</Text>
    </Paper>
    <div className="notes"><span id="save-status" role="status" className={state.saveError ? 'negative' : ''}>{state.saveStatus}</span>
      <Button id="backup-open" variant="subtle" color="gray" leftSection={<Download size={13} />} disabled={!state.ready} onClick={actions.backup}>Backup</Button>
      <Button id="history-open" variant="subtle" color="gray" leftSection={<History size={12} />} disabled={!state.ready} onClick={actions.history}>Histórico{ledger.entries.length ? ` (${ledger.entries.length})` : ''}</Button>
    </div>
  </section>;
}

function Overview({ state }) {
  const total = portfolio(state.wallet.positions, state.quotes);
  return <div id="overview">
    <Quotes state={state} total={total} />
    {state.ready && COINS.every(coin => quantityOf(state.wallet.positions[coin]) === 0) &&
      <Text className="welcome">Para trazer sua carteira, abra <button onClick={actions.backup}>Backup</button>. Para começar do zero, use Mostrar detalhes → Lançar.</Text>}
    {state.notice && <Text id="notice" className="notice" role="status">{state.notice}</Text>}
    <Details state={state} total={total} />
    <footer className="details-footer"><Button id="details-toggle" fullWidth variant="subtle" color="gray" aria-expanded={state.expanded} aria-controls="details" onClick={actions.toggleDetails}
      rightSection={<ChevronDown size={13} className={state.expanded ? 'chevron expanded' : 'chevron'} />}>
      {state.expanded ? 'Ocultar detalhes' : 'Mostrar detalhes'}
    </Button></footer>
    <InstallHint />
  </div>;
}

function InstallHint() {
  const [installed, setInstalled] = useState(() => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(display-mode: standalone)');
    const update = () => setInstalled(query.matches || navigator.standalone === true);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  if (installed || dismissed) return null;
  return <div className="install-hint"><span>No iPhone: Safari → Compartilhar → Adicionar à Tela de Início.</span>
    <button onClick={() => setDismissed(true)} aria-label="Ocultar dica de instalação">×</button></div>;
}

function Backup({ state }) {
  const input = useRef(null);
  const [recoveryCode, setRecoveryCode] = useState('');
  const preview = state.backupPreview;
  return <section id="backup-view" aria-labelledby="backup-title">
    <ViewHeading id="backup-title" title="Backup da carteira" busy={state.busy} />
    <Paper p={16}>
      <Group gap={8} mb={12}><ShieldCheck size={19} /><Text fw={500} size="sm">Seus dados ficam neste aparelho</Text></Group>
      <Text size="sm" c="dimmed" mb={16}>Salve uma cópia nos Arquivos ou no iCloud Drive. Para trazer os saldos do computador, importe o backup exportado pela extensão.</Text>
      <Stack gap={10}>
        <Button id="backup-export" variant="light" leftSection={<Download size={16} />} disabled={state.busy} onClick={() => actions.exportBackup()}>Exportar backup</Button>
        <Button id="backup-import" variant="default" leftSection={<Upload size={16} />} disabled={state.busy} onClick={() => input.current?.click()}>Importar arquivo</Button>
        <input ref={input} id="backup-file" type="file" accept=".json,application/json" hidden onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void actions.previewImport(file); }} />
        <TextInput id="recovery-code" label="Código de recuperação" placeholder="Cole o código dos seus saldos" value={recoveryCode}
          onChange={event => { setRecoveryCode(event.currentTarget.value); actions.cancelImport(); }} maxLength={512}
          autoComplete="off" autoCapitalize="off" spellCheck={false} disabled={state.busy} />
        <Button id="recovery-preview" variant="default" disabled={state.busy || !recoveryCode.trim()} onClick={() => actions.previewRecovery(recoveryCode)}>Conferir código</Button>
        {state.previousBackup && <Button id="backup-previous" variant="subtle" color="gray" onClick={() => actions.exportBackup(true)}>Exportar cópia anterior à importação</Button>}
      </Stack>
      {preview && <Paper id="backup-preview" mt={16} p={12} className="backup-preview">
        <Text fw={600} size="sm">Conferir antes de importar</Text>
        {preview.balancesOnly && <Text size="xs" c="dimmed" mt={5}>Este código recupera quantidades e preços médios como saldos iniciais. Não inclui o histórico antigo.</Text>}
        <Text size="xs" c="dimmed" mt={5}>{preview.entries} lançamento(s){preview.exportedAt ? ` · ${fullTime.format(Date.parse(preview.exportedAt))}` : ''}</Text>
        {COINS.map(coin => <SummaryRow key={coin} label={coin} id={`backup-${coin}`} value={`${decimal.format(typeof preview.positions[coin].quantity === 'number' ? preview.positions[coin].quantity : parseAmount(preview.positions[coin].quantity) || 0)} · PM ${formatMoney(typeof preview.positions[coin].average === 'number' ? preview.positions[coin].average : parseAmount(preview.positions[coin].average))}`} />)}
        <Text size="xs" mt={12}>A importação substitui a carteira deste aparelho. Uma cópia anterior ficará disponível aqui.</Text>
        <Stack gap={8} mt={12}><Button id="backup-confirm" loading={state.busy} onClick={actions.confirmImport}>Substituir carteira e importar</Button>
          <Button id="backup-cancel" variant="default" disabled={state.busy} onClick={actions.cancelImport}>Cancelar</Button></Stack>
      </Paper>}
      {state.backupError && <Text id="backup-error" className="form-error" role="alert">{state.backupError}</Text>}
      <Text size="xs" c="dimmed" mt={16}>O arquivo contém seus saldos e lançamentos. Guarde em um local privado. Compras e vendas não são sincronizadas automaticamente com o computador.</Text>
    </Paper>
  </section>;
}

function ViewHeading({ id, title, busy }) {
  return <Group className="view-heading" justify="space-between" wrap="nowrap">
    <Title order={1} id={id} tabIndex={-1}>{title}</Title>
    <Button variant="subtle" color="gray" className="back" leftSection={<ArrowLeft size={13} />} disabled={busy} onClick={actions.back}>Voltar</Button>
  </Group>;
}

function FloatingField({ id, label, value, onChange, describedBy, ...props }) {
  const [focused, setFocused] = useState(false);
  const floating = focused || value.trim().length > 0 || undefined;
  return <TextInput id={id} label={label} aria-label={label} value={value} onChange={onChange}
    inputMode="decimal" autoComplete="off" maxLength={32} aria-describedby={describedBy}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    classNames={{ root: 'floating-root', input: 'floating-input', label: 'floating-label' }}
    data-floating={floating} labelProps={{ 'data-floating': floating }} size="sm" {...props} />;
}

function Entry({ state }) {
  const { draft, preview, busy } = state;
  const buying = draft.type === 'buy';
  return <section id="entry-view" aria-labelledby="entry-title">
    <ViewHeading id="entry-title" title="Lançar operação" busy={busy} />
    <Paper p={14}>
      <form id="entry-form" noValidate onSubmit={event => { event.preventDefault(); void actions.saveEntry(); }}>
        <Stack gap={12}>
          <div><Text id="asset-label" className="field-caption">Ativo</Text><SegmentedControl id="asset-options" aria-labelledby="asset-label" fullWidth size="xs" radius="sm" data={COINS} value={draft.coin} onChange={value => actions.setDraft('coin', value)} disabled={busy} /></div>
          <div><Text id="type-label" className="field-caption">Operação</Text><SegmentedControl id="type-options" aria-labelledby="type-label" fullWidth size="xs" radius="sm" data={[{ value: 'buy', label: 'Compra' }, { value: 'sell', label: 'Venda' }]} value={draft.type} onChange={value => actions.setDraft('type', value)} disabled={busy} /></div>
        </Stack>
        <FloatingField id="entry-quantity" label={buying ? 'Quantidade comprada' : 'Quantidade vendida'} value={draft.quantity} onChange={event => actions.setDraft('quantity', event.currentTarget.value)} placeholder="0,00000000" disabled={busy} describedBy="entry-hint" />
        <FloatingField id="entry-total" label={buying ? 'Valor total pago · R$' : 'Valor total recebido · R$'} value={draft.total} onChange={event => actions.setDraft('total', event.currentTarget.value)} placeholder="0,00" disabled={busy} describedBy="fees-hint" />
        <Text id="fees-hint" className="hint" mt={8}>{buying ? 'Inclua as taxas no valor pago; use a quantidade líquida recebida.' : 'Use o valor recebido já descontando as taxas.'}</Text>
        <Text id="entry-hint" className="hint" mt={4}>Use vírgula nos decimais. Lance na ordem das operações.</Text>
        {preview && <Paper id="entry-preview" className="entry-preview" p={10} radius="sm">
          <SummaryRow label="Novo saldo" id="preview-quantity" value={`${preview.position.quantityText} ${draft.coin}`} />
          <SummaryRow label="Novo preço médio" id="preview-average" value={`R$ ${decimal.format(preview.position.average)}`} />
          {draft.type === 'sell' && <SummaryRow label="Resultado desta venda" id="preview-result" className={resultClass(preview.result)} value={signedMoney(preview.result)} />}
        </Paper>}
        {state.entryError && <Text id="entry-error" className="form-error" role="alert">{state.entryError}</Text>}
        <Button id="entry-save" type="submit" fullWidth loading={busy} disabled={!state.ready} mt={14}>{buying ? 'Salvar compra' : 'Salvar venda'}</Button>
        <Text id="draft-status" className="hint draft-status" role="status">{state.draftStatus}</Text>
      </form>
    </Paper>
  </section>;
}

function LedgerHistory({ state }) {
  const total = portfolio(state.wallet.positions, state.quotes);
  const selected = state.ledger.entries.find(entry => entry.id === state.deleteId);
  const confirmation = useRef(null);
  const previousDeleteId = useRef(null);
  useEffect(() => {
    if (state.deleteId) confirmation.current?.scrollIntoView({ block: 'nearest' });
    else if (previousDeleteId.current) document.getElementById('history-title')?.focus({ preventScroll: true });
    previousDeleteId.current = state.deleteId;
  }, [state.deleteId, state.historyError]);
  const openings = COINS.map(coin => [coin, state.wallet.positions[coin].automatic ? state.ledger.opening[coin] : state.positions[coin]])
    .filter(([, opening]) => parseAmount(opening.quantity) > 0);
  return <section id="history-view" aria-labelledby="history-title">
    <ViewHeading id="history-title" title="Lançamentos" busy={state.busy} />
    <Paper p={12}>
      <SummaryRow label="Custo do saldo" id="invested" value={total.invested === null ? 'Custo indisponível' : money.format(total.invested)} />
      <SummaryRow label="Resultado das vendas" id="realized" hidden={!state.ledger.entries.some(entry => entry.type === 'sell')} className={resultClass(state.wallet.realized)} value={signedMoney(state.wallet.realized)} />
      <Text className="hint">Mais recentes primeiro. O saldo inicial não é uma compra.</Text>
      <div id="history-list" className="history-list">
        {[...state.wallet.history].reverse().map(entry => <article className="history-item" data-entry-id={entry.id} key={entry.id}>
          <div><strong>{entry.type === 'buy' ? 'Compra' : 'Venda'} · {entry.coin}</strong><span>{money.format(parseAmount(entry.total))}</span></div>
          <p>{entry.quantity} {entry.coin}{entry.result === null ? '' : ` · Resultado ${signedMoney(entry.result)}`}</p>
          <div className="history-item-footer">
            <time dateTime={new Date(entry.createdAt).toISOString()}>{fullTime.format(entry.createdAt)}</time>
            <ActionIcon className="delete-entry" variant="subtle" color="gray" size={26} radius="sm"
              title="Excluir lançamento" aria-label={`Excluir ${entry.type === 'buy' ? 'compra' : 'venda'} de ${entry.quantity} ${entry.coin}, ${fullTime.format(entry.createdAt)}`}
              disabled={state.busy || Boolean(state.deleteId)} onClick={() => actions.requestDelete(entry.id)}><Trash2 size={14} /></ActionIcon>
          </div>
        </article>)}
        {openings.map(([coin, opening]) => <Text className="hint opening-note" key={coin}>Saldo inicial {coin}: {opening.quantity} · PM {money.format(parseAmount(opening.average) || 0)}</Text>)}
        {!state.ledger.entries.length && <Text className="empty-history">Nenhum lançamento ainda. Use Lançar para registrar uma compra ou venda.</Text>}
      </div>
      {state.deleteId && <FocusTrap active><Paper ref={confirmation} id="delete-confirm" className="delete-confirm" p={10} radius="sm" role="group" aria-labelledby="delete-description"
        onKeyDown={event => { if (event.key === 'Escape' && !state.busy) { event.preventDefault(); actions.cancelDelete(); } }}>
        <Text id="delete-description">{selected ? `Excluir ${selected.type === 'buy' ? 'a compra' : 'a venda'} de ${selected.quantity} ${selected.coin} por ${money.format(parseAmount(selected.total))}? O saldo, o custo médio e os resultados serão recalculados.` : 'O histórico mudou. Cancele e confira os lançamentos antes de continuar.'}</Text>
        <Group grow gap={8} mt={10}><Button id="delete-cancel" data-autofocus variant="default" disabled={state.busy} onClick={actions.cancelDelete}>Cancelar</Button><Button id="delete-save" color="red" variant="light" loading={state.busy} disabled={!selected} onClick={actions.removeEntry}>Excluir</Button></Group>
        {state.historyError && <Text id="history-error" className="form-error" role="alert">{state.historyError}</Text>}
      </Paper></FocusTrap>}
    </Paper>
  </section>;
}

function App() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const previousView = useRef(state.view);
  useEffect(() => {
    window.scrollTo(0, 0);
    if (previousView.current !== state.view) {
      const id = state.view === 'entry' ? 'entry-quantity' : state.view === 'history' ? 'history-title' : state.view === 'backup' ? 'backup-title' : 'launch';
      const target = document.getElementById(id);
      if (target && state.view === 'history') target.tabIndex = -1;
      target?.focus({ preventScroll: true });
    }
    previousView.current = state.view;
  }, [state.view]);
  return <MantineProvider theme={theme} forceColorScheme="dark">
    <main><Connection state={state} />
      {state.view === 'overview' ? <Overview state={state} /> : state.view === 'entry' ? <Entry state={state} /> : state.view === 'backup' ? <Backup state={state} /> : <LedgerHistory state={state} />}
    </main>
  </MantineProvider>;
}

createRoot(document.getElementById('root')).render(<App />);
