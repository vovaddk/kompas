import type { OutageDay, OutageInterval } from '../../../server/src/contract.ts';
import { dayTitle, duration, hhmm } from '../core/time.ts';
import type { StripProps } from '../ui/PowerPanel.tsx';
import './day-scale.css';

type Kind = 'on' | OutageInterval['kind'];
type Seg = { from: number; to: number; kind: Kind };
const LABEL: Record<Kind, string> = { on: 'світло є', outage: 'без світла', possible: 'можливе відключення' };

/** Доба суцільно: між відключеннями за графіком є світло. */
function segments(intervals: OutageInterval[]): Seg[] {
  const out: Seg[] = [];
  let at = 0;
  for (const i of [...intervals].sort((a, b) => a.from - b.from)) {
    if (i.from > at) out.push({ from: at, to: i.from, kind: 'on' });
    out.push({ from: i.from, to: i.to, kind: i.kind });
    at = i.to;
  }
  if (at < 1440) out.push({ from: at, to: 1440, kind: 'on' });
  return out;
}
const spoken = (intervals: OutageInterval[]) =>
  `Шкала доби: ${
    intervals.length
      ? intervals.map((i) => `${hhmm(i.from)}–${hhmm(i.to)} ${LABEL[i.kind]}`).join('; ')
      : 'відключень не заплановано'
  }`;

/** Смуга доби: довжина дорівнює тривалості. Чорне: без світла, штрих: можливе, порожнє або бурштин: світло є. */
export function DayStrip({ intervals, minute }: StripProps) {
  return (
    <div class="strip" role="img" aria-label={spoken(intervals)}>
      <div class="strip-row">
        {segments(intervals).map((s, i) => (
          <i key={s.from} data-k={s.kind} style={{ flexGrow: s.to - s.from, '--i': i } as never} title={`${hhmm(s.from)}–${hhmm(s.to)}: ${LABEL[s.kind]}`}>
            {s.kind !== 'on' && <span>{hhmm(s.from)}<br />{hhmm(s.to)}</span>}
          </i>
        ))}
        {minute !== null && (
          <b class="strip-now" style={{ left: `${(minute / 1440) * 100}%` }}>
            <span class={minute < 100 ? 'l' : minute > 1340 ? 'r' : ''}>{hhmm(minute)}</span>
          </b>
        )}
      </div>
      <div class="strip-axis" aria-hidden="true">
        {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => <span key={h}>{String(h).padStart(2, '0')}<em>:00</em></span>)}
      </div>
    </div>
  );
}

export default function Days({ days, today, minute }: { days: OutageDay[]; today: string; minute: number }) {
  return (
    <div class="days">
      {days.map((d) => {
        const total = d.intervals.filter((i) => i.kind === 'outage').reduce((n, i) => n + i.to - i.from, 0);
        return (
          <div key={d.date} class="day">
            <div class="day-name">
              <h3>{d.date === today ? 'Сьогодні' : dayTitle(d.date)}</h3>
              <p class="small muted">{total ? `без світла ${duration(total)}` : 'без планових відключень'}</p>
            </div>
            <DayStrip intervals={d.intervals} minute={d.date === today ? minute : null} />
            <p class="small day-text">
              {d.intervals.length
                ? d.intervals.map((i) => `${hhmm(i.from)}–${hhmm(i.to)}${i.kind === 'possible' ? ' (можливе)' : ''}`).join(', ')
                : 'Відключень не заплановано.'}
            </p>
          </div>
        );
      })}
      <p class="legend small">
        <span><i data-k="on" /> світло є</span>
        <span><i data-k="outage" /> без світла</span>
        <span><i data-k="possible" /> можливе відключення</span>
      </p>
    </div>
  );
}
