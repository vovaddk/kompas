import { render } from 'preact';
import type { OutageDay, OutageInterval, OutageSchedule, Point, PointsPage } from '../../../server/src/contract.ts';
import { apiGet } from '../core/api.ts';
import { APP_NAME } from '../core/app-name.ts';
import { runtime } from '../core/runtime.ts';
import type { SavedAddress } from '../core/settings.ts';
import { dayTitle, duration, hhmm, kyivNow } from '../core/time.ts';
import './print.css';

type Place = Pick<Point, 'name' | 'settlement' | 'address' | 'hours' | 'distanceKm'>;
export type PosterData = { schedule: OutageSchedule; address: SavedAddress | null; fetchedAt: number | null };
type SheetProps = PosterData & { days: OutageDay[]; places: Place[] | null; at: number };

/** На папері дата завжди повна: «14:20» на стіні за день уже нічого не означає. */
const stamp = (ts: number) =>
  new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', dateStyle: 'long', timeStyle: 'short' }).format(ts);

const W = 190; // ширина смуги в міліметрах: А4 без полів по 10 мм
const x = (min: number) => (min / 1440) * W;
const KIND: Record<OutageInterval['kind'], string> = { outage: 'без світла', possible: 'можливе відключення' };

/** Штрих можливого відключення: окремі стовпчики, а не візерунок, щоб друкувалися чіткими лініями. */
function Bars({ from, to, h }: { from: number; to: number; h: number }) {
  const n = Math.max(1, Math.floor((to - from) / 2.4));
  return (
    <>
      <rect x={from} y={0} width={to - from} height={h} fill="#fff" stroke="#000" stroke-width={0.5} />
      {Array.from({ length: n }, (_, i) => <rect key={i} x={from + 0.75 + i * ((to - from) / n)} y={0} width={0.9} height={h} fill="#000" />)}
    </>
  );
}

/** Смуга доби в SVG: заливку фігур друкують завжди, а фони CSS браузер за замовчуванням пропускає. */
function Strip({ day, h }: { day: OutageDay; h: number }) {
  const label = day.intervals.map((i) => `${hhmm(i.from)}–${hhmm(i.to)} ${KIND[i.kind]}`).join('; ');
  return (
    <svg class="pp-strip" viewBox={`-0.5 -0.5 ${W + 1} ${h + 8}`} role="img" aria-label={`Смуга доби: ${label || 'відключень не заплановано'}`}>
      <rect x={0} y={0} width={W} height={h} fill="#fff" stroke="#000" stroke-width={0.5} />
      {day.intervals.map((i) =>
        i.kind === 'outage' ? (
          <rect key={i.from} x={x(i.from)} y={0} width={x(i.to) - x(i.from)} height={h} fill="#000" />
        ) : (
          <Bars key={i.from} from={x(i.from)} to={x(i.to)} h={h} />
        ),
      )}
      {Array.from({ length: 25 }, (_, t) => (
        <line key={t} x1={x(t * 60)} x2={x(t * 60)} y1={h} y2={h + (t % 3 ? 1.2 : 2.4)} stroke="#000" stroke-width={0.4} />
      ))}
      {[0, 3, 6, 9, 12, 15, 18, 21, 24].map((t) => (
        <text key={t} x={x(t * 60)} y={h + 6.8} font-size={4.2} font-weight={600} fill="#000" text-anchor={t === 0 ? 'start' : t === 24 ? 'end' : 'middle'}>
          {t}
        </text>
      ))}
    </svg>
  );
}

function Swatch({ kind }: { kind: 'on' | OutageInterval['kind'] }) {
  return (
    <svg viewBox="-0.5 -0.5 11 6" aria-hidden="true">
      {kind === 'possible' ? <Bars from={0} to={10} h={5} /> : <rect x={0} y={0} width={10} height={5} fill={kind === 'on' ? '#fff' : '#000'} stroke="#000" stroke-width={0.5} />}
    </svg>
  );
}

function Places({ places, address }: Pick<SheetProps, 'places' | 'address'>) {
  if (places?.length)
    return (
      <ol>
        {places.map((p) => (
          <li key={p.name}>
            <div>
              <b>{p.name}</b>
              <span>{p.settlement}, {p.address}</span>
            </div>
            <div class="pp-far">
              {p.distanceKm !== undefined && <b>{p.distanceKm < 0.05 ? 'поруч' : `${p.distanceKm.toLocaleString('uk')} км`}</b>}
              <span>{p.hours}</span>
            </div>
          </li>
        ))}
      </ol>
    );
  // Без адреси чи без відповіді сервера найближчих не вигадуємо: лишаємо рядки для ручки.
  return (
    <>
      <p>{address ? 'Перелік не завантажився. Впишіть пункти:' : 'Адресу не обрано. Впишіть пункти:'}</p>
      <ol class="pp-blank"><li /><li /><li /></ol>
    </>
  );
}

