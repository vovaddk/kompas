import { kyivNow } from '../core/time.ts';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Bootstrap, OutageSchedule, PointsPage } from '../../../server/src/contract.ts';
import { HELP_CATEGORY } from '../core/content.ts';
import { bootstrapUrl, fromHere, outageUrl, setUrl } from '../core/directory.ts';
import { useExtra } from '../core/extras.ts';
import { keepDirectory } from '../core/pwa.ts';
import { allows, runtime } from '../core/runtime.ts';
import { settings } from '../core/settings.ts';
import { useStore } from '../core/store.ts';
import { useData } from '../core/use-data.ts';
import { Distance, side } from '../ui/Distance.tsx';
import { editAddress } from '../ui/edit-address.ts';
import { HELP_ICON, POINT_ICON } from '../ui/glyphs.ts';
import { MapHold, useKept, useMapSlot } from '../ui/hold.tsx';
import { Icon } from '../ui/icons.tsx';
import { AddressPicker, Disabled, LoadError, Prov, Skeleton } from '../ui/parts.tsx';
import { PowerPanel } from '../ui/PowerPanel.tsx';

const PATH = ['Збережено на пристрої', 'Очікує передавання', 'Надсилається', 'Прийнято сервером'];

export default function Home() {
  const s = useStore(settings);
  const mode = useStore(runtime, (r) => r.mode);
  // Мапі потрібен дозвіл режиму; дані для неї ті самі, що для списку.
  const rich = useStore(runtime, (r) => r.mode !== 'offline' && allows(r, 'map-js'));
  const editing = useStore(editAddress);
  // Спершу відповідь про світло, потім довідник: обидва записи в кеші однакові для всіх режимів.
  const d = useData<Bootstrap>(bootstrapUrl(s.queue), { poll: true });
  const kept = useKept(`${s.queue}`, d);
  const data = kept.data;
  // Чекаємо на зведення лише вперше: далі зміна адреси не має прибирати вже показаний довідник.
  const first = useRef(false);
  first.current ||= !(d.loading && !data);
  const dir = useData<PointsPage>(first.current ? setUrl('help') : null);
  // Зведення ще не збережене, а графік уже міг бути відкритий окремо.
  const alone = useData<OutageSchedule>(s.queue && d.error && !data ? outageUrl(s.queue) : null);
  const art = useExtra('home-extras');
  const map = useExtra('map-js');
  const slot = useMapSlot(rich ? map.status : 'off', false);
  const near = s.address;
  const points = useMemo(() => fromHere(dir.data?.items ?? [], near, { types: ['resilience'], at: kyivNow().minute }).slice(0, 12), [dir.data, near?.lat, near?.lng]);
  const shelter = useMemo(() => (near ? (fromHere(dir.data?.items ?? [], near, { types: ['shelter'], at: kyivNow().minute })[0] ?? null) : null), [dir.data, near?.lat, near?.lng]);
  const pointsWait = !dir.data && (dir.loading || !first.current);
  const outage = (s.queue && (data?.outage ?? alone.data)) || null;
  const from = data ? kept : alone;
  const stage = useRef<HTMLDivElement>(null);
  const call = useRef<HTMLElement>(null);
  const [active, setActive] = useState<string | null>(null);
  const showMap = slot.show && map.status !== 'failed' && rich;
  const pick = (points.some((p) => p.id === active) ? active : points[0]?.id) ?? null;
  useEffect(() => () => editAddress.set(false), []);
  useEffect(() => keepDirectory(), []);

  // Плакат, що пішов за верхній край, стискається в картку стану над мапою.
  useEffect(() => {
    const el = stage.current;
    if (!el || !showMap || mode !== 'full') return;
    const card = () => el.querySelector<HTMLElement>('.now-c');
    const check = () => {
      const c = card();
      if (c) el.style.setProperty('--now-h', `${c.offsetHeight}px`);
      const past = el.getBoundingClientRect().top < innerHeight * 0.35;
      const end = (call.current?.getBoundingClientRect().top ?? Infinity) < innerHeight * 0.5;
      el.classList.toggle('mini', past && !end && !!c);
    };
    check();
    addEventListener('scroll', check, { passive: true });
    addEventListener('resize', check);
    return () => {
      removeEventListener('scroll', check);
      removeEventListener('resize', check);
      el.classList.remove('mini');
    };
  }, [showMap, mode, map.status, !!outage]);

  const toNear = (e: Event) => {
    e.preventDefault();
    const calm = mode !== 'full' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const near = document.getElementById('near');
    near?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth' });
    near?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  };
  const prov = <Prov data={from.data} fetchedAt={from.fetchedAt} fromCache={from.fromCache} />;
  const shelterRow = shelter && (
    <a class="shelter" href="/punkty?typ=shelter">
      <Icon name={POINT_ICON.shelter} />
      <span>
        <b>Найближче укриття: {shelter.name}</b>
        <span class="muted">{shelter.settlement}, {shelter.address}</span>
      </span>
      <Distance km={shelter.distanceKm} from={near} to={shelter} />
    </a>
  );
  const title = s.address ? 'Пункти незламності поруч' : 'Пункти незламності';

  return (
    <div class="home">
      <PowerPanel
        schedule={outage}
        fetchedAt={from.fetchedAt}
        loading={!!s.queue && !outage && (d.loading || alone.loading)}
        strip={s.queue && art.status === 'ready' ? art.mod.DayStrip : null}
        noStrip={s.queue ? <Disabled id="home-extras" what="Смуга доби" /> : null}
        before={
          <>
            <LoadError error={d.error} hasData={!!from.data} onRetry={d.reload} />
            {editing && s.queue && (
              <section class="panel stack" aria-label="Вибір адреси">
                <AddressPicker focus={!!s.queue} onDone={() => editAddress.set(false)} />
                <p><button class="btn quiet" type="button" onClick={() => editAddress.set(false)}>Лишити як є</button></p>
              </section>
            )}
          </>
        }
        after={
          !s.queue && (
            <section class="panel stack" aria-label="Вибір адреси">
              <AddressPicker />
            </section>
          )
        }
        foot={prov}
        fallback={
          s.queue
            ? { title: 'Графіка немає', text: 'Графіка вашої черги на пристрої ще немає. Він з’явиться після першого вдалого завантаження.' }
            : { title: 'Чи є світло у вас', text: 'Оберіть адресу. Компас покаже графік, найближче тепло, воду й зарядку та передасть звернення навіть за слабкого зв’язку.' }
        }
      >
        {s.queue && (
          <>
            <a class="k" href="/svitlo">Увесь графік <Icon name="arrow" /></a>
            <a class="k o" href="#near" onClick={toNear}>Пункти поруч <Icon name="arrow" /></a>
            <a class="k o" href="/punkty?typ=shelter">Найближче укриття <Icon name="arrow" /></a>
          </>
        )}
      </PowerPanel>

      {showMap ? (
        <div class="stage home has-map" id="near" ref={stage}>
          <div class="map-slot">
            {map.status === 'ready' ? (
              <map.mod.default points={points} center={s.address} height="var(--map-h)" label="Мапа пунктів незламності" active={pick} onPick={setActive} />
            ) : (
              <MapHold status={map.status} offline={false} />
            )}
          </div>
          <div class="stage-over">
            <div class="stage-top">
              <div class="fcard srch">
                <Icon name="pin" />
                <span>{s.address ? s.address.label : 'Адресу не обрано'}</span>
              </div>
              <div class="pills">
                <a class="pill-b" href="/punkty"><Icon name="fire" /> Усі пункти</a>
                <a class="pill-b" href="/punkty?typ=shelter"><Icon name={POINT_ICON.shelter} /> Укриття</a>
                <a class="pill-b" href="/medytsyna"><Icon name="med" /> Медицина</a>
                <a class="pill-b" href="/dopomoha"><Icon name="hands" /> Допомога</a>
              </div>
            </div>
            <div class="stage-left">
              {map.status === 'ready' && mode === 'full' && <map.mod.NowCard schedule={outage} follow />}
              <section class="fcard results" aria-labelledby="near-t">
                <h2 id="near-t" tabIndex={-1}>{title}</h2>
                {dir.data ? (
                  <ul class="lst">
                    {points.slice(0, 4).map((p) => (
                      <li key={p.id} class={p.id === pick ? 'on' : ''} onPointerEnter={() => setActive(p.id ?? null)}>
                        <span class="gl"><Icon name={p.type ? POINT_ICON[p.type] : 'pin'} /></span>
                        <span>
                          <b>{p.name}</b>
                          <span class="muted">{p.address}, {p.hours}</span>
                        </span>
                        {p.distanceKm !== undefined && <span class="far"><span class="dist">{p.distanceKm.toLocaleString('uk')} км</span>{side(s.address, p)}</span>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  pointsWait && <div class="lst-wait"><Skeleton lines={7} /></div>
                )}
                {shelterRow}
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
      ) : (
        <section class="sec near" id="near" aria-labelledby="near-t">
          <div class="sec-head">
            <h2 id="near-t" tabIndex={-1}>Тепло, вода, зарядка</h2>
            <p class="muted">{title}</p>
            <a href="/punkty">Усі пункти</a>
          </div>
          <div class="stack">
            {dir.data ? (
              <ul class="pts">
                {points.slice(0, 4).map((p) => (
                  <li key={p.id}>
                    <span class="km">{p.distanceKm === undefined ? <Icon name={p.type ? POINT_ICON[p.type] : 'pin'} /> : <>{p.distanceKm.toLocaleString('uk')}<small>км</small></>}</span>
                    <span>
                      <b>{p.name}</b>
                      <span class="muted">{p.settlement}, {p.address}, {p.hours}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              pointsWait ? <div class="wait"><Skeleton lines={6} /></div> : <p class="muted">Переліку пунктів на пристрої ще немає. Він збережеться після першого вдалого завантаження.</p>
            )}
            {shelterRow}
            {slot.note ?? <Disabled id="map-js" what="Мапа" offline={dir.data ? 'Мапа недоступна без зв’язку, список працює.' : 'Мапа недоступна без зв’язку.'} />}
          </div>
        </section>
      )}

      <section class="sec">
        <div class="sec-head">
          <h2>Кому зараз потрібні ви</h2>
          <a href="/dopomoha">Усі запити</a>
        </div>
        {data ? (
          <ul class="asks">
            {data.help.slice(0, 3).map((h) => (
              <li key={h.id}>
                <Icon name={HELP_ICON[h.category]} />
                <b>{h.title}</b>
                <span class="muted">{h.settlement}, {HELP_CATEGORY[h.category].toLowerCase()}</span>
                {h.urgent && <span class="pill err">терміново</span>}
              </li>
            ))}
          </ul>
        ) : (
          d.loading && <div class="wait"><Skeleton lines={6} /></div>
        )}
      </section>

      <section class="bleed sky blue call-out" ref={call}>
        <h2>Нове звернення</h2>
        <div>
          <p class="lead">Опишіть проблему, навіть якщо зв’язку немає. Звернення зачекає на пристрої та піде, щойно сервер відповість.</p>
          <p class="cta">
            <a class="k" href="/zvernennia/nove">Подати звернення <Icon name="arrow" /></a>
            <a class="k o" href="/dopomoha?novyi=1">Попросити про допомогу <Icon name="arrow" /></a>
          </p>
          <ol class="steps across" aria-label="Шлях звернення">
            {PATH.map((t, i) => <li key={t}><span>{t}{i === 3 ? ' № …' : ''}</span></li>)}
          </ol>
        </div>
      </section>
    </div>
  );
}
