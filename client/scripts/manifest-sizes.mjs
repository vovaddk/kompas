// Зчитує розміри чанків (brotli) після `vite build` і оновлює sizeBytes у маніфесті ресурсів.
import { existsSync, readFileSync, statSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = process.env.DIST_DIR ?? join(root, 'dist');
const m = JSON.parse(readFileSync(join(dist, '.vite/manifest.json'), 'utf8'));

// Без хешу: інакше запис маніфесту змінює збірку, а збірка — маніфест, і нерухомої точки немає.
const stable = (f) => `/${f}`.replace(/-[\w-]{8}(?=\.\w+$)/, '');
const wire = (file) => {
  const p = join(dist, file);
  return statSync(existsSync(`${p}.br`) ? `${p}.br` : p).size;
};
const entry = m['index.html'];
// Спільні статичні імпорти основи належать до core-js і вдруге не рахуються.
const coreFiles = new Set();
(function walk(e) {
  if (!e || coreFiles.has(e.file)) return;
  coreFiles.add(e.file);
  for (const k of e.imports ?? []) walk(m[k]);
})(entry);
const jsOf = (key) => {
  const files = new Set();
  (function walk(k) {
    const e = m[k];
    if (!e || coreFiles.has(e.file) || files.has(e.file)) return;
    files.add(e.file);
    for (const i of e.imports ?? []) walk(i);
  })(key);
  return [...files];
};
const sum = (files) => files.reduce((n, f) => n + wire(f), 0);
const js = (key, withCss = true) => {
  if (!m[key]) throw new Error(`У збірці немає ${key}`);
  const css = withCss ? (m[key].css ?? []) : [];
  return { bytes: sum([...jsOf(key), ...css]), url: stable(m[key].file) };
};
const css = (key) => {
  // Модуль із самим лише CSS згортається у файл таблиці стилів.
  const files = m[key].css ?? (m[key].file.endsWith('.css') ? [m[key].file] : []);
  return { bytes: sum(files), url: files[0] && stable(files[0]) };
};
// Мапа довантажує одне місто за адресою: рахуємо найважче, бо адреса наперед невідома.
const cities = Object.keys(m).filter((k) => /^src\/extras\/\w+-data\.ts$/.test(k));
const withCity = (r) => ({ ...r, bytes: r.bytes + Math.max(0, ...cities.map((k) => sum(jsOf(k)))) });
const font = Object.values(m).find((e) => e.file.endsWith('.woff2'));
const demo = join(root, 'public/demo');
const photos = existsSync(demo) ? readdirSync(demo).map((f) => statSync(join(demo, f)).size) : [];

const sizes = {
  'shell-html': { bytes: wire('index.html') },
  'core-css': css('index.html'),
  'core-js': { bytes: sum([...coreFiles]), url: stable(entry.file) },
  'page-home': js('src/pages/Home.tsx'),
  'page-outage': js('src/pages/Outage.tsx'),
  'page-points': js('src/pages/Points.tsx'),
  'page-medical': js('src/pages/Medical.tsx'),
  'page-help': js('src/pages/Help.tsx'),
  'page-appeal': js('src/pages/Appeal.tsx'),
  'page-status': js('src/pages/Appeals.tsx'),
  'page-reference': js('src/pages/Reference.tsx'),
  'full-css': css('src/extras/full-style.ts'),
  font: font ? { bytes: wire(font.file), url: stable(font.file) } : { bytes: 0 },
  'home-extras': js('src/extras/HomeExtras.tsx'),
  'day-scale': js('src/extras/DayScale.tsx'),
  'form-extras': js('src/extras/FormExtras.tsx'),
  'reference-extras': js('src/extras/ReferenceExtras.tsx'),
  'map-js': withCity(js('src/extras/MapView.tsx', false)),
  'map-css': css('src/extras/MapView.tsx'),
  // На першому екрані списку видно близько шести фото.
  photos: {
    bytes: Math.round((photos.reduce((a, b) => a + b, 0) / Math.max(1, photos.length)) * 6),
  },
};
const target = join(root, 'src/adaptive/sizes.generated.ts');
const body = `// Згенеровано \`npm run manifest:sizes\`. Не редагувати вручну.
// Розміри після brotli. url — для перевірки cᵢ(t) у Cache API.
export const SIZES: Record<string, { bytes: number; url?: string }> = ${JSON.stringify(sizes, null, 2)};
`;
writeFileSync(target, body);
console.table(Object.fromEntries(Object.entries(sizes).map(([k, v]) => [k, v.bytes])));
