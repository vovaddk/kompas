import type { ComponentChildren } from 'preact';
import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import type { LatLng, OutageSchedule, Point, PointService, PointsPage, PointType } from '../../../server/src/contract.ts';
import { OPEN_CITIES } from '../core/cities.ts';
import { POINT_TYPE, SERVICE } from '../core/content.ts';
import { fromHere, isWhole, setUrl, type SetId } from '../core/directory.ts';
import { useExtra } from '../core/extras.ts';
import { openLabel, openState } from '../core/hours.ts';
import { config } from '../core/params.ts';
import { keepDirectory } from '../core/pwa.ts';
import { allows, runtime } from '../core/runtime.ts';
import { settings } from '../core/settings.ts';
import { useStore } from '../core/store.ts';
import { kyivNow } from '../core/time.ts';
import { useData } from '../core/use-data.ts';
import { Distance } from './Distance.tsx';
import { POINT_ICON } from './glyphs.ts';
import { MapHold, useKept, useMapSlot } from './hold.tsx';
import { Icon } from './icons.tsx';
import { OnDevice } from './OnDevice.tsx';
import { AddressPicker, Disabled, LoadError, Note, Prov, Skeleton, useTick } from './parts.tsx';

const PAGE = 12;
/** Мапі вистачає найближчих: решта лишається у списку. */
const PINS = 60;

type Props = { set: SetId; title: string; lead: string; types: readonly PointType[]; services: PointService[]; top?: ComponentChildren };

