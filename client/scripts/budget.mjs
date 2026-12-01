// Бюджети продуктивності, §12. Завершується з кодом 1, якщо хоч один порушено.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = process.env.DIST_DIR ?? join(root, 'dist');
if (!existsSync(join(dist, '.vite/manifest.json'))) {
  console.error('Спершу npm run build');
  process.exit(1);
}
const m = JSON.parse(readFileSync(join(dist, '.vite/manifest.json'), 'utf8'));
const gz = (f) => gzipSync(readFileSync(join(dist, f)), { level: 9 }).length;

/** Файли статичного замикання точок входу. Динамічні імпорти сюди не входять. */
function closure(keys) {
  const js = new Set();
  const css = new Set();
  const seen = new Set();
  const walk = (k) => {
    const e = m[k];
    if (!e || seen.has(k)) return;
    seen.add(k);
    (e.file.endsWith('.css') ? css : js).add(e.file);
    e.css?.forEach((c) => css.add(c));
    e.imports?.forEach(walk);
  };
  keys.forEach(walk);
  return { js: [...js], css: [...css] };
}
const sum = (f) => f.reduce((n, x) => n + gz(x), 0);

const rows = [];
let failed = false;
const check = (name, value, limit, unit) => {
  const ok = value <= limit;
  failed ||= !ok;
  rows.push({
    перевірка: name,
    значення: `${value} ${unit}`,
    межа: `≤ ${limit} ${unit}`,
    результат: ok ? 'виконано' : 'ПЕРЕВИЩЕНО',
  });
};
const kb = (n) => Math.round((n / 1024) * 10) / 10;

const form = closure(['index.html', 'src/pages/Appeal.tsx']);
check('Полегшений, форма: JS gzip', kb(sum(form.js)), 60, 'КБ');
check('Полегшений, форма: CSS gzip', kb(sum(form.css)), 15, 'КБ');
const outage = closure(['index.html', 'src/pages/Outage.tsx']);
check('Полегшений, графік: JS gzip', kb(sum(outage.js)), 60, 'КБ');
// Обміни до готовності форми: HTML → основа (JS і CSS паралельно) → файл сторінки з його залежностями.
const entry = new Set(closure(['index.html']).js);
const pageFiles = form.js.filter((f) => !entry.has(f));
check('Послідовних обмінів до готовності форми', 1 + 1 + (pageFiles.length ? 1 : 0), 3, '');

// Жоден важкий модуль не має потрапити до статичного замикання полегшених сторінок.
const pages = [
  'Home',
  'Outage',
  'Points',
  'Karta',
  'Medical',
  'Help',
  'Appeal',
  'Appeals',
  'Reference',
  'More',
  'Settings',
].map((p) => `src/pages/${p}.tsx`);
const heavy = Object.keys(m)
  .filter((k) => k.startsWith('src/extras/') || k.includes('leaflet'))
  .map((k) => m[k].file);
const all = new Set([
  ...closure(['index.html', ...pages]).js,
  ...closure(['index.html', ...pages]).css,
]);
check('Важких модулів у статичних залежностях', heavy.filter((f) => all.has(f)).length, 0, '');

// Енергоощадний режим: без анімацій і без опитування частіше ніж раз на 5 хв.
const cfg = readFileSync(join(root, 'src/adaptive/config.ts'), 'utf8');
const poll = Number(
  /economy:\s*([\d_]+),\s*\n\s*combined/
    .exec(cfg.slice(cfg.indexOf('POLL_MS')))?.[1]
    ?.replaceAll('_', '') ?? 0,
);
check('Опитувань за 5 хв в енергоощадному', poll ? Math.floor(300_000 / poll) : 99, 1, '');
const coreCss = closure(['index.html'])
  .css.map((f) => readFileSync(join(dist, f), 'utf8'))
  .join('');
const off = /html:not\(\[data-mode=["']?full["']?\]\)[^{]*\{[^}]*animation:none!important/.test(
  coreCss.replace(/:\s+/g, ':').replace(/\s*!important/g, '!important'),
);
check('Правило «без анімацій поза повним режимом» відсутнє', off ? 0 : 1, 0, '');

console.table(rows);
process.exit(failed ? 1 : 0);
