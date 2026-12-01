import type { OutageInterval, OutageSchedule } from '../../../server/src/contract.ts';
import { kyivNow } from './time.ts';

export type PowerNow = {
  state: 'on' | 'off' | 'maybe';
  /** Скільки хвилин до зміни стану; null — у наявному графіку змін немає. */
  changeIn: number | null;
  /** Хвилина доби зміни та чи це вже завтра. */
  changeAt: number | null;
  changeTomorrow: boolean;
  next: { interval: OutageInterval; day: string; inMin: number } | null;
};

/** Стан світла «зараз» і найближче відключення. Графік, що не охоплює сьогодні, стану не дає. */
export function powerNow(s: OutageSchedule, at = Date.now()): PowerNow | null {
  const { date, minute } = kyivNow(at);
  const i = s.days.findIndex((d) => d.date === date);
  if (i < 0) return null;
  const flat = s.days.slice(i).flatMap((d, k) =>
    d.intervals.map((x) => ({ from: x.from + k * 1440, to: x.to + k * 1440, kind: x.kind, interval: x, day: d.date })),
  );
  // Відключення, що переходить через північ, — одне відключення.
  const merged: typeof flat = [];
  for (const x of flat) {
    const prev = merged.at(-1);
    if (prev && prev.to === x.from && prev.kind === x.kind) prev.to = x.to;
    else merged.push({ ...x });
  }
  const cur = merged.find((x) => x.from <= minute && minute < x.to);
  const next = merged.find((x) => x.from > minute && x.kind === 'outage') ?? null;
  const change = cur ? cur.to : (merged.find((x) => x.from > minute)?.from ?? null);
  return {
    state: !cur ? 'on' : cur.kind === 'outage' ? 'off' : 'maybe',
    changeIn: change === null ? null : change - minute,
    changeAt: change === null ? null : change % 1440,
    changeTomorrow: change !== null && change >= 1440,
    next: next && { interval: next.interval, day: next.day, inMin: next.from - minute },
  };
}
