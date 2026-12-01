import { CONFIG } from './config.ts';
import type { ModeId } from './types.ts';

export type BucketStats = { ok: number; fail: number };
export type SuccessTable = Record<string, BucketStats>;

/** «Кошик» стану мережі: чверті шкали G. Невідомий стан має власний кошик. */
export function bucketOf(G: number | null): string {
  return G === null ? 'g?' : `g${Math.min(3, Math.floor(G * 4))}`;
}
export const statKey = (G: number | null, mode: ModeId) => `${bucketOf(G)}|${mode}`;

/** Апріорна оцінка: жоден із n запитів не зазнав невдачі в усіх спробах. */
export function priorSuccess(
  P: number | null,
  requests: number,
  attempts: number = CONFIG.attempts.immediate,
): number {
  const p = P ?? CONFIG.planning.P;
  return (1 - p ** attempts) ** Math.max(1, requests);
}

/**
 * P̂_усп(u, x(t)): апріорна оцінка змішується зі статистикою кошика.
 * За малої вибірки віднімається нижня межа інтервалу Вілсона, тобто оцінка консервативна.
 */
export function estimateSuccess(stats: BucketStats | undefined, prior: number): number {
  const { priorStrength: m, z, minSamples } = CONFIG.success;
  const ok = stats?.ok ?? 0;
  const n = ok + (stats?.fail ?? 0);
  const p = (ok + m * prior) / (n + m);
  if (n === 0 || n >= minSamples) return p;
  const N = n + m;
  const centre = p + (z * z) / (2 * N);
  const margin = z * Math.sqrt((p * (1 - p)) / N + (z * z) / (4 * N * N));
  return Math.max(0, (centre - margin) / (1 + (z * z) / N));
}

export function record(t: SuccessTable, key: string, ok: boolean, cap = 200): SuccessTable {
  const s = t[key] ?? { ok: 0, fail: 0 };
  let next = { ok: s.ok + (ok ? 1 : 0), fail: s.fail + (ok ? 0 : 1) };
  // Старі спостереження поступово втрачають вагу.
  if (next.ok + next.fail > cap) next = { ok: next.ok / 2, fail: next.fail / 2 };
  return { ...t, [key]: next };
}
