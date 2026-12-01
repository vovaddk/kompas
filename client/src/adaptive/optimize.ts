import type { Candidate, Evaluation, Scores, Weights } from './types.ts';

/** J = wT·T̃ + wD·D̃ + wE·Ẽ + wR·R + wF·(1−F) + wS·C_пер, формула (18). */
export function objective(s: Scores, w: Weights): number {
  return w.T * s.T + w.D * s.D + w.E * s.E + w.R * s.R + w.F * (1 - s.F) + w.S * s.switchCost;
}

const EPS = 1e-9;

/**
 * u* = argmin J на U_доп повним перебором, формула (19), O(K·n).
 * За рівних J лишається поточний режим. null означає U_доп = ∅.
 */
export function argmin(evals: readonly Evaluation[], currentId: string | null): Evaluation | null {
  let best: Evaluation | null = null;
  for (const e of evals) {
    if (!e.feasible || e.candidate.mode === 'offline') continue;
    if (
      !best ||
      e.J < best.J - EPS ||
      (Math.abs(e.J - best.J) <= EPS && e.candidate.id === currentId)
    )
      best = e;
  }
  return best;
}

export type Selection =
  | { kind: 'online'; chosen: Evaluation }
  | { kind: 'offline'; chosen: Evaluation; reason: 'api-unavailable' | 'empty-feasible-set' };

/**
 * Якщо API недоступний або U_доп = ∅, система переходить у дозволений офлайн-сценарій,
 * а не вибирає «найкращий недопустимий» онлайн-режим.
 */
export function select(
  evals: readonly Evaluation[],
  apiAvailable: boolean | null,
  current: Candidate | null,
): Selection {
  const offline = evals.find((e) => e.candidate.mode === 'offline');
  if (!offline) throw new Error('Серед кандидатів немає офлайн-сценарію');
  if (apiAvailable === false)
    return { kind: 'offline', chosen: offline, reason: 'api-unavailable' };
  const best = argmin(evals, current?.id ?? null);
  return best
    ? { kind: 'online', chosen: best }
    : { kind: 'offline', chosen: offline, reason: 'empty-feasible-set' };
}
