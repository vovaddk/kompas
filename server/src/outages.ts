import type { OutageInterval, OutageSchedule, OutageIncident } from './contract.ts';

/** Порт до джерела графіків. Справжні джерела підключаються новою реалізацією. */
export interface OutageProvider {
  queues(): string[];
  schedule(queue: string, now: Date): OutageSchedule | null;
}

const TZ = 'Europe/Kyiv';
export const QUEUES = [
  '1.1',
  '1.2',
  '2.1',
  '2.2',
  '3.1',
  '3.2',
  '4.1',
  '4.2',
  '5.1',
  '5.2',
  '6.1',
  '6.2',
];

/** Дата й хвилина доби за київським часом, незалежно від часового поясу сервера. */
export function kyivClock(at: Date): { date: string; minute: number } {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return {
    date: `${g('year')}-${g('month')}-${g('day')}`,
    minute: Number(g('hour')) * 60 + Number(g('minute')),
  };
}

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const dayIndex = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);

/**
 * Демо-графік детермінований: однакова черга й дата завжди дають однаковий результат,
 * тому експерименти відтворювані. Це не реальний графік жодного оператора.
 */
export class DemoOutageProvider implements OutageProvider {
  queues() {
    return QUEUES;
  }

  intervals(queue: string, date: string): OutageInterval[] {
    const q = QUEUES.indexOf(queue);
    const start = (q * 2 + dayIndex(date) * 3) % 12;
    const out: OutageInterval[] = [];
    const push = (h: number, len: number, kind: OutageInterval['kind']) => {
      if (h < 24) out.push({ from: h * 60, to: Math.min((h + len) * 60, 1440), kind });
    };
    push(start, 3, 'outage');
    push(start + 9, 3, 'outage');
    if ((q + dayIndex(date)) % 3 === 0) push(start + 5, 2, 'possible');
    if (start < 2) push(start + 18, 2, 'outage');
    return out.sort((a, b) => a.from - b.from);
  }

  schedule(queue: string, now: Date): OutageSchedule | null {
    if (!QUEUES.includes(queue)) return null;
    const { date } = kyivClock(now);
    // «Джерело» оновлюється раз на 30 хв: між оновленнями відповідь незмінна, тож ETag дає 304.
    const slot = Math.floor(now.getTime() / 1_800_000);
    const updated = new Date(slot * 1_800_000);
    const incidents: OutageIncident[] =
      QUEUES.indexOf(queue) % 4 === 0
        ? [
            {
              id: `inc-${queue}-${date}`,
              title: 'Пошкодження лінії, бригада на місці',
              settlement: 'Львів, вул. Нагірна та сусідні квартали',
              startedAt: new Date(updated.getTime() - 5_400_000).toISOString(),
              restoreEta:
                slot % 4 === 3 ? null : new Date(updated.getTime() + 7_200_000).toISOString(),
            },
          ]
        : [];
    return {
      demo: true,
      source: 'DemoOutageProvider (вигадані дані)',
      updatedAt: updated.toISOString(),
      queue,
      days: Array.from({ length: 3 }, (_, i) => {
        const d = addDays(date, i);
        return { date: d, intervals: this.intervals(queue, d) };
      }),
      incidents,
    };
  }
}
