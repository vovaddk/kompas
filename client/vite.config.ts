import preact from '@preact/preset-vite';
import { createHash } from 'node:crypto';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build, defineConfig, type Plugin } from 'vite';

/** DIST_DIR дозволяє стенду збирати окрему копію, не чіпаючи робочої збірки. */
const dist = process.env.DIST_DIR ?? join(import.meta.dirname, process.env.PAGES === '1' ? 'dist-pages' : 'dist');

/** npm run build:pages: сайт у підкаталозі, API імітується в браузері. */
const pages = process.env.PAGES === '1';
const base = pages ? (process.env.PAGES_BASE ?? '/kompas/') : '/';
const prefix = base.replace(/\/$/, '');

type ManifestEntry = { file: string; css?: string[]; imports?: string[]; dynamicImports?: string[]; isEntry?: boolean };

/** Сторінки сценаріїв А, Б, В та графік: кешуються одразу, бо мають відкриватися без зв'язку. */
const PRECACHE_PAGES = ['Home', 'Outage', 'Appeal', 'Appeals', 'Reference', 'Minimum', 'More', 'Points'].map((p) => `src/pages/${p}.tsx`);
/** Решта сторінок дозавантажується у фоні лише в повному режимі, коли канал це дозволяє. */
const WARM_PAGES = ['Karta', 'Medical', 'Help', 'Settings'].map((p) => `src/pages/${p}.tsx`);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** Збирає sw.js окремо, підставляє список попереднього кешу, стискає файли наперед. */
function serviceWorker(): Plugin {
  return {
    name: 'vp-service-worker',
    apply: 'build',
    async closeBundle() {
      const manifest = JSON.parse(readFileSync(join(dist, '.vite/manifest.json'), 'utf8')) as Record<string, ManifestEntry>;
      const collect = (keys: string[], into: Set<string>, skip?: Set<string>) => {
        const add = (key: string) => {
          const e = manifest[key];
          if (!e || into.has(`${prefix}/${e.file}`) || skip?.has(`${prefix}/${e.file}`)) return;
          into.add(`${prefix}/${e.file}`);
          e.css?.forEach((c) => into.add(`${prefix}/${c}`));
          e.imports?.forEach(add);
        };
        keys.forEach(add);
        return into;
      };
      const files = collect(['index.html', 'src/main.tsx', ...PRECACHE_PAGES], new Set<string>());
      const warm = [...collect(WARM_PAGES, new Set<string>(), files)];
      const precache = [`${prefix}/index.html`, ...files];
      const version = createHash('sha256')
        .update([...precache, ...warm].join())
        .update(readFileSync(join(dist, 'index.html')))
        .digest('hex')
        .slice(0, 10);
      await build({
        configFile: false,
        logLevel: 'warn',
        publicDir: false,
        define: { __SW_VERSION__: JSON.stringify(version), __SW_PRECACHE__: JSON.stringify(precache), __SW_WARM__: JSON.stringify(warm), __SW_BASE__: JSON.stringify(prefix), __SW_API__: JSON.stringify(!pages) },
        build: {
          outDir: dist,
          emptyOutDir: false,
          target: 'es2022',
          rolldownOptions: {
            input: join(import.meta.dirname, 'src/sw/sw.ts'),
            output: { format: 'iife', entryFileNames: 'sw.js' },
          },
        },
      });
      if (pages) {
        // Pages не знає маршрутів застосунку: 404.html віддає ту саму оболонку.
        writeFileSync(join(dist, '404.html'), readFileSync(join(dist, 'index.html')));
        writeFileSync(join(dist, '.nojekyll'), '');
        return;
      }
      for (const f of walk(dist)) {
        if (!/\.(js|css|html|svg|webmanifest|json)$/.test(f) || f.includes('.vite')) continue;
        const buf = readFileSync(f);
        if (buf.length < 512) continue;
        writeFileSync(`${f}.br`, brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }));
        writeFileSync(`${f}.gz`, gzipSync(buf, { level: 9 }));
      }
    },
  };
}

/** На Pages застосунок стартує через імітацію API. */
function pagesEntry(): Plugin {
  return {
    name: 'vp-pages-entry',
    transformIndexHtml: { order: 'pre', handler: (html) => (pages ? html.replace('/src/main.tsx', '/src/demo/main.ts') : html) },
  };
}

export default defineConfig({
  base,
  plugins: [pagesEntry(), preact({ devToolsEnabled: false }), serviceWorker()],
  server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:3001' } },
  build: {
    outDir: dist,
    emptyOutDir: true,
    target: 'es2022',
    manifest: true,
    cssCodeSplit: true,
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
  },
});
