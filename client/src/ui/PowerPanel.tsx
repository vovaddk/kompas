import type { ComponentChildren, ComponentType } from 'preact';
import type { OutageInterval, OutageSchedule } from '../../../server/src/contract.ts';
import { powerNow } from '../core/outage.ts';
import { TTL_MS } from '../adaptive/config.ts';
import { asOf, dayTitle, duration, hhmm, kyivNow } from '../core/time.ts';
import { useTick } from './parts.tsx';
import { useField, type PowerState } from './use-field.ts';

export type StripProps = { intervals: OutageInterval[]; minute: number | null };
/** «4 год 25 хв»: число велике, одиниця мала, текст той самий. */
export const Count = ({ min }: { min: number }) => <>{duration(min).split(/(\s(?:год|хв))/).map((x, i) => (i % 2 ? <small key={i}>{x}</small> : x))}</>;

export type Answer = {
  state: 'on' | 'off' | 'maybe';
  title: string;
  lead: string;
  when: string;
  min: number | null;
  then: string | null;
  intervals: OutageInterval[];
  minute: number;
};

/** Усе, що кажуть плакат і картка на мапі: обидва беруть відповідь звідси. */
export function answer(schedule: OutageSchedule | null): Answer | null {
  if (!schedule) return null;
  const { date, minute } = kyivNow();
  const p = powerNow(schedule);
  const i = schedule.days.findIndex((d) => d.date === date);
  const today = schedule.days[i];
  if (!p || !today) return null;
  // Наступна зміна може бути й лише можливим відключенням: називаємо її так, як вона є.
  const coming = schedule.days[p.changeTomorrow ? i + 1 : i]?.intervals.find((x) => x.from === p.changeAt)?.kind;
  const lead =
    p.state === 'off'
      ? 'Світло має з’явитися'
      : p.state === 'maybe'
        ? coming === 'outage' ? 'Відключення' : 'Можливе відключення мине'
        : coming === 'possible' ? 'Можливе відключення' : 'Наступне відключення';
  const next = p.next && (p.state !== 'on' || coming === 'possible') ? p.next : null;
  const day = !next || next.day === date ? '' : next.day === schedule.days[i + 1]?.date ? 'завтра ' : `${dayTitle(next.day).toLowerCase()}, `;
  return {
    state: p.state,
    title: p.state === 'on' ? 'Світло є' : p.state === 'off' ? 'Світла немає' : 'Можливе відключення',
    lead,
    when: p.changeAt === null ? '' : `${p.changeTomorrow ? 'завтра о' : 'о'} ${hhmm(p.changeAt)}`,
    min: p.changeIn,
    then: next ? `Далі відключення ${day}о ${hhmm(next.interval.from)}.` : null,
    intervals: today.intervals,
    minute,
  };
}

type Props = {
  schedule: OutageSchedule | null;
  loading?: boolean;
  strip?: ComponentType<StripProps> | null;
  /** Що стоїть на місці смуги доби, коли режим її не дозволяє. */
  noStrip?: ComponentChildren;
  /** Показати інтервали сьогодні словами (завжди, коли смуги немає). */
  list?: boolean;
  /** Рядок над заголовком; якщо його немає, заголовком сторінки є сам стан. */
  head?: ComponentChildren;
  /** Вибір адреси: над заголовком, коли її змінюють, і під ним, коли обирають уперше. */
  before?: ComponentChildren;
  after?: ComponentChildren;
  /** Джерело й час даних. */
  foot?: ComponentChildren;
  children?: ComponentChildren;
  /** Коли графік отримано. Копія, старша за TTL, позначається одразу біля відповіді, а не дрібним рядком унизу. */
  fetchedAt?: number | null;
  /** Заголовок і текст, коли графіка немає й він не завантажується. */
  fallback?: { title: string; text: string };
};

/** Зорі сталі: обчислюються один раз за формулою, а не випадково при кожному малюванні. */
const STARS = Array.from({ length: 110 }, (_, i) => {
  const q = (n: number) => {
    const t = Math.sin((i + 1) * n) * 43758.5453;
    return t - Math.floor(t);
  };
  return { x: Math.round(q(12.9898) * 1440), y: Math.round(q(78.233) * 560), r: 0.6 + q(3.7) * 1.1, o: 0.3 + q(5.1) * 0.6 };
});

/**
 * Небо за вікном: сонце вдень, низьке сонце в сутінках, місяць і зорі вночі, пагорби внизу. Лише прикраса.
 * Світило — окремий квадрат біля верхнього краю: сяйво гасне до нуля на межі квадрата й не обрізається прямою лінією.
 */
