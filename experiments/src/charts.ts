import { chromium } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { args, parseCsv } from './csv.ts';
import { SCENARIOS } from './scenarios.ts';

/** summary.csv → рисунки 1–2 (SVG і PNG). Палітра — перші три слоти перевіреного категоріального набору. */
const OUT = args().out ?? 'results';
const rows = parseCsv(readFileSync(join(OUT, 'summary.csv'), 'utf8'));
const INK = '#14213a';
const INK2 = '#52514e';
const GRID = '#e3e6ec';
const BG = '#fcfcfb';
const SERIES = [
  { id: 'full', title: 'Повний', color: '#2a78d6' },
  { id: 'lite-cache', title: 'Полегшений із кешем', color: '#eb6834' },
  { id: 'adaptive', title: 'Адаптивний', color: '#1baf7a' },
] as const;
const FONT = 'system-ui, "Segoe UI", Roboto, sans-serif';
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const n = (v: string | undefined) => (v === undefined || v === '' ? null : Number(v));
const get = (op: string, load: string, scenario: string, config: string, metric: string) =>
  rows.find(
    (r) =>
      r.op === op &&
      r.load === load &&
      r.scenario === scenario &&
      r.config === config &&
      r.metric === metric,
  );

type Panel = {
  title: string;
  op: string;
  load: string;
  metric: string;
  scenarios: string[];
  max?: number;
  fmt: (v: number) => string;
  ylabel: string;
  missing: string;
};

function niceMax(v: number): number {
  const p = 10 ** Math.floor(Math.log10(v || 1));
  for (const k of [1, 1.5, 2, 3, 4, 5, 6, 8, 10]) if (k * p >= v) return k * p;
  return 10 * p;
}

/** Згруповані стовпчики: 2 px проміжок, заокруглений верх, вусики — 95 % bootstrap-інтервал. */
function panel(p: Panel, x0: number, y0: number, w: number, h: number): string {
  const vals = p.scenarios.flatMap((s) =>
    SERIES.map((c) => n(get(p.op, p.load, s, c.id, p.metric)?.ci_high) ?? 0),
  );
  const max = p.max ?? niceMax(Math.max(...vals, 1e-9) * 1.06);
  const L = 52;
  const T = 40;
  const B = 44;
  const iw = w - L - 8;
  const ih = h - T - B;
  const X = x0 + L;
  const Y = y0 + T;
  const y = (v: number) => Y + ih - (v / max) * ih;
  let out = `<text x="${x0 + L}" y="${y0 + 16}" font-size="15" font-weight="600" fill="${INK}">${esc(p.title)}</text>`;
  for (let i = 0; i <= 4; i++) {
    const v = (max * i) / 4;
    out += `<line x1="${X}" x2="${X + iw}" y1="${y(v)}" y2="${y(v)}" stroke="${GRID}"/><text x="${X - 8}" y="${y(v) + 4}" text-anchor="end" font-size="12" fill="${INK2}">${p.fmt(v)}</text>`;
  }
  out += `<text x="${x0 + 2}" y="${Y - 10}" font-size="12" fill="${INK2}">${esc(p.ylabel)}</text>`;
  const gw = iw / p.scenarios.length;
  const bw = Math.min(22, (gw - 18) / 3);
  p.scenarios.forEach((s, gi) => {
    const cx = X + gw * gi + gw / 2;
    SERIES.forEach((c, ci) => {
      const r = get(p.op, p.load, s, c.id, p.metric);
      const v = n(r?.mean);
      const bx = cx + (ci - 1) * (bw + 2) - bw / 2;
      if (v === null) {
        out += `<text x="${bx + bw / 2}" y="${Y + ih - 5}" text-anchor="middle" font-size="12" fill="${INK2}">${p.missing}</text>`;
        return;
      }
      const top = y(v);
      const rr = Math.min(4, Math.max(0, Y + ih - top), bw / 2);
      out += `<path d="M${bx} ${Y + ih}V${top + rr}q0 ${-rr} ${rr} ${-rr}h${bw - 2 * rr}q${rr} 0 ${rr} ${rr}V${Y + ih}z" fill="${c.color}"><title>${esc(`${c.title}, ${s}: ${p.fmt(v)} (n = ${r!.n})`)}</title></path>`;
      const lo = n(r!.ci_low)!;
      const hi = n(r!.ci_high)!;
      if (hi > lo)
        out += `<path d="M${bx + bw / 2} ${y(hi)}V${y(lo)}M${bx + bw / 2 - 3} ${y(hi)}h6M${bx + bw / 2 - 3} ${y(lo)}h6" stroke="${INK}" stroke-width="1.2"/>`;
      // Пряме підписування: колір не є єдиною ознакою.
      out += `<text x="${bx + bw / 2}" y="${Math.min(top, y(hi)) - 5}" text-anchor="middle" font-size="10.5" fill="${INK}">${p.fmt(v)}</text>`;
    });
    // Частка прогонів, у яких сторінка взагалі відкрилася: без неї середній час не порівнюваний.
    const share = SERIES.map((c) => ({
      c,
      v: n(get(p.op, p.load, s, c.id, 'opened')?.mean),
    })).filter((x) => x.v !== null && x.v < 1 && x.v > 0);
    if (p.metric === 't_ready_ms' && share.length)
      out += `<text x="${cx}" y="${Y + 12}" text-anchor="middle" font-size="10.5" fill="${INK2}">відкрито: ${share.map((x) => `${x.c.title.toLowerCase()} ${Math.round(x.v! * 100)} %`).join(', ')}</text>`;
    const sc = SCENARIOS.find((x) => x.letter === s)!;
    out += `<text x="${cx}" y="${Y + ih + 18}" text-anchor="middle" font-size="12.5" font-weight="600" fill="${INK}">${s}</text><text x="${cx}" y="${Y + ih + 33}" text-anchor="middle" font-size="11" fill="${INK2}">${esc(sc.title)}</text>`;
  });
  return out + `<line x1="${X}" x2="${X + iw}" y1="${Y + ih}" y2="${Y + ih}" stroke="${INK2}"/>`;
}

