import { CONFIG } from './config.ts';
import type { Factor, StateVector } from './types.ts';

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const FACTORS: readonly Factor[] = ['B', 'L', 'P', 'D', 'N'];

/** zᵢ(t) ∈ [0;1]: нормований несприятливий вплив фактора. Для B «добре» — більше, для решти — менше. */
export function adverse(f: Factor, value: number): number {
  const { good, bad } = CONFIG.norm[f];
  return clamp01((value - good) / (bad - good));
}

/**
 * G(t) = Σ αᵢ·zᵢ(t), формула (7).
 * Невідомі фактори пропускаються, а ваги відомих перенормовуються, щоб Σα лишалася 1.
 * Якщо не відомо нічого, результат теж невідомий.
 */
export function degradationIndex(
  x: Pick<StateVector, Factor>,
  alpha: Record<Factor, number> = CONFIG.alpha,
): { G: number | null; z: Partial<Record<Factor, number>>; coverage: number } {
  const z: Partial<Record<Factor, number>> = {};
  let sum = 0;
  let w = 0;
  for (const f of FACTORS) {
    const v = x[f].value;
    if (v === null) continue;
    z[f] = adverse(f, v);
    sum += alpha[f] * z[f];
    w += alpha[f];
  }
  return { G: w > 0 ? sum / w : null, z, coverage: w };
}

/**
 * Ĝ(t+1) = λ·G(t) + (1−λ)·Ĝ(t), формула (8).
 * Перше відоме значення стає початковим прогнозом; невідоме G прогнозу не змінює.
 */
export function forecast(
  G: number | null,
  prev: number | null,
  lambda: number = CONFIG.lambda,
): number | null {
  if (G === null) return prev;
  if (prev === null) return G;
  return lambda * G + (1 - lambda) * prev;
}