function SkyArt({ state }: { state: PowerState }) {
  const night = state === 'off';
  const disk = state === 'on' ? 30 : state === 'maybe' ? 26 : night ? 22 : 0;
  return (
    <>
      <svg class="sky-art" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMax slice" aria-hidden="true" focusable="false">
        {night && STARS.map((x, i) => <circle key={i} cx={x.x} cy={x.y} r={x.r.toFixed(2)} fill="#fff" opacity={x.o.toFixed(2)} />)}
        <path class="h1" d="M0 690C200 640 330 700 520 668S840 610 1040 650s280 40 400 0V900H0z" />
        <path class="h2" d="M0 760c160-40 300 20 470-6s270-80 450-40 340 60 520 10v180H0z" />
        <path class="h3" d="M0 830c220-50 380 10 610-14s420-60 830 0v90H0z" />
      </svg>
      {disk > 0 && (
        <svg class="sky-orb" data-k={state} viewBox="-100 -100 200 200" aria-hidden="true" focusable="false">
          <defs>
            <radialGradient id="sky-glow">
              <stop offset="0" stop-color={night ? '#e8eeff' : '#fffbe8'} />
              <stop offset="0.3" stop-color={night ? '#b9c8f5' : '#ffe9a8'} stop-opacity={night ? 0.4 : 0.85} />
              <stop offset="1" stop-color={night ? '#8ea6ea' : '#ffe9a8'} stop-opacity="0" />
            </radialGradient>
          </defs>
          <circle r="100" fill="url(#sky-glow)" />
          <circle r={disk} fill={night ? '#edf1ff' : state === 'maybe' ? '#ffe2b0' : '#fffdf4'} />
        </svg>
      )}
    </>
  );
}

/**
 * Небо («Атмосфера»): колір і світло неба кажуть стан ще до читання, шапка застосунку підхоплює верхній колір.
 * Каркас один для всіх станів: заголовок не перемонтовується, місце під відповідь і смугу доби зарезервоване.
 */
export function PowerPanel({ schedule, loading, strip: Strip, noStrip, list, head, before, after, foot, children, fallback, fetchedAt }: Props) {
  useTick(30_000);
  const a = answer(schedule);
  const state: PowerState = a?.state ?? (loading ? 'wait' : 'none');
  useField(state);
  const H = head ? 'h2' : 'h1';
  const pick = !a && !loading && !schedule;
  const title = a ? a.title : loading ? 'Світло…' : schedule ? 'Графіка немає' : (fallback?.title ?? '');
  // Формула (24): поза TTL копія вже не вважається актуальною, хоч і показується.
  const stale = !!a && !!fetchedAt && Date.now() - fetchedAt > TTL_MS.outages;
  const kind = a?.state === 'off' ? 'two' : a?.state === 'maybe' || (schedule && !a) ? 'long' : pick ? 'pick' : '';
  return (
    <div class="power sky" data-state={state} data-stale={stale ? '' : undefined} aria-busy={loading && !a ? 'true' : undefined}>
      <SkyArt state={state} />
      {head}
      {before}
      <H class={`power-title ${kind}`} tabIndex={head ? undefined : -1}>
        {a?.state === 'off' ? <>Світла<br />{' '}немає</> : title}
      </H>
      {stale && <p class="power-age">За копією від {asOf(fetchedAt!)}: графік міг змінитися.</p>}
      <div class="cnt">
        {a && a.min !== null ? (
          <>
            <p class="cnt-lead">
              <span>{a.lead}</span> <span>{a.when}, за графіком</span>
            </p>
            <p class="cnt-n">
              <span class="vh">Лишилося </span>
              <Count min={a.min} />
            </p>
          </>
        ) : (
          <p class="cnt-none">{a ? 'За графіком. До кінця наявного графіка змін немає.' : loading ? 'Дізнаємося графік вашої черги.' : schedule ? 'Збережені дані застаріли. Оновіть їх, коли з’явиться зв’язок.' : fallback?.text}</p>
        )}
        {children && <div class="cnt-go">{children}</div>}
      </div>
      {!a && loading && (list || !Strip) && <div class={list ? 'day-list' : 'day-list swap'} aria-hidden="true" />}
      {a && (list || !Strip) && (
        <div class={list ? 'day-list' : 'day-list swap'}>
          <p class="small">{a.intervals.length ? 'Сьогодні без світла' : 'Сьогодні планових відключень немає.'}</p>
          {a.intervals.length > 0 && (
            <ul class="slots">
              {a.intervals.map((x) => (
                <li key={x.from} class={x.to <= a.minute ? 'past' : x.from <= a.minute ? 'now' : ''}>
                  {hhmm(x.from)}–{hhmm(x.to)}
                  {x.kind === 'possible' && ' можливе'}
                  {x.to <= a.minute && <span class="vh">, минуло</span>}
                </li>
              ))}
            </ul>
          )}
          {a.then && <p class="small">{a.then}</p>}
        </div>
      )}
      {after}
      {Strip ? a ? <Strip intervals={a.intervals} minute={a.minute} /> : loading && <div class="strip-hold" aria-hidden="true" /> : (a || loading) && noStrip && <div class="strip-hold empty-bars">{noStrip}</div>}
      {foot && <div class="power-foot">{foot}</div>}
    </div>
  );
}
