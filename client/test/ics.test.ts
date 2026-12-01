import { describe, expect, it } from 'vitest';
import type { OutageDay, OutageSchedule } from '../../server/src/contract.ts';
import { DemoOutageProvider } from '../../server/src/outages.ts';
import {
  buildIcs,
  eventKey,
  eventSpan,
  kyivToUtc,
  nextReminder,
  outageEvents,
} from '../src/core/ics.ts';

const schedule = (days: OutageDay[], queue = '2.1'): OutageSchedule => ({
  demo: true,
  source: 'Тест; вигадані, \\ дані',
  updatedAt: '2026-12-01T18:30:00.000Z',
  queue,
  days,
  incidents: [],
});
const out = (from: number, to: number) => ({ from, to, kind: 'outage' as const });
const maybe = (from: number, to: number) => ({ from, to, kind: 'possible' as const });
const T = (iso: string) => Date.parse(iso);
const ics = (s: OutageSchedule, now: string) => buildIcs(s, { now: T(now), fetchedAt: T(now) });
/** Рядки файла після розгортання. */
const lines = (text: string) => text.replaceAll('\r\n ', '').split('\r\n');
const all = (text: string, name: string) =>
  lines(text)
    .filter((l) => l.startsWith(name))
    .map((l) => l.slice(l.indexOf(':') + 1));

describe('київський час → UTC', () => {
  it('зима й літо', () => {
    expect(kyivToUtc('2026-12-01', 480)).toBe(T('2026-12-01T06:00Z'));
    expect(kyivToUtc('2026-07-01', 480)).toBe(T('2026-07-01T05:00Z'));
  });
  it('північ належить новій добі', () => {
    expect(kyivToUtc('2026-12-02', 0)).toBe(T('2026-12-01T22:00Z'));
    expect(kyivToUtc('2026-12-01', 1440)).toBe(T('2026-12-01T22:00Z'));
  });
  it('осіннє переведення: до, під час (перший момент) і після', () => {
    expect(kyivToUtc('2026-10-25', 120)).toBe(T('2026-10-24T23:00Z'));
    expect(kyivToUtc('2026-10-25', 210)).toBe(T('2026-10-25T00:30Z'));
    expect(kyivToUtc('2026-10-25', 300)).toBe(T('2026-10-25T03:00Z'));
  });
  it('весняне переведення: до, неіснуюча година і після', () => {
    expect(kyivToUtc('2027-03-28', 150)).toBe(T('2027-03-28T00:30Z'));
    expect(kyivToUtc('2027-03-28', 210)).toBe(T('2027-03-28T01:30Z'));
    expect(kyivToUtc('2027-03-28', 300)).toBe(T('2027-03-28T02:00Z'));
  });
});

describe('події: межа доби', () => {
  it('відключення через північ є однією подією', () => {
    const e = outageEvents(
      schedule([
        { date: '2026-12-01', intervals: [out(1320, 1440)] },
        { date: '2026-12-02', intervals: [out(0, 120), out(600, 780)] },
      ]),
    );
    expect(e).toHaveLength(2);
    expect(e[0]).toMatchObject({
      startAt: T('2026-12-01T20:00Z'),
      endAt: T('2026-12-02T00:00Z'),
      openEnd: false,
    });
    expect(eventSpan(e[0]!)).toBe('22:00–02:00 наступного дня');
  });
  it('кінець рівно о 24:00 без продовження', () => {
    const [e] = outageEvents(
      schedule([
        { date: '2026-12-01', intervals: [out(1320, 1440)] },
        { date: '2026-12-02', intervals: [out(60, 120)] },
      ]),
    );
    expect(e).toMatchObject({ endAt: T('2026-12-01T22:00Z'), openEnd: false });
    expect(eventSpan(e!)).toBe('22:00–24:00');
  });
  it('межа наявного графіка позначена', () => {
    const e = outageEvents(schedule([{ date: '2026-12-01', intervals: [out(0, 60), out(1320, 1440)] }]));
    expect(e.map((x) => x.openEnd)).toEqual([false, true]);
  });
  it('сусідні інтервали різного виду не зливаються', () => {
    const e = outageEvents(
      schedule([
        { date: '2026-12-01', intervals: [out(1320, 1440)] },
        { date: '2026-12-02', intervals: [maybe(0, 120)] },
      ]),
    );
    expect(e.map((x) => x.kind)).toEqual(['outage', 'possible']);
  });
  it('пропущена доба між днями не зливає події', () => {
    const e = outageEvents(
      schedule([
        { date: '2026-12-01', intervals: [out(1320, 1440)] },
        { date: '2026-12-03', intervals: [out(0, 120)] },
      ]),
    );
    expect(e).toHaveLength(2);
    expect(e[1]!.startAt).toBe(T('2026-12-02T22:00Z'));
  });
  it('ціла доба й перехід через межу року', () => {
    const [e] = outageEvents(
      schedule([
        { date: '2026-12-31', intervals: [out(0, 1440)] },
        { date: '2027-01-01', intervals: [out(0, 60)] },
      ]),
    );
    expect(e).toMatchObject({ startAt: T('2026-12-30T22:00Z'), endAt: T('2026-12-31T23:00Z') });
  });
  it('осіння ніч має 25 годин: подія через переведення довша на годину', () => {
    const [e] = outageEvents(schedule([{ date: '2026-10-25', intervals: [out(120, 300)] }]));
    expect(e!.endAt - e!.startAt).toBe(4 * 3_600_000);
  });
  it('подія, що вся припала на неіснуючу годину, зникає', () => {
    expect(outageEvents(schedule([{ date: '2027-03-28', intervals: [out(180, 240)] }]))).toEqual([]);
  });
  it('порожній графік', () => {
    expect(outageEvents(schedule([]))).toEqual([]);
  });
});

