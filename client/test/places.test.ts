import { describe, expect, it } from 'vitest';
import { km, kmText, nearestLit, sortPlaces, until, withSaved, withTag, type Lit } from '../src/core/places.ts';
import { readSettings } from '../src/core/settings.ts';

const at = { lat: 49.84, lng: 24.03 };
const place = (id: string, state: Lit['state'], north: number, min: number | null = 60): Lit => ({ id, label: id, state, min, lat: at.lat + north / 111.19, lng: at.lng });
const pick = (p: Lit[], from: typeof at | null = at) => {
  const c = nearestLit(p, from);
  return c.kind === 'none' ? 'none' : `${c.kind}:${c.place.id}`;
};

describe('найближче місце, де світло є', () => {
  it('бере найближче зі світлом, а не найближче взагалі', () => {
    expect(pick([place('дім', 'off', 0), place('робота', 'on', 3), place('батьки', 'on', 2)])).toBe('on:батьки');
  });
  it('обрана адреса зі світлом найближча', () => {
    const c = nearestLit([place('батьки', 'on', 2), place('дім', 'on', 0)], at);
    expect(c).toMatchObject({ kind: 'on', place: { id: 'дім' }, km: 0 });
  });
  it('«можливе» і невідоме світлом не вважаються', () => {
    expect(pick([place('a', 'maybe', 1), place('b', null, 0), place('c', 'on', 40)])).toBe('on:c');
    expect(pick([place('a', 'maybe', 5), place('b', null, 0), place('c', 'off', 1)])).toBe('maybe:a');
  });
  it('рівна відстань: довше світло; без змін у графіку найдовше', () => {
    expect(pick([place('a', 'on', 1, 30), place('b', 'on', 1, 90)])).toBe('on:b');
    expect(pick([place('a', 'on', 1, 9000), place('b', 'on', 1, null)])).toBe('on:b');
    expect(pick([place('a', 'on', 1, null), place('b', 'on', 1, null)])).toBe('on:a');
  });
  it('без точки відліку відстані немає, вирішує тривалість', () => {
    expect(nearestLit([place('a', 'on', 0, 30), place('b', 'on', 9, 90)], null)).toMatchObject({ kind: 'on', place: { id: 'b' }, km: null });
  });
  it('світла немає ніде: де з’явиться найраніше, далі ближче', () => {
    expect(pick([place('a', 'off', 0, 90), place('b', 'off', 9, 30)])).toBe('off:b');
    expect(pick([place('a', 'off', 5, 30), place('b', 'off', 1, 30)])).toBe('off:b');
  });
  it('графіків немає: відповіді немає', () => {
    expect(pick([place('a', null, 0)])).toBe('none');
    expect(pick([])).toBe('none');
  });
  it('адреса без координат зі старого запису не виграє за відстанню', () => {
    const bad = { ...place('a', 'on', 0), lat: undefined as unknown as number };
    expect(pick([bad, place('b', 'on', 50)])).toBe('on:b');
    expect(pick([bad])).toBe('on:a');
  });
});

describe('порядок і підписи адрес', () => {
  const list = [{ id: '1', label: 'Яворів' }, { id: '2', label: 'Броди', tag: 'parents' as const }, { id: '3', label: 'Єзупіль' }, { id: '4', label: 'Стрий', tag: 'home' as const }];
  it('спершу підписані в сталому порядку, решта за українською абеткою', () => {
    expect(sortPlaces(list).map((x) => x.id)).toEqual(['4', '2', '3', '1']);
    expect(sortPlaces([...list].reverse()).map((x) => x.id)).toEqual(['4', '2', '3', '1']);
    expect(list[0]!.id).toBe('1');
  });
  it('підпис належить одній адресі й знімається', () => {
    expect(withTag(list, '1', 'home').map((x) => x.tag)).toEqual(['home', 'parents', undefined, undefined]);
    expect(withTag(list, '2', null).map((x) => x.tag)).toEqual([undefined, undefined, undefined, 'home']);
    expect(withTag(list, '2', 'parents').map((x) => x.tag)).toEqual(list.map((x) => x.tag));
  });
  it('повторний вибір зберігає підпис', () => {
    expect(withSaved(list, { id: '2', label: 'Броди' })[0]).toEqual({ id: '2', label: 'Броди', tag: 'parents' });
  });
  it('понад п’ять: зникає найдавніша без підпису, а не дім', () => {
    const full = [{ id: 'a', label: 'a' }, { id: 'b', label: 'b' }, { id: 'c', label: 'c' }, { id: 'd', label: 'd' }, { id: 'e', label: 'e', tag: 'home' as const }];
    expect(withSaved(full, { id: 'n', label: 'n' }).map((x) => x.id)).toEqual(['n', 'a', 'b', 'c', 'e']);
  });
});

describe('сумісність налаштувань', () => {
  const old = { id: 'adr-1', label: 'Львів, вул. Калинова, 12', queue: '2.1', lat: 49.8, lng: 24, settlement: 'Львів' };
  it('старий запис без підписів читається без змін', () => {
    expect(readSettings(JSON.stringify({ address: old, queue: '2.1', saved: [old] }))).toMatchObject({ address: old, queue: '2.1', saved: [old], choice: 'auto' });
  });
  it('невідомий підпис відкидається, адреса лишається', () => {
    expect(readSettings(JSON.stringify({ saved: [{ ...old, tag: 'toString' }, { ...old, id: '2', tag: 'work' }] })).saved).toEqual([old, { ...old, id: '2', tag: 'work' }]);
  });
  it('пошкоджене: адрес немає, решта діє', () => {
    expect(readSettings('{"saved":"x","queue":"1.1"}')).toMatchObject({ saved: [], queue: '1.1' });
    expect(readSettings('{"saved":[null,1]}').saved).toEqual([]);
    expect(readSettings('{').saved).toEqual([]);
    expect(readSettings(null).saved).toEqual([]);
  });
});

describe('подання', () => {
  it('до котрої години', () => {
    expect(until(600, 90)).toBe('до\u00a011:30');
    expect(until(1400, 40)).toBe('до\u00a024:00');
    expect(until(1400, 100)).toBe('до\u00a001:00 завтра');
    expect(until(1400, 1600)).toBe('до\u00a002:00 післязавтра');
    expect(until(600, null)).toBe('');
  });
  it('відстань', () => {
    expect(km(at, at)).toBe(0);
    expect(km({ lat: 49.84, lng: 24.03 }, { lat: 50.45, lng: 30.52 })).toBeCloseTo(468, -1);
    expect([0.01, 2.44, 12.6].map(kmText)).toEqual(['поруч', '2,4 км', '13 км']);
  });
});
