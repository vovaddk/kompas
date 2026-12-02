import { describe, expect, it } from 'vitest';
import { bootstrapUrl, fromHere, HELP_URL, isWhole, keepUrls, LIMIT, outageUrl, SETS, setUrl, type Near } from '../src/core/directory.ts';
import { makePoints } from '../../server/src/seed-data.ts';
import { pointsQuery } from '../../server/src/validation.ts';
import { categorize } from '../src/sw/policy.ts';

const at = { lat: 49.84, lng: 24.03 };
const P = (id: string, type: Near['type'], lat?: number, lng?: number, is24x7 = false): Near => ({ id, type, lat, lng, is24x7 });
const list = [
  P('far', 'shelter', 50.5, 24.3, true),
  P('none', 'shelter'),
  P('near', 'shelter', 49.845, 24.03),
  P('mid', 'water', 49.9, 24.03, true),
];

describe('довідник на пристрої', () => {
  it('найближчі спершу, без координат у кінці й без відстані', () => {
    const r = fromHere(list, at);
    expect(r.map((x) => x.id)).toEqual(['near', 'mid', 'far', 'none']);
    expect(r[0]!.distanceKm).toBe(0.6);
    expect(r[3]!.distanceKm).toBeUndefined();
  });

  it('без точки відліку порядок сервера, відстаней немає', () => {
    const r = fromHere(list, null);
    expect(r.map((x) => x.id)).toEqual(['far', 'none', 'near', 'mid']);
    expect(r.every((x) => x.distanceKm === undefined)).toBe(true);
  });

  it('тип і «цілодобово» відбираються на пристрої, вихідний масив не змінюється', () => {
    const before = JSON.stringify(list);
    expect(fromHere(list, at, { types: ['shelter'], open24: true }).map((x) => x.id)).toEqual(['far']);
    expect(JSON.stringify(list)).toBe(before);
  });

  it('обрізаний перелік повним не вважається', () => {
    const page = { demo: true as const, source: '', updatedAt: '', limit: 200, offset: 0, items: list };
    expect(isWhole({ ...page, total: 4 })).toBe(true);
    expect(isWhole({ ...page, total: 5 })).toBe(false);
    expect(isWhole(null)).toBe(false);
  });

  it('кожен набір поміщається в одну відповідь, і сервер приймає запит', () => {
    const points = makePoints();
    for (const [id, types] of Object.entries(SETS)) {
      const n = points.filter((p) => (types as readonly string[]).includes(p.type)).length;
      expect(n, id).toBeLessThanOrEqual(LIMIT);
      const q = Object.fromEntries(new URL(`https://x.test${setUrl(id as keyof typeof SETS)}`).searchParams);
      expect(pointsQuery.safeParse(q).success).toBe(true);
    }
  });

  it('набори не перетинаються, кожен тип є рівно в одному', () => {
    const all = Object.values(SETS).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(7);
  });

  it('усе, що зберігається, дозволено кешувати, і жодна адреса не містить координат чи набраного тексту', () => {
    const urls = [...keepUrls('2.1'), ...keepUrls(null), setUrl('help'), bootstrapUrl('2.1'), outageUrl('2.1'), HELP_URL];
    for (const u of urls) {
      expect(categorize({ url: `https://x.test${u}`, method: 'GET' }, 'https://x.test').kind).toBe('reference');
      expect(u).not.toMatch(/[?&](near|q)=/);
    }
  });
});

describe('відчинені спершу', () => {
  it('зачинений найближчий стоїть після відчиненого дальшого', async () => {
    const { fromHere } = await import('../src/core/directory.ts');
    const at = { lat: 49.84, lng: 24.03 };
    const list = [
      { id: 'near-closed', type: 'resilience' as const, hours: '09:00–18:00', is24x7: false, lat: 49.841, lng: 24.031 },
      { id: 'far-open', type: 'resilience' as const, hours: 'цілодобово', is24x7: true, lat: 49.9, lng: 24.1 },
    ];
    // 21:00 — перший уже зачинений.
    expect(fromHere(list, at, { at: 21 * 60 }).map((x) => x.id)).toEqual(['far-open', 'near-closed']);
    expect(fromHere(list, at, { at: 12 * 60 }).map((x) => x.id)).toEqual(['near-closed', 'far-open']);
    expect(fromHere(list, at).map((x) => x.id)).toEqual(['near-closed', 'far-open']);
  });
});
