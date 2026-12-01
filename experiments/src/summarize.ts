import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { args, parseCsv, toCsv, type Row } from './csv.ts';
import { bootstrapCI, mean, median, quantile } from './stats.ts';

/** raw.csv → summary.csv. Холодне й повторне завантаження ніколи не змішуються. */
const OUT = args().out ?? 'results';
const raw = parseCsv(readFileSync(join(OUT, 'raw.csv'), 'utf8'));
const num = (v: string | undefined) => (v === undefined || v === '' ? NaN : Number(v));

const METRICS: [column: string, title: string][] = [
  ['t_ready_ms', 'T_ф або час готовності графіка, мс'],
  ['bytes_server', 'D за сокетами сервера: увесь трафік, зокрема Service Worker, байт'],
  ['bytes_cdp', 'D за CDP (контроль), байт'],
  ['opened', 'Частка відкритих сторінок'],
  ['confirmed', 'K_підтв, формула (26)'],
  ['saved_local', 'K_лок'],
  ['t_confirm_ms', 'Час до підтвердження, мс'],
  ['api_retries', 'Повторні API-запити'],
  ['mode_switches', 'Перемикання режиму'],
  ['i_inf', 'I_інф, формула (29)'],
  ['lcp_ms', 'LCP, мс'],
  ['inp_ms', 'INP, мс'],
  ['cls', 'CLS'],
];

const groups = new Map<string, Record<string, string>[]>();
for (const r of raw) {
  const k = [r.op, r.scenario, r.load, r.config].join('|');
  const g = groups.get(k) ?? [];
  g.push(r);
  groups.set(k, g);
}

const rows: Row[] = [];
for (const [k, g] of [...groups].sort(([a], [b]) => a.localeCompare(b, 'uk'))) {
  const [op, scenario, load, config] = k.split('|') as [string, string, string, string];
  for (const [col, title] of METRICS) {
    if (
      op === 'outage' &&
      ['confirmed', 'saved_local', 't_confirm_ms', 'api_retries', 'i_inf'].includes(col)
    )
      continue;
    const x = g.map((r) => num(r[col])).filter((v) => !Number.isNaN(v));
    // Прогони, у яких сторінка не відкрилася, не мають часу: їхню частку показує opened.
    if (!x.length) {
      rows.push({
        op,
        scenario,
        load,
        config,
        metric: col,
        title,
        n: 0,
        n_total: g.length,
        mean: null,
        median: null,
        p95: null,
        ci_low: null,
        ci_high: null,
      });
      continue;
    }
    const [lo, hi] = bootstrapCI(x);
    const f = (v: number) => Math.round(v * 1000) / 1000;
    rows.push({
      op,
      scenario,
      load,
      config,
      metric: col,
      title,
      n: x.length,
      n_total: g.length,
      mean: f(mean(x)),
      median: f(median(x)),
      p95: f(quantile(x, 0.95)),
      ci_low: f(lo),
      ci_high: f(hi),
    });
  }
}
writeFileSync(join(OUT, 'summary.csv'), '\uFEFF' + toCsv(rows));
console.log(`${join(OUT, 'summary.csv')}: ${rows.length} рядків із ${raw.length} прогонів`);

/** Парні різниці: той самий сценарій, повтор і випадкові числа, відрізняється лише конфігурація. */
const key = (r: Record<string, string>) => [r.op, r.scenario, r.load, r.rep].join('|');
const byConfig = (c: string) => new Map(raw.filter((r) => r.config === c).map((r) => [key(r), r]));
const A = byConfig('adaptive');
const paired: Row[] = [];
for (const control of ['full', 'lite-cache']) {
  const C = byConfig(control);
  for (const [g, rs] of groups) {
    const [op, scenario, load, config] = g.split('|') as [string, string, string, string];
    if (config !== 'adaptive') continue;
    for (const col of ['t_ready_ms', 'bytes_server', 'confirmed', 't_confirm_ms']) {
      const d = rs
        .map((r) => num(A.get(key(r))?.[col]) - num(C.get(key(r))?.[col]))
        .filter((v) => !Number.isNaN(v));
      if (!d.length) continue;
      const [lo, hi] = bootstrapCI(d);
      const f = (v: number) => Math.round(v * 1000) / 1000;
      paired.push({
        op,
        scenario,
        load,
        metric: col,
        comparison: `adaptive − ${control}`,
        pairs: d.length,
        pairs_total: rs.length,
        mean_diff: f(mean(d)),
        ci_low: f(lo),
        ci_high: f(hi),
        significant: lo > 0 || hi < 0 ? 1 : 0,
      });
    }
  }
}
writeFileSync(join(OUT, 'paired.csv'), '\uFEFF' + toCsv(paired));
console.log(`${join(OUT, 'paired.csv')}: ${paired.length} парних порівнянь`);

// Короткий зріз для перегляду в терміналі.
const pick = (op: string, load: string, metric: string) =>
  rows.filter((r) => r.op === op && r.load === load && r.metric === metric);
for (const [op, load, metric] of [
  ['appeal', 'cold', 't_ready_ms'],
  ['appeal', 'warm', 't_ready_ms'],
  ['appeal', 'warm', 'confirmed'],
  ['outage', 'warm', 't_ready_ms'],
] as const) {
  const t: Record<string, Record<string, unknown>> = {};
  for (const r of pick(op, load, metric)) (t[String(r.scenario)] ??= {})[String(r.config)] = r.mean;
  if (Object.keys(t).length) {
    console.log(`\n${op}, ${load}, середнє ${metric}`);
    console.table(t);
  }
}
