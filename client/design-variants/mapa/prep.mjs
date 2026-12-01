// Стискає сирі дані OSM до контурів SVG для застосунку: node prep.mjs <місто> <тека з файлами <місто>-osm.json і <місто>-buildings.json>
// Сирі дані видалено (24,7 МБ). Отримати знову: POST https://overpass-api.de/api/interpreter, B = (s,w,n,e) з BOXES
// <місто>-osm.json: [out:json][timeout:120];(way[highway~'^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|pedestrian)(_link)?$']B;
//   wr[leisure~'^(park|garden)$']B;wr[natural~'^(water|wood)$']B;way[waterway~'^(river|stream)$']B;wr[landuse~'^(forest|cemetery)$']B;way[railway=rail]B;);out geom qt;
// <місто>-buildings.json: [out:json][timeout:120];(way[building]B;);out geom qt;
import { readFileSync, writeFileSync } from 'node:fs';
import { join as at } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
const here = new URL('./', import.meta.url);
const [, , city, dir] = process.argv;
const BOXES = { lviv: { s: 49.808, w: 23.985, n: 49.872, e: 24.075 }, khmelnytskyi: { s: 49.388, w: 26.942, n: 49.452, e: 27.032 }, smila: { s: 49.195, w: 31.84, n: 49.25, e: 31.93 } };
const BOX = BOXES[city];
if (!BOX || !dir) throw new Error(`Місто: ${Object.keys(BOXES).join(', ')}`);
const load = (f) => JSON.parse(readFileSync(at(dir, `${city}-${f}.json`), 'utf8')).elements;
/** Менші будинки не беремо. У Львові поріг вищий, бо будинків утричі більше. */
const MIN = city === 'lviv' ? 160 : 80;
const LAT0 = (BOX.s + BOX.n) / 2, LNG0 = (BOX.w + BOX.e) / 2, M = 111200, KX = Math.cos((LAT0 * Math.PI) / 180);
const W = Math.round((BOX.e - BOX.w) * M * KX), H = Math.round((BOX.n - BOX.s) * M);
const xy = (g) => [(g.lon - LNG0) * M * KX, (LAT0 - g.lat) * M];
const PAD = 60;
const inside = ([x, y]) => Math.abs(x) < W / 2 + PAD && Math.abs(y) < H / 2 + PAD;
function simplify(p, tol) {
  if (p.length < 3) return p;
  const keep = new Uint8Array(p.length);
  keep[0] = keep[p.length - 1] = 1;
  const st = [[0, p.length - 1]];
  while (st.length) {
    const [a, b] = st.pop();
    const [x1, y1] = p[a], dx = p[b][0] - x1, dy = p[b][1] - y1, L = Math.hypot(dx, dy);
    let best = tol, at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = L ? Math.abs(dy * (p[i][0] - x1) - dx * (p[i][1] - y1)) / L : Math.hypot(p[i][0] - x1, p[i][1] - y1);
      if (d > best) [best, at] = [d, i];
    }
    if (at > 0) {
      keep[at] = 1;
      st.push([a, at], [at, b]);
    }
  }
  return p.filter((_, i) => keep[i]);
}
const signed = (p) => p.reduce((s, [x, y], i) => { const [u, v] = p[(i + 1) % p.length]; return s + x * v - u * y; }, 0) / 2;
const area = (p) => Math.abs(signed(p));
/** Один напрям обходу для всіх контурів: інакше накладені парки за правилом nonzero гасять один одного. */
const wind = (p, hole) => (signed(p) > 0 === !hole ? p : [...p].reverse());
const num = (n, first) => (n < 0 || first ? `${n}` : ` ${n}`);
/** Відносні координати, сітка u метрів. */
function path(lines, u, close) {
  let d = '', cx = 0, cy = 0;
  for (const l of lines) {
    const q = l.map(([x, y]) => [Math.round(x / u), Math.round(y / u)]).filter((p, i, a) => !i || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]);
    if (close && q.length > 1 && q[0][0] === q.at(-1)[0] && q[0][1] === q.at(-1)[1]) q.pop();
    if (q.length < (close ? 3 : 2)) continue;
    const [sx, sy] = q[0];
    d += `m${num(sx - cx, true)}${num(sy - cy)}`;
    [cx, cy] = [sx, sy];
    for (const [x, y] of q.slice(1)) {
      d += y === cy ? `h${x - cx}` : x === cx ? `v${y - cy}` : `l${num(x - cx, true)}${num(y - cy)}`;
      [cx, cy] = [x, y];
    }
    if (close) {
      d += 'z';
      [cx, cy] = [sx, sy];
    }
  }
  return d;
}
/** Замкнені кільця з way або зовнішніх членів multipolygon. */
function rings(e) {
  if (e.type === 'way') return [wind(e.geometry.map(xy), false)];
  return [false, true].flatMap((hole) => assemble(e, hole).map((r) => wind(r, hole)));
}
function assemble(e, hole) {
  const parts = e.members.filter((m) => m.type === 'way' && (m.role === 'inner') === hole && m.geometry).map((m) => m.geometry.map(xy));
  const out = [], eq = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.5;
  while (parts.length) {
    let r = parts.pop();
    for (let i = 0; i < parts.length && !eq(r[0], r.at(-1)); i++) {
      const p = parts[i];
      const j = eq(r.at(-1), p[0]) ? p : eq(r.at(-1), p.at(-1)) ? [...p].reverse() : null;
      if (j) {
        r = [...r, ...j.slice(1)];
        parts.splice(i, 1);
        i = -1;
      }
    }
    if (eq(r[0], r.at(-1))) out.push(r);
  }
  return out;
}
const osm = load('osm'), bld = load('buildings');
/** З'єднує відрізки одного класу, що торкаються кінцями: менше команд m і рівні стики. */
function join(lines) {
  const key = (p) => `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`;
  const ends = new Map(), dead = new Set();
  const add = (l) => [l[0], l.at(-1)].forEach((p) => { const k = key(p); (ends.get(k) ?? ends.set(k, new Set()).get(k)).add(l); });
  const del = (l) => { dead.add(l); [l[0], l.at(-1)].forEach((p) => ends.get(key(p))?.delete(l)); };
  lines.forEach(add);
  const out = [];
  for (let l of lines) {
    if (dead.has(l)) continue;
    del(l);
    for (let side = 0; side < 2; side++) {
      for (;;) {
        const n = [...(ends.get(key(l.at(-1))) ?? [])][0];
        if (!n) break;
        del(n);
        l = [...l, ...(key(n[0]) === key(l.at(-1)) ? n : [...n].reverse()).slice(1)];
      }
      l = [...l].reverse();
    }
    out.push(l);
  }
  return out;
}
/** Обрізає лінію рамкою: лишає суцільні шматки всередині. */
const clip = (l) => { const out = []; let cur = []; l.forEach((p, i) => { const on = inside(p) || inside(l[i + 1] ?? p) || inside(l[i - 1] ?? p); if (on) cur.push(p); else if (cur.length) { out.push(cur); cur = []; } }); if (cur.length) out.push(cur); return out; };
const roads = (re, tol = 2) => path(join(osm.filter((e) => e.type === 'way' && re.test(e.tags?.highway ?? '')).map((e) => e.geometry.map(xy))).flatMap(clip).map((l) => simplify(l, tol)), 1, false);
const areas = (t, min) => path(osm.filter((e) => t(e.tags ?? {})).flatMap(rings).filter((r) => area(r) > min && r.some(inside)).map((r) => simplify(r, 5)), 2, true);
const d = {
  w: W, h: H,
  green: areas((t) => /^(park|garden)$/.test(t.leisure ?? '') || t.natural === 'wood' || /^(forest|cemetery)$/.test(t.landuse ?? ''), 1500),
  water: areas((t) => t.natural === 'water', 400),
  stream: path(osm.filter((e) => e.type === 'way' && e.tags?.waterway && !e.tags.tunnel).map((e) => simplify(e.geometry.map(xy), 3)), 1, false),
  rail: path(join(osm.filter((e) => e.tags?.railway === 'rail' && !e.tags.service).map((e) => e.geometry.map(xy))).flatMap(clip).map((l) => simplify(l, 3)), 1, false),
  main: roads(/^(motorway|trunk|primary)(_link)?$/),
  mid: roads(/^(secondary|tertiary)(_link)?$/),
  street: roads(/^(residential|unclassified|living_street)$/),
  foot: roads(/^pedestrian$/),
};
const houses = bld.filter((e) => e.geometry).map((e) => e.geometry.map(xy)).filter((r) => r.some(inside) && area(r) > MIN);
d.build = path(houses.map((r) => simplify(wind(r, false), 4)), 3, true);
const json = JSON.stringify(d);
if (city === 'lviv') writeFileSync(new URL('lviv.json', here), json);
// Той самий вміст для застосунку.
const { w, h, ...paths } = d;
writeFileSync(new URL(`../../src/extras/${city}-data.ts`, here), `// Згенеровано \`node client/design-variants/mapa/prep.mjs ${city}\`. Не редагувати вручну.
// Дані: © учасники OpenStreetMap, ліцензія ODbL 1.0, https://www.openstreetmap.org/copyright
// Одиниця 1 м (green і water: 2 м, build: 3 м), вісь y донизу, початок у центрі BOX.
export const BOX = { ${Object.entries(BOX).map(([k, v]) => `${k}: ${v}`).join(', ')} };
export const W = ${w};
export const H = ${h};
${Object.entries(paths).map(([k, v]) => `export const ${k} =\n  '${v}';`).join('\n')}
`);
const kb = (n) => `${(n / 1024).toFixed(1)} КБ`;
const size = (n, s) => console.log(n.padEnd(22), kb(s.length), 'gzip', kb(gzipSync(s, { level: 9 }).length), 'br', kb(brotliCompressSync(s).length));
size('усе', json);
const { build, ...rest } = d;
size('без будинків', JSON.stringify(rest));
size('будинки', build);
for (const k of Object.keys(rest)) if (typeof d[k] === 'string') size('  ' + k, d[k]);
console.log('будинків', houses.length, 'поле', W, H, 'м');