export function Sheet({ schedule, address, fetchedAt, days, places, at }: SheetProps) {
  // Що менше днів, то вища смуга: аркуш читають здалеку. Довгий графік ущільнюється, щоб лишитися на одній сторінці.
  const fit = days.length > 3 || days.some((x) => x.intervals.length > 5 && days.length > 1) ? 'many' : days.length === 1 ? 'one' : 'few';
  const h = { one: 58, few: 14, many: 6 }[fit];
  return (
    <article class="pp" data-fit={fit}>
      <header>
        <div class="pp-top">
          <b>{APP_NAME}</b>
          <b class="pp-demo">демо-дані</b>
        </div>
        <h1>Коли не буде світла</h1>
        <div class="pp-who">
          {address && <p>{address.label}</p>}
          <p class="pp-queue">{address ? 'черга' : 'Черга'} <b>{schedule.queue}</b></p>
        </div>
      </header>
      <section class="pp-days">
        {days.map((d) => {
          const total = d.intervals.filter((i) => i.kind === 'outage').reduce((n, i) => n + i.to - i.from, 0);
          return (
            <div class="pp-day" key={d.date}>
              <div class="pp-name">
                <h2>{dayTitle(d.date)}</h2>
                <p>{total ? `без світла ${duration(total)}` : 'без планових відключень'}</p>
              </div>
              <Strip day={d} h={h} />
              {d.intervals.length > 0 && (
                <ul>
                  {d.intervals.map((i) => (
                    <li key={i.from} data-k={i.kind}>{hhmm(i.from)}–{hhmm(i.to)}{i.kind === 'possible' && ' можливе'}</li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
        <p class="pp-legend">
          <span><Swatch kind="outage" /> без світла</span>
          <span><Swatch kind="possible" /> можливе відключення</span>
          <span><Swatch kind="on" /> світло є</span>
        </p>
      </section>
      <section class="pp-help">
        <div class="pp-112">
          <h2>Екстрена допомога</h2>
          <p>112</p>
        </div>
        <div class="pp-places">
          <h2>Найближчі пункти незламності</h2>
          <Places places={places} address={address} />
        </div>
      </section>
      <footer>
        <p><b>Складено {stamp(at)}.</b> {fetchedAt !== null && <>Графік отримано {stamp(fetchedAt)}. </>}Графік може змінитися. {!!places?.length && 'Відстань по прямій.'}</p>
        <p>Демо-дані: графік і пункти вигадані. Джерело: {schedule.source}.</p>
      </footer>
    </article>
  );
}

async function nearest(a: SavedAddress): Promise<Place[] | null> {
  // Координати не запитуються: на папері їх нема де показати.
  const q = new URLSearchParams({ type: 'resilience', limit: '3', near: `${a.lat},${a.lng}`, fields: 'name,settlement,address,hours,distanceKm' });
  try {
    const r = await apiGet<PointsPage>(`/api/points?${q}`, { policy: runtime.get().candidate.cache, timeoutMs: 8000, quiet: true });
    return r.data.items as Place[];
  } catch {
    return null;
  }
}

let clear: (() => void) | null = null;

/** Складає аркуш, відкриває друк і прибирає аркуш. Повертає, що варто сказати людині, або null. */
export async function printPoster(d: PosterData): Promise<string | null> {
  const at = Date.now();
  const { date } = kyivNow(at);
  const days = d.schedule.days.filter((x) => x.date >= date);
  if (!days.length) return 'Збережений графік застарів. Оновіть його, коли з’явиться зв’язок.';
  // Адреса іншої черги на аркуші ввела б сусідів в оману.
  const address = d.address?.queue === d.schedule.queue ? d.address : null;
  const places = address && (await nearest(address));

  clear?.();
  const host = document.createElement('div');
  host.className = 'pp-host';
  document.body.append(host);
  render(<Sheet {...d} address={address} days={days} places={places} at={at} />, host);
  document.documentElement.dataset.print = 'poster';
  const title = document.title;
  const sheetTitle = `Графік світла, черга ${d.schedule.queue}`;
  // Назва сторінки стає назвою файлу PDF.
  document.title = sheetTitle;
  const off = new AbortController();
  clear = () => {
    clear = null;
    off.abort();
    render(null, host);
    host.remove();
    delete document.documentElement.dataset.print;
    if (document.title === sheetTitle) document.title = title;
  };
  // Не кожен мобільний браузер надсилає afterprint: тоді аркуш прибирає перша дія на сторінці.
  for (const e of ['afterprint', 'pointerdown', 'keydown']) addEventListener(e, () => clear?.(), { signal: off.signal });
  window.print();

  if (!address) return 'На плакаті лишено рядки для пунктів: оберіть адресу, щоб вони з’явилися самі.';
  return places?.length ? null : 'Пункти не завантажилися, на плакаті лишено рядки, щоб їх вписати.';
}