export function PointsView(p: Props) {
  const r = useStore(runtime);
  const s = useStore(settings);
  const [type, setType] = useState<PointType | 'all'>(() => {
    const asked = new URLSearchParams(location.search).get('typ');
    return p.types.find((t) => t === asked) ?? 'all';
  });
  const [service, setService] = useState<PointService | null>(null);
  const [open24, setOpen24] = useState(false);
  const [openNow, setOpenNow] = useState(false);
  const [geo, setGeo] = useState<LatLng | null>(null);
  const [geoState, setGeoState] = useState<'idle' | 'asking' | 'denied'>('idle');
  const [shown, setShown] = useState(PAGE);
  const [picking, setPicking] = useState(false);
  const map = useExtra('map-js');
  const full = r.mode === 'full';
  const rich = r.mode !== 'offline' && allows(r, 'map-js');
  const near = geo ?? s.address;
  const slot = useMapSlot(rich ? map.status : 'off');
  const hasMap = slot.show;
  const [active, setActive] = useState<string | null>(null);
  // Де шукати: біля адреси, уся Україна (як на «Карті») або одне з відкритих міст.
  const [where, setWhere] = useState<'near' | 'ua' | string>('near');
  const [closed, setClosed] = useState<string | null>(null);
  const scope = where === 'near' && !near ? 'ua' : where;
  const town = scope !== 'near' && scope !== 'ua' ? OPEN_CITIES.find((c) => c.name === scope) : undefined;
  const go = (next: string) => {
    setWhere(next);
    setShown(PAGE);
    setActive(null);
    setClosed(null);
  };

  const locate = () => {
    if (!('geolocation' in navigator)) return setGeoState('denied');
    setGeoState('asking');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        // Округлення до ~100 м: точнішої позиції для сортування не потрібно.
        setGeo({ lat: Math.round(pos.coords.latitude * 1000) / 1000, lng: Math.round(pos.coords.longitude * 1000) / 1000 });
        setGeoState('idle');
        setWhere('near');
      },
      () => setGeoState('denied'),
      // У полегшених режимах достатньо грубої позиції без GPS.
      { enableHighAccuracy: full, maximumAge: full ? 60_000 : 600_000, timeout: 15_000 },
    );
  };
  // Автовизначення в повному режимі лише тоді, коли дозвіл уже надано: без запиту браузера посеред сторінки.
  useEffect(() => {
    if (!full || config === 'lite-cache' || s.address || geo) return;
    void navigator.permissions
      ?.query({ name: 'geolocation' })
      .then((p) => p.state === 'granted' && locate())
      .catch(() => undefined);
  }, [full]);

  // Один запит на весь набір: тип, «цілодобово» й відстань рахує пристрій, тому все працює й без зв'язку.
  const url = setUrl(p.set);
  const d = useData<PointsPage>(url);
  useEffect(() => keepDirectory(), []);
  const kept = useKept(p.set, d);
  const data = kept.data;
  const list = useMemo(
    () => fromHere(data?.items ?? [], near, { types: type === 'all' ? p.types : [type], open24, at: kyivNow().minute }),
    // Порядок відчинених оновлюється разом із годинником кожні пів години.
    [data, near?.lat, near?.lng, type, open24, Math.floor(kyivNow().minute / 30)],
  );
  const fits = useMemo(() => list.filter((x) => !service || x.services?.includes(service)), [list, service]);
  useTick(30_000);
  const { minute } = kyivNow();
  // Доки людина в списку або відкрила маршрут, рядок не зникає з-під неї: міняється лише підпис.
  const filterAt = useRef(minute);
  if (!document.querySelector('.lst :focus, .lst [aria-expanded="true"]')) filterAt.current = minute;
  const state = (x: Partial<Point>) => openState(x.hours, x.is24x7, filterAt.current);
  // Ключ зі списку, а не з хвилини: масив міняється лише тоді, коли хтось справді відчинився чи зачинився.
  const openIds = openNow ? fits.filter((x) => state(x)?.open).map((x) => x.id).join() : null;
  const items = useMemo(
    () => (openIds === null ? fits : fits.filter((x) => openIds.split(',').includes(x.id ?? ''))).filter((x) => !town || x.settlement === town.name),
    [fits, openIds, town?.name],
  );
  // Сталий масив: інакше мапа перемальовувалася б від кожного наведення.
  const pins = useMemo(() => items.slice(0, PINS), [items]);
  const unknown = openNow ? fits.filter((x) => !state(x)).length : 0;

  // Картка стану лежить на мапі разом із нею: поза повним режимом графік тут не запитується. Екстрені номери важливіші за неї.
  const card = hasMap && full && rich && !!s.queue && !p.top;
  const outage = useData<OutageSchedule>(card ? `/api/outages?queue=${encodeURIComponent(s.queue!)}` : null, { poll: true });
  const now = useKept(`${s.queue}`, outage);
  const pick = items.some((x) => x.id === active) ? active : near && hasMap && scope === 'near' ? (items[0]?.id ?? null) : null;
  // Точка, вибрана на мапі, мусить бути й у списку.
  const pickOnMap = (id: string) => {
    setActive(id);
    setShown((n) => Math.max(n, items.findIndex((x) => x.id === id) + 1));
    // На телефоні рядок із годинами й телефоном лежить далеко під мапою: ведемо до нього.
    if (!matchMedia('(min-width: 75rem)').matches)
      requestAnimationFrame(() =>
        document.querySelector('.lst > li.on')?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }),
      );
  };

  return (
    <div class={`stage ${hasMap ? 'has-map' : 'flat'}${slot.pending ? ' pending' : ''}`}>
      {hasMap && (
        <div class="map-slot">
          {map.status === 'ready' && rich ? (
            scope === 'near' ? (
              <map.mod.default points={pins} center={near} height="var(--map-h)" label="Мапа пунктів" active={pick} onPick={pickOnMap} />
            ) : town ? (
              <map.mod.default key={town.id} points={pins} region focus={town} height="var(--map-h)" label={`Мапа пунктів, ${town.name}`} active={pick} onPick={pickOnMap} />
            ) : (
              <map.mod.UkraineMap height="var(--map-h)" onCity={(id) => go(OPEN_CITIES.find((c) => c.id === id)!.name)} onClosed={setClosed} />
            )
          ) : (
            <MapHold status={rich ? map.status : 'off'} offline={r.mode === 'offline'} />
          )}
        </div>
      )}
      <div class="stage-over">
        <div class="stage-top">
          <div class="fcard srch">
            <Icon name="pin" />
            <span>{geo ? 'Ваше місце (до 100 м)' : s.address ? s.address.label : 'Адресу не обрано'}</span>
            <button class="btn quiet" type="button" onClick={() => setPicking(!picking)} aria-expanded={picking} aria-label={s.address ? 'Змінити адресу' : 'Обрати адресу'}>
              {s.address ? 'Змінити' : 'Обрати'}
            </button>
          </div>
          <div class="pills" role="group" aria-label="Тип пункту">
            {(['all', ...p.types] as const).map((t) => (
              <button key={t} class="pill-b" type="button" aria-pressed={type === t} onClick={() => { setType(t); setShown(PAGE); setActive(null); }}>
                {t !== 'all' && <Icon name={POINT_ICON[t]} />}
                {t === 'all' ? 'Усі' : POINT_TYPE[t]}
              </button>
            ))}
          </div>
        </div>
        <div class="stage-left">
          {picking && (
            <section class="fcard panel" aria-label="Вибір адреси">
              <AddressPicker onDone={() => { setPicking(false); setGeo(null); go('near'); }} />
            </section>
          )}
          {card &&
            (map.status === 'ready' && now.data ? (
              <map.mod.NowCard schedule={now.data} foot={<Prov data={now.data} fetchedAt={now.fetchedAt} fromCache={now.fromCache} />} />
            ) : outage.error && !now.data ? (
              <div class="fcard now-fail"><LoadError error="Графік світла завантажити не вдалося." hasData={false} onRetry={outage.reload} /></div>
            ) : (
              <div class="fcard now-hold" aria-hidden="true" />
            ))}
          <section class="fcard results">
            <h1 tabIndex={-1}>{p.title}</h1>
            <p class="muted">{p.lead}</p>
            {p.top}
            <search class="filters">
              {p.services.length > 0 && (
                <div class="chips" role="group" aria-label="Що є в пункті">
                  {p.services.map((x) => (
                    <button key={x} class="chip" type="button" aria-pressed={service === x} onClick={() => setService(service === x ? null : x)}>
                      {SERVICE[x]}
                    </button>
                  ))}
                </div>
              )}
              <div class="row between">
                <label class="check">
                  <input type="checkbox" checked={openNow} onChange={(e) => { filterAt.current = kyivNow().minute; setOpenNow(e.currentTarget.checked); setShown(PAGE); setActive(null); }} /> Працює зараз
                </label>
                <label class="check">
                  <input type="checkbox" checked={open24} onChange={(e) => setOpen24(e.currentTarget.checked)} /> Лише цілодобові
                </label>
                <button class="btn quiet" type="button" disabled={geoState === 'asking'} onClick={locate}>
                  <Icon name="locate" /> {geoState === 'asking' ? 'Визначаємо…' : 'Моє місце'}
                </button>
              </div>
              <div class="field town">
                <label for="pts-where">Де шукати</label>
                <select id="pts-where" class="input" value={scope} onChange={(e) => go(e.currentTarget.value)}>
                  {near && <option value="near">Біля {geo ? 'вашого місця' : 'вашої адреси'}</option>}
                  <option value="ua">Уся Україна</option>
                  {OPEN_CITIES.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
                </select>
              </div>
              <p class="small muted" role="status">
                {closed ? <><b>{closed}</b> ще не відкрито: для цього міста немає вулиць і демо-пунктів.</> : openNow && data && `Працює зараз: ${items.length}.${unknown ? ` З невідомими годинами сховано: ${unknown}.` : ''}`}
              </p>
            </search>
            {type === 'shelter' && <Note kind="info" icon="shield">«Компас» не оголошує тривог: слухайте сирену й офіційні канали. Укриття тут вигадані.</Note>}
            {!near && <p class="small muted">Щоб упорядкувати за відстанню, оберіть адресу або визначте місце.</p>}
            {geoState === 'denied' && <Note kind="off" icon="locate">Місце визначити не вдалося. Оберіть адресу: це працює і без геолокації.</Note>}
            <LoadError error={d.error} hasData={!!data} onRetry={d.reload} />
            {slot.note}
            {!hasMap && <Disabled id="map-js" what="Мапа" offline={data ? 'Мапа недоступна без зв’язку, список нижче працює.' : 'Мапа недоступна без зв’язку.'} />}
            {data ? (
              items.length ? (
                <>
                  <ul class="lst">
                    {items.slice(0, shown).map((x) => <PointRow key={x.id} x={x} minute={minute} single={type !== 'all'} from={near} on={hasMap && x.id === pick} onActive={hasMap ? setActive : undefined} />)}
                  </ul>
                  {items.length > shown && (
                    <p><button class="btn" type="button" onClick={() => setShown(shown + PAGE)}>Показати ще {Math.min(PAGE, items.length - shown)}</button></p>
                  )}
                </>
              ) : (
                <div class="empty">
                  <b>За цими умовами пунктів немає.</b>
                  <p>Приберіть частину умов або оберіть інший тип.</p>
                  <button class="btn" type="button" onClick={() => { setType('all'); setService(null); setOpen24(false); setOpenNow(false); }}>Скинути фільтри</button>
                </div>
              )
            ) : (
              d.loading ? <div class="wait"><Skeleton lines={10} /></div> : <p class="muted">Переліку на пристрої ще немає. Він збережеться після першого вдалого завантаження.</p>
            )}
            {data && <OnDevice url={url} fetchedAt={kept.fetchedAt} count={data.items.length} whole={isWhole(data)} />}
            <Prov data={kept.data} fetchedAt={kept.fetchedAt} fromCache={kept.fromCache} />
          </section>
        </div>
        <aside class="fcard stage-right">
          <h2>Потрібно повідомити?</h2>
          <p>Звернення можна заповнити без зв’язку: воно піде, щойно сервер відповість.</p>
          <a class="mbtn" href="/zvernennia/nove"><Icon name="doc" /> Подати звернення</a>
          <a class="mbtn o" href="/dopomoha?novyi=1"><Icon name="hands" /> Попросити про допомогу</a>
        </aside>
      </div>
    </div>
  );
}

