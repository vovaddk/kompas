import { hhmm } from './time.ts';

const DAY = 1440;
/** Рівно один щоденний інтервал. Дні тижня, перерви й будь-який інший текст не розбираємо: краще не знати, ніж вгадати. */
const ONE = /^(\d{1,2}):(\d{2})\s*[–—-]\s*(\d{1,2}):(\d{2})$/;

/** `until`/`from` — хвилини від початку київської доби. */
export type OpenState = { open: true; until: number | null } | { open: false; from: number };

/** Хвилини [from; to). Якщо to ≤ from, інтервал переходить через північ. */
function parse(hours: string): { from: number; to: number } | null {
  const m = ONE.exec(hours);
  if (!m) return null;
  const [h1, m1, h2, m2] = m.slice(1).map(Number) as [number, number, number, number];
  const from = h1 * 60 + m1;
  const to = h2 * 60 + m2;
  // 24:00 буває лише кінцем. Однакові межі двозначні: це і доба, і жодної хвилини.
  if (m1 > 59 || m2 > 59 || from >= DAY || to > DAY || from % DAY === to) return null;
  return { from, to };
}

/**
 * Чи працює пункт о цій хвилині київської доби (див. `kyivNow`).
 * null: години невідомі або суперечать позначці «цілодобово».
 */
export function openState(hours: string | undefined, is24x7: boolean | undefined, minute: number): OpenState | null {
  const text = (hours ?? '').trim();
  const span = parse(text);
  const allDay = /^цілодобово$/i.test(text) || (!!span && span.from === 0 && span.to === DAY);
  if (allDay) return is24x7 === false && !span ? null : { open: true, until: null };
  if (is24x7) return text ? null : { open: true, until: null };
  if (!span) return null;
  const { from, to } = span;
  // 20:00–00:00 теж сюди: to = 0, північ настає «завтра».
  const open = from < to ? minute >= from && minute < to : minute >= from || minute < to;
  return open ? { open, until: to } : { open, from };
}

/** «відкрито до 18:00», «зачинено, з 08:00»; порожньо, якщо стан невідомий. */
export function openLabel(s: OpenState | null): string {
  if (!s) return '';
  if (!s.open) return `зачинено, з ${hhmm(s.from)}`;
  return s.until === null ? 'відкрито цілодобово' : `відкрито до ${hhmm(s.until)}`;
}
