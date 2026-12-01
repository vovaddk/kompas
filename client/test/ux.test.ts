import { describe, expect, it } from 'vitest';
import type { OutageSchedule } from '../../server/src/contract.ts';
import { toCsv } from '../src/core/export.ts';
import { powerNow } from '../src/core/outage.ts';
import {
  advance,
  CODE,
  LATIN,
  newSession,
  orderFor,
  SUS_ITEMS,
  susScore,
  tasksFor,
} from '../src/ux/model.ts';

describe('UX-експеримент', () => {
  it('латинський квадрат: кожна конфігурація по разу в рядку й стовпці', () => {
    for (const row of LATIN) expect(new Set(row).size).toBe(3);
    for (let c = 0; c < 3; c++) expect(new Set(LATIN.map((r) => r[c])).size).toBe(3);
  });
  it('24 учасники розподіляються порівну', () => {
    const n = new Map<string, number>();
    for (let i = 1; i <= 24; i++) {
      const k = orderFor(`P${i}`).join();
      n.set(k, (n.get(k) ?? 0) + 1);
    }
    expect([...n.values()]).toEqual([8, 8, 8]);
  });
  it('код не допускає імен', () => {
    expect(CODE.test('P07')).toBe(true);
    expect(CODE.test('Іван Петренко')).toBe(false);
    expect(CODE.test('Олена')).toBe(false);
  });
  it('SUS: крайні значення, нейтральне, неповні відповіді', () => {
    expect(SUS_ITEMS).toHaveLength(10);
    expect(susScore([5, 1, 5, 1, 5, 1, 5, 1, 5, 1])).toBe(100);
    expect(susScore([1, 5, 1, 5, 1, 5, 1, 5, 1, 5])).toBe(0);
    expect(susScore(Array<number>(10).fill(3))).toBe(50);
    expect(() => susScore([1, 2, 3])).toThrow();
    expect(() => susScore([0, 1, 1, 1, 1, 1, 1, 1, 1, 1])).toThrow();
  });
  it('перебіг: 3 × (3 завдання + SUS), варіанти завдань не повторюються', () => {
    let s = newSession('P1');
    let n = 0;
    while (!s.done) {
      s = advance(s);
      n++;
    }
    expect(n).toBe(12);
    expect(new Set([0, 1, 2].flatMap((p) => tasksFor(p).map((t) => t.text))).size).toBe(9);
  });
});

describe('стан світла', () => {
  const sch = (days: OutageSchedule['days']): OutageSchedule => ({
    demo: true,
    source: '',
    updatedAt: '',
    queue: '1.1',
    days,
    incidents: [],
  });
  // 2026-12-01 10:00 UTC = 12:00 у Києві.
  const at = Date.parse('2026-12-01T10:00:00Z');
  it('світло є, наступне відключення', () => {
    const p = powerNow(
      sch([{ date: '2026-12-01', intervals: [{ from: 840, to: 1020, kind: 'outage' }] }]),
      at,
    );
    expect(p).toMatchObject({ state: 'on', changeIn: 120, changeAt: 840 });
  });
  it('відключення через північ вважається одним', () => {
    const days: OutageSchedule['days'] = [
      { date: '2026-12-01', intervals: [{ from: 700, to: 1440, kind: 'outage' }] },
      { date: '2026-12-02', intervals: [{ from: 0, to: 120, kind: 'outage' }] },
    ];
    expect(powerNow(sch(days), at)).toMatchObject({
      state: 'off',
      changeIn: 840,
      changeAt: 120,
      changeTomorrow: true,
    });
  });
  it('застарілий графік не дає стану', () => {
    expect(powerNow(sch([{ date: '2026-11-20', intervals: [] }]), at)).toBeNull();
  });
});

it('CSV: лапки, захист від формул, від’ємні числа не псуються', () => {
  expect(toCsv([{ a: 'x,"y"', b: '=1+1', c: -5, d: null }])).toBe(`a,b,c,d\n"x,""y""",'=1+1,-5,`);
});