// geo: розуміє лише Android. Деінде посилання веде на Google Maps.
const GEO = /Android/i.test(navigator.userAgent);
/** Без координат лишається пошук за адресою. */
function routeHref(x: Partial<Point>): string {
  const ll = x.lat !== undefined && x.lng !== undefined ? `${x.lat},${x.lng}` : null;
  const to = encodeURIComponent(ll ?? `${x.settlement}, ${x.address}`);
  if (!GEO) return `https://www.google.com/maps/dir/?api=1&destination=${to}`;
  return ll ? `geo:${ll}?q=${ll}(${encodeURIComponent('Компас: вигаданий пункт')})` : `geo:0,0?q=${to}`;
}

type RowProps = { x: Partial<Point>; minute: number; single: boolean; from?: LatLng | null; on: boolean; onActive?: (id: string) => void };
function PointRow({ x, minute, single, from, on, onActive }: RowProps) {
  const [route, setRoute] = useState(false);
  const id = useId();
  // «Вода» не повторюється у переліку послуг пункту води.
  const extra = x.services?.map((s) => SERVICE[s]).filter((t) => t !== (x.type && POINT_TYPE[x.type].toLowerCase())).join(', ');
  const state = openState(x.hours, x.is24x7, minute);
  return (
    <li class={on ? 'on' : ''} onPointerEnter={onActive && (() => x.id && onActive(x.id))}>
      <span class="gl"><Icon name={x.type ? POINT_ICON[x.type] : 'pin'} /></span>
      <div>
        <b>{x.name}</b>
        <span class="muted">{x.settlement}, {x.address}</span>
        <span class="tags">
          {!single && x.type && <span>{POINT_TYPE[x.type]}</span>}
          {state && <span class={state.open ? 'open' : ''}>{openLabel(state)}</span>}
          {!(state?.open && state.until === null) && x.hours && <span>{x.hours}</span>}
          {extra ? <span>{extra}</span> : null}
        </span>
        {x.note && <span class="muted">{x.note}</span>}
      </div>
      <Distance km={x.distanceKm} from={from} to={x} />
      <div class="acts">
        {x.phone && (
          <a class="call" href={`tel:${x.phone.replace(/\s/g, '')}`}>
            <Icon name="phone" /> <span class="num">{x.phone}</span>
          </a>
        )}
        <button class="call" type="button" aria-expanded={route} aria-controls={id} onClick={() => setRoute(!route)}>
          <Icon name="arrow" /> Маршрут<span class="vh">: {x.name}</span>
        </button>
        <div class="route" id={id} hidden={!route}>
          <p><b>Пункт вигаданий.</b> Насправді за цим місцем його немає, не їдьте туди по допомогу.</p>
          {x.lat === undefined && <p class="muted">Координат у цьому режимі немає: мапа шукатиме адресу, для цього потрібен зв’язок, і може показати інше місце з такою назвою.</p>}
          <p class="muted">{GEO ? 'Місце пункту отримає застосунок мап на телефоні.' : 'Місце пункту отримає Google, вашої адреси в посиланні немає. Без зв’язку сторінка не відкриється.'}</p>
          {/* Посилання є лише після натискання. */}
          {route && <a class="btn" href={routeHref(x)} target={GEO ? undefined : '_blank'} rel="noopener noreferrer">{GEO ? 'Відкрити в мапах' : 'Відкрити в Google Maps'}</a>}
        </div>
      </div>
    </li>
  );
}
