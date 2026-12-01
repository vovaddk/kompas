import type { LatLng } from '../../../server/src/contract.ts';
import { hhmm } from './time.ts';

/** Порівняння збережених адрес: чисті правила вибору й порядку. Відстані рахуються на пристрої, координати нікуди не йдуть. */
export const TAGS = { home: 'Дім', work: 'Робота', parents: 'Батьки', study: 'Навчання' } as const;
export type PlaceTag = keyof typeof TAGS;
export const isTag = (v: unknown): v is PlaceTag => typeof v === 'string' && Object.hasOwn(TAGS, v);

type Tagged = { id: string; label: string; tag?: PlaceTag };
export const MAX_SAVED = 5;

/** Остання обрана йде першою. Коли місця немає, зникає найдавніша без підпису: підписану людина назвала сама. */
export function withSaved<T extends Tagged>(saved: readonly T[], a: T): T[] {
  const tag = saved.find((x) => x.id === a.id)?.tag;
  const out = [tag ? { ...a, tag } : a, ...saved.filter((x) => x.id !== a.id)];
  while (out.length > MAX_SAVED) {
    const i = out.findLastIndex((x, k) => k > 0 && !x.tag);
    out.splice(i < 0 ? out.length - 1 : i, 1);
  }
  return out;
}

/** Підпис належить одній адресі: «Дім», названий удруге, переходить. */
export const withTag = <T extends Tagged>(saved: readonly T[], id: string, tag: PlaceTag | null): T[] =>
  saved.map((x) => (x.id === id ? { ...x, tag: tag ?? undefined } : x.tag === tag ? { ...x, tag: undefined } : x));

const ORDER = Object.keys(TAGS);
const rank = (x: Tagged) => (x.tag ? ORDER.indexOf(x.tag) : ORDER.length);
/** Порядок не залежить ні від стану світла, ні від вибору: рядки не стрибають, коли приходить графік. */
export const sortPlaces = <T extends Tagged>(saved: readonly T[]): T[] =>
  [...saved].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label, 'uk') || a.id.localeCompare(b.id));

const rad = (d: number) => (d * Math.PI) / 180;
export function km(a: LatLng, b: LatLng): number {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export type Lit = Tagged & LatLng & {
  /** null: графіка немає або він не охоплює сьогодні. */
  state: 'on' | 'off' | 'maybe' | null;
  /** Хвилин до зміни; null: до кінця графіка змін немає. */
  min: number | null;
};
export type Choice<T> =
  | { kind: 'on' | 'maybe'; place: T; km: number | null }
  /** Світла немає ніде: де воно з'явиться найраніше. */
  | { kind: 'off'; place: T; km: number | null }
  | { kind: 'none' };

const left = (x: Lit) => x.min ?? Infinity;
const cmp = (a: number, b: number) => (a === b ? 0 : a - b);

/**
 * Найближче від `from` місце, де світло є. «Можливе» світлом не вважається й береться лише тоді, коли певного немає.
 * За рівної відстані (або без точки відліку) краще те, де світло буде довше.
 */
export function nearestLit<T extends Lit>(places: readonly T[], from: LatLng | null): Choice<T> {
  const far = (x: T) => {
    const d = from ? km(from, x) : 0;
    return Number.isNaN(d) ? Infinity : d;
  };
  for (const kind of ['on', 'maybe'] as const) {
    const best = places.filter((x) => x.state === kind).sort((a, b) => cmp(far(a), far(b)) || cmp(left(b), left(a)))[0];
    if (best) return { kind, place: best, km: from && far(best) };
  }
  const soon = places.filter((x) => x.state === 'off').sort((a, b) => cmp(left(a), left(b)) || cmp(far(a), far(b)))[0];
  return soon ? { kind: 'off', place: soon, km: from && far(soon) } : { kind: 'none' };
}

/** «до 18:00», «до 03:00 завтра»; порожньо, якщо змін у графіку немає. */
export function until(minute: number, left: number | null): string {
  if (left === null) return '';
  const at = minute + left;
  if (at <= 1440) return `до\u00a0${hhmm(at)}`;
  return `до\u00a0${hhmm(at % 1440)} ${at < 2880 ? 'завтра' : 'післязавтра'}`;
}

export const kmText = (v: number) => (v < 0.05 ? 'поруч' : `${(v < 10 ? Math.round(v * 10) / 10 : Math.round(v)).toLocaleString('uk')} км`);