describe('файл .ics', () => {
  const s = schedule([
    { date: '2026-12-01', intervals: [out(480, 660), out(1320, 1440)] },
    { date: '2026-12-02', intervals: [out(0, 120), maybe(960, 1080)] },
  ]);
  const { text, events } = ics(s, '2026-12-01T18:45Z');

  it('минулі події відкинуто, час київський, через північ одна подія', () => {
    expect(events).toHaveLength(2);
    expect(all(text, 'DTSTART;TZID=Europe/Kyiv')).toEqual(['20261201T220000', '20261202T160000']);
    expect(all(text, 'DTEND;TZID=Europe/Kyiv')).toEqual(['20261202T020000', '20261202T180000']);
  });
  it('подія, що триває, лишається', () => {
    expect(ics(s, '2026-12-01T06:30Z').events).toHaveLength(3);
    // [from; to): о 11:00 за Києвом відключення вже скінчилося.
    expect(ics(s, '2026-12-01T09:00Z').events).toHaveLength(2);
  });
  it('кожна подія має нагадування за 30 хв і позначку', () => {
    expect(all(text, 'TRIGGER')).toEqual(['-PT30M', '-PT30M']);
    const titles = all(text, 'SUMMARY');
    expect(titles).toHaveLength(2);
    for (const t of titles) expect(t).toContain('за графіком\\, демо-дані');
    expect(all(text, 'STATUS')).toEqual(['CONFIRMED', 'TENTATIVE']);
    expect(all(text, 'X-WR-CALNAME')[0]).toContain('за графіком\\, демо-дані');
  });
  it('часовий пояс описано один раз', () => {
    expect(all(text, 'TZID')).toEqual(['Europe/Kyiv']);
    expect(lines(text).filter((l) => l === 'BEGIN:VTIMEZONE')).toHaveLength(1);
  });
  it('формат: CRLF, 75 байтів, цілі символи, екранування', () => {
    expect(text.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    expect(text.endsWith('END:VCALENDAR\r\n')).toBe(true);
    for (const l of text.split('\r\n')) expect(Buffer.byteLength(l)).toBeLessThanOrEqual(75);
    expect(text).not.toContain('\uFFFD');
    expect(all(text, 'DESCRIPTION').join()).toContain(String.raw`Тест\; вигадані\, \\ дані`);
    const open = lines(text).filter((l) => l.startsWith('BEGIN:'));
    const close = lines(text).filter((l) => l.startsWith('END:'));
    expect(open).toHaveLength(close.length);
  });
  it('UID сталий між завантаженнями й унікальний у файлі', () => {
    const again = ics(s, '2026-12-01T18:50Z').text;
    expect(all(again, 'UID')).toEqual(all(text, 'UID'));
    expect(new Set(all(text, 'UID')).size).toBe(2);
  });
  it('за переведення годинника у файлі немає неіснуючого часу', () => {
    const spring = schedule([{ date: '2027-03-28', intervals: [out(120, 210)] }]);
    expect(all(ics(spring, '2027-03-27T12:00Z').text, 'DTEND')).toEqual(['20270328T043000']);
  });
  it('усі черги демо-графіка раз на 9 діб упродовж року дають правильні події', () => {
    const p = new DemoOutageProvider();
    for (let d = 0; d < 366; d += 9) {
      const now = new Date(T('2026-01-01T10:00Z') + d * 86_400_000);
      for (const q of p.queues()) {
        const e = outageEvents(p.schedule(q, now)!);
        expect(e.length).toBeGreaterThan(0);
        for (const x of e) expect(x.endAt).toBeGreaterThan(x.startAt);
      }
    }
  });
});

describe('найближче сповіщення', () => {
  const e = outageEvents(
    schedule([
      { date: '2026-12-01', intervals: [maybe(600, 660), out(1320, 1440)] },
      { date: '2026-12-02', intervals: [out(10, 120), out(600, 780)] },
    ]),
  );
  const [night, early] = e.filter((x) => x.kind === 'outage');

  it('за 30 хв до початку; можливі відключення пропущено', () => {
    const n = nextReminder(e, T('2026-12-01T07:00Z'), [])!;
    expect(n.event).toBe(night);
    expect(n.at).toBe(T('2026-12-01T19:30Z'));
  });
  it('сповіщення за 30 хв може припасти на попередню добу', () => {
    const n = nextReminder(e, T('2026-12-01T20:30Z'), [])!;
    expect(n.event).toBe(early);
    expect(n.at).toBe(T('2026-12-01T21:40Z'));
  });
  it('запізнілий запуск: момент уже настав', () => {
    const now = T('2026-12-01T19:50Z');
    expect(nextReminder(e, now, [])!.at).toBe(now);
  });
  it('надіслане не повторюється, розпочате не сповіщається', () => {
    expect(nextReminder(e, T('2026-12-01T19:50Z'), [eventKey(night!)])!.event).toBe(early);
    expect(nextReminder(e, night!.startAt, [])!.event).toBe(early);
  });
  it('після останнього відключення сповіщень немає', () => {
    expect(nextReminder(e, T('2026-12-03T10:00Z'), [])).toBeNull();
  });
});
