# Criptos

BTC, XRP e XLM cotados em reais, com a sua carteira (quantidade, preço médio, compras e vendas)
guardada **só no aparelho**. Nada vai para servidor: as cotações vêm direto da Binance e o dólar
comercial da AwesomeAPI.

São duas telas sobre o mesmo código:

| Pasta | O que é | Onde a carteira fica |
|---|---|---|
| `extensao/` | Extensão do Chrome "Cripto · BRL" (popup de 400 px) | `chrome.storage.local` daquele Chrome |
| `web/` | PWA "Ponto", para o iPhone | IndexedDB do endereço do app, naquele aparelho |
| `comum/` | Cotações, histórico, dólar, lançamentos, backup e o estado da carteira | — |

## Estrutura

```
comum/       model, market, history, dollar, ledger, backup e carteira.mjs (o estado da tela)
             + os testes de unidade (*.test.mjs)
extensao/    manifest.json, popup.html, icons/, src/popup.jsx, popup.css
             armazenamento.mjs  → chrome.storage.local
web/         public/ (index.html, manifest, ícones), src/popup.jsx, popup.css
             armazenamento.mjs  → IndexedDB · pwa.mjs → service worker
scripts/     build-extensao, build-web, serve (prévia local), icons
test/        navegador-extensao.mjs e navegador-web.mjs (Playwright)
```

`comum/carteira.mjs` recebe de cada tela o armazenamento (`get`, `update`, `set`, `subscribe`) e as
frases que dizem onde a carteira fica ("neste Chrome" / "neste aparelho"). Regra de negócio nova
entra em `comum/`, nunca numa das telas.

## Instalar, testar e gerar

```bash
npm ci
npm test                 # testes de unidade de comum/
npm run build            # extensao/dist e web/dist
npm run test:extensao    # a extensão no Chromium (precisa do build)
npm run test:web         # o PWA no Chromium e no WebKit (precisa do build)
npm run preview          # serve web/dist em http://127.0.0.1:4173
```

Os testes de navegador abrem um perfil próprio em pasta temporária: não leem nem mexem na carteira
do seu Chrome. Para trocar o navegador: `CHROME_PATH=...` e `TEST_ENGINES=chromium` ou `webkit`.

## Extensão do Chrome

Carregada sem compactação (não está na Web Store):

1. `npm run build:extensao`
2. `chrome://extensions` → Modo do desenvolvedor → **Carregar sem compactação** → escolha
   `extensao/dist`. Já carregada: botão **Recarregar**.
3. A versão aparece no cartão da extensão; toda mudança na extensão sobe a `version` do
   `extensao/manifest.json`.

O `key` do manifesto fixa o ID da extensão: a carteira continua a mesma em qualquer pasta de onde
ela for carregada. (Sem ele, o Chrome calcula o ID pelo caminho, e trocar de pasta virava outra
extensão, com a carteira vazia.) Não apague nem troque o `key`.

**Importar arquivo** abre a extensão numa aba (`popup.html?aba=backup`): o seletor de arquivo do
Windows fecha o popup do Chrome no meio da escolha. Na aba, o arquivo de backup traz saldos e
histórico; o código de recuperação traz só os saldos.

## PWA "Ponto" (iPhone)

Endereço: **https://pedrohrro.github.io/criptos/**

Publicado pelo GitHub Actions (`.github/workflows/pages.yml`) a cada push na `main`: testes,
build e deploy de `web/dist` no GitHub Pages. O GitHub Pages não manda cabeçalhos próprios, então a
política de segurança (CSP) vai numa tag `meta` do `web/public/index.html`. O service worker
guarda o app para abrir sem internet; versão nova vale depois de fechar todas as janelas do app.

**Não publique outro site do GitHub Pages na conta pedrohrro:** todos dividem a origem
`pedrohrro.github.io`, e qualquer um deles conseguiria ler a carteira guardada no aparelho.

### Trocar de endereço apaga a carteira

O armazenamento do iPhone é por endereço. Mudou o endereço do app, a carteira começa vazia — o
backup é o que leva os dados de um para o outro:

1. No app antigo: **Mostrar detalhes → Backup → Exportar backup** e salve em Arquivos/iCloud Drive.
2. No Safari, abra o endereço novo → Compartilhar → **Adicionar à Tela de Início**.
3. Abra o app novo pelo ícone: **Mostrar detalhes → Backup → Importar arquivo**, escolha o backup,
   confira a prévia e toque em **Substituir carteira e importar**.
4. Confira saldos e histórico. Só então apague o ícone antigo.

## Backup

Arquivo JSON `criptos-wallet` versão 1 (`comum/backup.mjs`), o mesmo na extensão e no PWA: posições
iniciais e lançamentos, sem cotações nem rascunho. Há também o código de saldos `WLT1;BTC=…@…;…`,
que leva só as posições (sem o histórico).

**Backup, saldo e qualquer arquivo de recuperação nunca entram neste repositório** (o `.gitignore`
barra os nomes conhecidos). O arquivo da recuperação de setembro/2026 fica fora do disco do
repositório.
