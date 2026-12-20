import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { cp, copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
// web/dist é o que vai para o GitHub Pages.
const dist = join(root, 'web/dist');
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await build({ absWorkingDir: root, entryPoints: { popup: 'web/src/popup.jsx' }, outdir: 'web/dist/assets',
  bundle: true, minify: true, format: 'esm', target: ['safari16.4', 'chrome120'], jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.woff2': 'file', '.woff': 'file' },
  assetNames: 'fonts/[name]-[hash]', legalComments: 'external', logLevel: 'info' });
await cp(join(root, 'web/public'), dist, { recursive: true });
await copyFile(join(root, 'node_modules/@fontsource-variable/inter/LICENSE'), join(dist, 'assets/fonts/LICENSE.txt'));
async function files(path, prefix = '') {
  const all = [];
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const relative = prefix + entry.name;
    if (entry.isDirectory()) all.push(...await files(join(path, entry.name), relative + '/'));
    else if (relative !== 'sw.js') all.push(relative);
  }
  return all.sort();
}
const assets = await files(dist);
const hash = createHash('sha256');
for (const asset of assets) hash.update(asset).update(await readFile(join(dist, asset)));
const version = hash.digest('hex').slice(0, 16);
const worker = `const CACHE = 'wallet-shell-${version}';
const ASSETS = ${JSON.stringify(assets.map(file => './' + file))};
// cache: 'reload' pula o cache HTTP do navegador (o GitHub Pages manda max-age=600 e os nomes não têm hash).
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS.map(asset => new Request(asset, { cache: 'reload' }))))));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('wallet-shell-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const shell = new URL('./index.html', self.location.href).href;
  const target = event.request.mode === 'navigate' ? shell : url.href;
  const allowed = ASSETS.some(asset => new URL(asset, self.location.href).href === target);
  if (!allowed) return;
  event.respondWith(caches.open(CACHE).then(async cache => (await cache.match(target)) || fetch(event.request)));
});
`;
await writeFile(join(dist, 'sw.js'), worker);
console.log('PWA pronta em web/dist. Cache:', version, '| arquivos públicos:', assets.length);