function figure(title: string, note: string, panels: Panel[]): string {
  const W = 980;
  const PH = 290;
  const H = 96 + panels.length * PH + 34;
  let lx = 52;
  const legend = SERIES.map((c) => {
    const s = `<rect x="${lx}" y="50" width="14" height="14" rx="3" fill="${c.color}"/><text x="${lx + 21}" y="62" font-size="13" fill="${INK}">${c.title}</text>`;
    lx += 48 + c.title.length * 8;
    return s;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family='${FONT}' role="img" aria-label="${esc(title)}"><rect width="${W}" height="${H}" fill="${BG}"/><text x="52" y="30" font-size="18" font-weight="700" fill="${INK}">${esc(title)}</text>${legend}${panels.map((p, i) => panel(p, 0, 84 + i * PH, W - 12, PH)).join('')}<text x="52" y="${H - 14}" font-size="11.5" fill="${INK2}">${esc(note)}</text></svg>`;
}

const sec = (v: number) =>
  (v / 1000).toLocaleString('uk', {
    minimumFractionDigits: v < 10_000 ? 1 : 0,
    maximumFractionDigits: v < 1000 ? 2 : 1,
  });
const pct = (v: number) => `${Math.round(v * 100)}`;
const kb = (v: number) => String(Math.round(v / 1024));
const ALL = SCENARIOS.map((s) => s.letter);
const meta = existsSync(join(OUT, 'meta.json'))
  ? (JSON.parse(readFileSync(join(OUT, 'meta.json'), 'utf8')) as { N: number; SEED: number })
  : { N: 0, SEED: 0 };
const note = `Реальний Chromium, емуляція мережі через CDP. Повторів: ${meta.N}, seed ${meta.SEED}. Вусики: 95 % bootstrap-інтервал середнього. «н/в»: сторінка не відкрилася.`;
const base = { fmt: sec, ylabel: 'с', missing: 'н/в' };

const FIGS: Record<string, string> = {
  'fig1-t-form': figure('Рисунок 1. Час до готовності критичної форми T_ф', note, [
    {
      ...base,
      title: 'Холодне завантаження',
      op: 'appeal',
      load: 'cold',
      metric: 't_ready_ms',
      scenarios: ALL,
    },
    {
      ...base,
      title: 'Повторне завантаження',
      op: 'appeal',
      load: 'warm',
      metric: 't_ready_ms',
      scenarios: ALL,
    },
  ]),
  'fig2-k-confirm': figure(
    'Рисунок 2. Підтверджені сервером операції K_підтв за несприятливих умов',
    note,
    [
      {
        title: 'K_підтв, повторне завантаження',
        op: 'appeal',
        load: 'warm',
        metric: 'confirmed',
        scenarios: ['В', 'Г', 'Д', 'Е'],
        max: 1,
        fmt: pct,
        ylabel: '%',
        missing: '',
      },
      {
        title: 'K_лок: дані збережено на пристрої',
        op: 'appeal',
        load: 'warm',
        metric: 'saved_local',
        scenarios: ['В', 'Г', 'Д', 'Е'],
        max: 1,
        fmt: pct,
        ylabel: '%',
        missing: '',
      },
    ],
  ),
  'fig3-outage': figure('Рисунок 3. Перегляд графіка відключень', note, [
    {
      ...base,
      title: 'Час готовності графіка, повторне завантаження',
      op: 'outage',
      load: 'warm',
      metric: 't_ready_ms',
      scenarios: ALL,
    },
    {
      title: 'Трафік за 10 умовних хвилин, повторне завантаження',
      op: 'outage',
      load: 'warm',
      metric: 'bytes_server',
      scenarios: ALL,
      fmt: kb,
      ylabel: 'КБ',
      missing: 'н/в',
    },
  ]),
};
const b = await chromium.launch();
const page = await b.newPage({ deviceScaleFactor: 2 });
for (const [name, svg] of Object.entries(FIGS)) {
  writeFileSync(join(OUT, `${name}.svg`), svg);
  await page.setContent(`<body style="margin:0">${svg}</body>`);
  await page.locator('svg').screenshot({ path: join(OUT, `${name}.png`) });
  console.log(join(OUT, `${name}.svg/.png`));
}
await b.close();
