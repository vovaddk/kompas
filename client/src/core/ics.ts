import type { OutageKind, OutageSchedule } from '../../../server/src/contract.ts';
import { asOf, hhmm, kyivNow } from './time.ts';

/** За скільки хвилин до відключення нагадувати: у календарі та у сповіщенні. */
export const LEAD_MIN = 30;
const MIN = 60_000;
const HOUR = 60 * MIN;

export type OutageEvent = {
  queue: string;
  kind: OutageKind;
  /** Моменти UTC, мс. */
  startAt: number;
  endAt: number;
  /** Кінець збігається з межею наявного графіка: відключення може тривати довше. */
  openEnd: boolean;
};

/** Київський настінний час у момент UTC. Неоднозначна година восени дає перший із двох моментів. */
export function kyivToUtc(date: string, minute: number): number {
  const wall = Date.parse(`${date}T00:00:00Z`) + minute * MIN;
  const asWall = (t: number) => {
    const k = kyivNow(t);
    return Date.parse(`${k.date}T00:00:00Z`) + k.minute * MIN;
  };
  // Переведення годинника змінює зсув не частіше ніж раз на добу, тому двох зсувів досить.
  const before = asWall(wall - 24 * HOUR) - (wall - 24 * HOUR);
  const after = asWall(wall + 24 * HOUR) - (wall + 24 * HOUR);
  for (const off of [before, after]) if (asWall(wall - off) === wall) return wall - off;
  // Години, якої навесні не існує, рахуємо за зсувом до переведення (RFC 5545, 3.3.5).
  return wall - before;
}

/** Відключення графіка як моменти часу. Те, що переходить через північ, є однією подією. */
export function outageEvents(s: OutageSchedule): OutageEvent[] {
  const day = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / (24 * HOUR));
  const flat = s.days
    .flatMap((d) => d.intervals.map((x) => ({ from: day(d.date) * 1440 + x.from, to: day(d.date) * 1440 + x.to, kind: x.kind })))
    .sort((a, b) => a.from - b.from);
  const merged: typeof flat = [];
  for (const x of flat) {
    const prev = merged.findLast((m) => m.kind === x.kind);
    if (prev && prev.to >= x.from) prev.to = Math.max(prev.to, x.to);
    else merged.push({ ...x });
  }
  const edge = Math.max(...s.days.map((d) => (day(d.date) + 1) * 1440));
  const at = (m: number) => kyivToUtc(new Date(Math.floor(m / 1440) * 24 * HOUR).toISOString().slice(0, 10), m % 1440);
  return merged
    .map((x) => ({ queue: s.queue, kind: x.kind, startAt: at(x.from), endAt: at(x.to), openEnd: x.to === edge }))
    .filter((e) => e.endAt > e.startAt);
}

export const eventKey = (e: OutageEvent) => `${e.queue}|${e.startAt}`;

/**
 * Найближче сповіщення. Про можливі відключення не сповіщаємо, про ті, що вже почалися, запізно.
 * Якщо до початку менше ніж LEAD_MIN, момент сповіщення вже настав.
 */
export function nextReminder(events: readonly OutageEvent[], now: number, sent: readonly string[]): { event: OutageEvent; at: number } | null {
  const event = events
    .filter((e) => e.kind === 'outage' && e.startAt > now && !sent.includes(eventKey(e)))
    .sort((a, b) => a.startAt - b.startAt)[0];
  return event ? { event, at: Math.max(now, event.startAt - LEAD_MIN * MIN) } : null;
}

/** «08:00–11:00» або «22:00–02:00 наступного дня». */
export function eventSpan(e: OutageEvent): string {
  const a = kyivNow(e.startAt);
  const b = kyivNow(e.endAt);
  if (e.endAt - e.startAt > 24 * HOUR) return `${hhmm(a.minute)} – ${asOf(e.endAt)}`;
  if (b.minute === 0) return `${hhmm(a.minute)}–24:00`;
  return `${hhmm(a.minute)}–${hhmm(b.minute)}${a.date === b.date ? '' : ' наступного дня'}`;
}

const escape = (s: string) => s.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');

/** RFC 5545, 3.1: рядок до 75 байтів UTF-8, символ не розривається. */
function fold(line: string): string {
  let out = '';
  let size = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (size + n > 75) {
      out += '\r\n ';
      size = 1;
    }
    out += ch;
    size += n;
  }
  return out;
}

const local = (t: number) => {
  const k = kyivNow(t);
  return `${k.date.replaceAll('-', '')}T${hhmm(k.minute).replace(':', '')}00`;
};
const utc = (t: number) => new Date(t).toISOString().replace(/[-:]|\.\d{3}/g, '');

/** Чинні правила переведення годинника: старі календарі можуть не знати назви Europe/Kyiv. */
const VTIMEZONE = [
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Kyiv',
  'BEGIN:DAYLIGHT',
  'DTSTART:19970330T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0300',
  'TZNAME:EEST',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'DTSTART:19971026T040000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'TZOFFSETFROM:+0300',
  'TZOFFSETTO:+0200',
  'TZNAME:EET',
  'END:STANDARD',
  'END:VTIMEZONE',
];

/**
 * Файл календаря з відключеннями, що ще не скінчилися. Адреси у файлі немає: календар
 * часто синхронізується зі стороннім сервісом, а для нагадування досить черги.
 */
export function buildIcs(s: OutageSchedule, o: { now: number; fetchedAt: number }): { text: string; events: OutageEvent[] } {
  const events = outageEvents(s).filter((e) => e.endAt > o.now);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Kompas//Research prototype//UK',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escape(`Відключення, черга ${s.queue} (за графіком, демо-дані)`)}`,
    'X-WR-TIMEZONE:Europe/Kyiv',
    ...VTIMEZONE,
    ...events.flatMap((e) => {
      const title = `${e.kind === 'outage' ? 'Без світла' : 'Можливе відключення'}, черга ${s.queue} (за графіком, демо-дані)`;
      return [
        'BEGIN:VEVENT',
        `UID:${s.queue}-${local(e.startAt)}-${e.kind}@kompas.invalid`,
        `DTSTAMP:${utc(o.now)}`,
        `LAST-MODIFIED:${utc(Date.parse(s.updatedAt))}`,
        `DTSTART;TZID=Europe/Kyiv:${local(e.startAt)}`,
        `DTEND;TZID=Europe/Kyiv:${local(e.endAt)}`,
        `SUMMARY:${escape(title)}`,
        `DESCRIPTION:${escape(
          [
            'За графіком, демо-дані: графік вигаданий і не повторює даних жодного оператора.',
            `Джерело: ${s.source}. Станом на ${asOf(o.fetchedAt)}.`,
            e.openEnd && 'Тут закінчується наявний графік, відключення може тривати довше.',
            'Подія не оновлюється сама. Якщо графік зміниться, завантажте файл знову.',
          ]
            .filter(Boolean)
            .join('\n'),
        )}`,
        `STATUS:${e.kind === 'outage' ? 'CONFIRMED' : 'TENTATIVE'}`,
        'TRANSP:TRANSPARENT',
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        `TRIGGER:-PT${LEAD_MIN}M`,
        `DESCRIPTION:${escape(title)}`,
        'END:VALARM',
        'END:VEVENT',
      ];
    }),
    'END:VCALENDAR',
  ];
  return { text: lines.map(fold).join('\r\n') + '\r\n', events };
}
