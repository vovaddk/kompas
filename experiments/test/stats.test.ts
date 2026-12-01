import { describe, expect, it } from 'vitest';
import { parseCsv, toCsv } from '../src/csv.ts';
import { bootstrapCI, mean, median, quantile, t975 } from '../src/stats.ts';
import { analyzeSus } from '../src/ux.ts';

describe('статистика', () => {
  it('середнє, медіана, p95', () => {
    expect(mean([1, 2, 3, 4])).toBe(2.5);
    expect(median([5, 1, 3])).toBe(3);
    expect(quantile([0, 10], 0.95)).toBeCloseTo(9.5);
  });
  it('bootstrap відтворюваний і охоплює середнє', () => {
    const x = Array.from({ length: 40 }, (_, i) => (i * 37) % 23);
    const a = bootstrapCI(x);
    expect(bootstrapCI(x)).toEqual(a);
    expect(a[0]).toBeLessThan(mean(x));
    expect(a[1]).toBeGreaterThan(mean(x));
  });
  it('t-квантиль: таблиця й наближення', () => {
    expect(t975(23)).toBe(2.069);
    expect(t975(60)).toBeCloseTo(2.0003, 3);
  });
  it('CSV туди й назад', () => {
    expect(parseCsv('\uFEFF' + toCsv([{ a: 'x,"y"', b: 2 }]))).toEqual([{ a: 'x,"y"', b: '2' }]);
  });
});

describe('SUS: не менша ефективність', () => {
  const rows = (d: number[]) =>
    d.flatMap((x, i) => [
      { participant: `P${i}`, config: 'adaptive', position: 1, score: 70 + x },
      { participant: `P${i}`, config: 'full', position: 2, score: 70 },
    ]);
  it('підтверджується, коли нижня межа вище −5', () => {
    expect(analyzeSus(rows([0, 1, -1, 2, 0, 1, -1, 0]), 'full').nonInferior).toBe(true);
  });
  it('не підтверджується за широкого інтервалу чи провалу', () => {
    expect(analyzeSus(rows([20, -25, 10, -18]), 'full').nonInferior).toBe(false);
    expect(analyzeSus(rows([-9, -10, -8, -9]), 'full').nonInferior).toBe(false);
  });
  it('неповні пари відкидаються', () => {
    expect(
      analyzeSus(
        [...rows([1, 2]), { participant: 'X', config: 'full', position: 1, score: 10 }],
        'full',
      ).n,
    ).toBe(2);
  });
});
