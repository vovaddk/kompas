import { prng } from '../../server/src/sim.ts';

export const mean = (x: readonly number[]) =>
  x.length ? x.reduce((a, b) => a + b, 0) / x.length : NaN;
export function quantile(x: readonly number[], q: number): number {
  if (!x.length) return NaN;
  const s = [...x].sort((a, b) => a - b);
  const p = (s.length - 1) * q;
  const i = Math.floor(p);
  return s[i]! + (s[Math.min(i + 1, s.length - 1)]! - s[i]!) * (p - i);
}
export const median = (x: readonly number[]) => quantile(x, 0.5);
export const sd = (x: readonly number[]) => {
  const m = mean(x);
  return Math.sqrt(x.reduce((s, v) => s + (v - m) ** 2, 0) / (x.length - 1));
};

/** Перцентильний bootstrap-інтервал для середнього, фіксований seed. */
export function bootstrapCI(
  x: readonly number[],
  reps = 2000,
  level = 0.95,
  seed = 42,
): [number, number] {
  if (x.length < 2) return [x[0] ?? NaN, x[0] ?? NaN];
  const r = prng(seed);
  const out: number[] = [];
  for (let i = 0; i < reps; i++) {
    let s = 0;
    for (let k = 0; k < x.length; k++) s += x[Math.floor(r() * x.length)]!;
    out.push(s / x.length);
  }
  return [quantile(out, (1 - level) / 2), quantile(out, 1 - (1 - level) / 2)];
}

/** Двобічний 95 % квантиль t-розподілу: таблиця, далі нормальне наближення. */
export function t975(df: number): number {
  const T = [
    12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16,
    2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052,
    2.048, 2.045, 2.042,
  ];
  if (df < 1) return NaN;
  if (df <= 30) return T[df - 1]!;
  // Розклад Корніша–Фішера для великих df.
  const z = 1.959964;
  return z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df ** 2);
}

export function shuffle<T>(a: T[], rnd: () => number): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}
