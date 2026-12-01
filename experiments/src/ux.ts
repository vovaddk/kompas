import { mean, median, sd, t975 } from './stats.ts';

export type SusRow = { participant: string; config: string; position: number; score: number };

/** Парне порівняння: кожен учасник оцінив обидві конфігурації. */
export function analyzeSus(rows: readonly SusRow[], control: string, margin = -5) {
  const by = new Map<string, Record<string, number>>();
  for (const r of rows) {
    if (by.get(r.participant)?.[r.config] !== undefined)
      throw new Error(
        `Код ${r.participant} трапляється двічі для ${r.config}: перевірте, чи не видано його на двох пристроях.`,
      );
    by.set(r.participant, { ...by.get(r.participant), [r.config]: r.score });
  }
  const pairs = [...by.values()].filter(
    (x) => x.adaptive !== undefined && x[control] !== undefined,
  );
  const diffs = pairs.map((x) => x.adaptive! - x[control]!);
  const n = diffs.length;
  const diff = mean(diffs);
  const half = n > 1 ? (t975(n - 1) * sd(diffs)) / Math.sqrt(n) : NaN;
  const low = diff - half;
  return {
    n,
    meanAdaptive: mean(pairs.map((x) => x.adaptive!)),
    meanControl: mean(pairs.map((x) => x[control]!)),
    diff,
    low,
    high: diff + half,
    nonInferior: low > margin,
    byPosition: [1, 2, 3].map((p) =>
      mean(rows.filter((r) => r.position === p).map((r) => r.score)),
    ),
  };
}

const pct = (x: readonly boolean[]) =>
  x.length ? Math.round((x.filter(Boolean).length / x.length) * 1000) / 10 : null;

export function completionByConfig(rows: readonly Record<string, string>[]) {
  const keys = [...new Set(rows.map((r) => `${r.config}|${r.task}`))].sort();
  return keys.map((k) => {
    const [config, task] = k.split('|') as [string, string];
    const g = rows.filter((r) => r.config === config && r.task === task);
    const done = g.filter((r) => r.completed === 'true');
    return {
      config,
      task,
      n: g.length,
      completed_pct: pct(g.map((r) => r.completed === 'true')),
      median_s: done.length
        ? Math.round(median(done.map((r) => Number(r.durationMs) / 1000)) * 10) / 10
        : null,
      errors_mean: Math.round(mean(g.map((r) => Number(r.validationErrors))) * 100) / 100,
      correct_pct: pct(g.filter((r) => r.correct !== '').map((r) => r.correct === 'true')),
      status_correct_pct: pct(
        g.filter((r) => r.statusCorrect !== '').map((r) => r.statusCorrect === 'true'),
      ),
    };
  });
}
