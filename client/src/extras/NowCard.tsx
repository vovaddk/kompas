import type { ComponentChildren } from 'preact';
import type { OutageSchedule } from '../../../server/src/contract.ts';
import { answer, Count } from '../ui/PowerPanel.tsx';
import { useTick } from '../ui/parts.tsx';

/** Картка стану на мапі: той самий плакат у малому розмірі. */
export function NowCard({ schedule, follow, foot }: { schedule: OutageSchedule | null; follow?: boolean; foot?: ComponentChildren }) {
  useTick(30_000);
  const a = answer(schedule);
  if (!a) return follow ? null : <div class="now-c" data-state="none"><strong>Графіка немає</strong><span class="small">Збережені дані застаріли. Оновіть їх, коли з’явиться зв’язок.</span>{foot}</div>;
  let at = 0;
  const segs: { w: number; k: string }[] = [];
  for (const i of a.intervals) {
    if (i.from > at) segs.push({ w: i.from - at, k: 'on' });
    segs.push({ w: i.to - i.from, k: i.kind });
    at = i.to;
  }
  if (at < 1440) segs.push({ w: 1440 - at, k: 'on' });
  return (
    // На головній картка повторює плакат, який уже прочитано.
    <div class={`now-c${follow ? ' follow' : ''}`} data-state={a.state} aria-hidden={follow ? 'true' : undefined}>
      <strong>{a.title}</strong>
      {a.min !== null && <span class="n"><Count min={a.min} /></span>}
      <span class="small">{a.min === null ? 'за графіком' : `${a.lead} ${a.when}, за графіком`}</span>
      <div class="now-bar" aria-hidden="true">
        {segs.map((x, i) => <i key={i} data-k={x.k} style={{ flexGrow: x.w }} />)}
        <b style={{ left: `${a.minute / 14.4}%` }} />
      </div>
      <div class="now-hr" aria-hidden="true">{['00', '06', '12', '18', '24'].map((h) => <span key={h}>{h}</span>)}</div>
      {foot}
    </div>
  );
}
