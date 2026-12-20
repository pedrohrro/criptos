import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { copyFile, cp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

// A pasta extensao/dist é a extensão inteira: é ela que se carrega em chrome://extensions.
// Tudo o que o Chrome executa é local (sem CDN).
const root = fileURLToPath(new URL('../', import.meta.url));
const dist = join(root, 'extensao/dist');
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await build({
  absWorkingDir: root,
  entryPoints: { popup: 'extensao/src/popup.jsx' },
  outdir: 'extensao/dist',
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'chrome120',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.woff2': 'file', '.woff': 'file' },
  assetNames: 'fonts/[name]-[hash]',
  legalComments: 'external',
  logLevel: 'info',
});
for (const file of ['manifest.json', 'popup.html']) await copyFile(join(root, 'extensao', file), join(dist, file));
await cp(join(root, 'extensao/icons'), join(dist, 'icons'), { recursive: true });
await copyFile(join(root, 'node_modules/@fontsource-variable/inter/LICENSE'), join(dist, 'fonts/LICENSE.txt'));
console.log('Extensão pronta em extensao/dist.');
