import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AppealInput, Bootstrap, LatLng, OutageSchedule, Point, PointsPage } from '../../../server/src/contract.ts';
import { apiGet } from '../core/api.ts';
import { on } from '../core/bus.ts';
import { APPEAL_CATEGORY, APPEAL_STATE, EMERGENCY, HOTLINE, OP_STATUS } from '../core/content.ts';
import { db, type LocalAppeal } from '../core/db.ts';
import { setUrl } from '../core/directory.ts';
import { caps } from '../core/params.ts';
import { km, kmText } from '../core/places.ts';
import { runtime } from '../core/runtime.ts';
import { settings } from '../core/settings.ts';
import { useStore } from '../core/store.ts';
import { outbox } from '../core/sync-runtime.ts';
import { asOf, kyivNow } from '../core/time.ts';
import { listOps } from '../sync/engine.ts';
import type { OpKind, OutboxOp } from '../sync/types.ts';
import { side } from '../ui/Distance.tsx';
import { answer } from '../ui/PowerPanel.tsx';
// Рядком, а не файлом: сторінка не має залежати від другого запиту, і стилі зникають разом із нею.
import css from './minimum.css?inline';

/** Аркуш через CSSOM, а не `<style>`: політика CSP `style-src 'self'` вбудовані стилі блокує. */
let sheet: CSSStyleSheet | null = null;
function useSheet() {
  useLayoutEffect(() => {
    if (!('adoptedStyleSheets' in document)) return;
    sheet ??= new CSSStyleSheet();
    sheet.replaceSync(css);
    const own = sheet;
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, own];
    return () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((x) => x !== own);
    };
  }, []);
}

/** Без near: перелік однаковий для всіх, тому його дозволено кешувати. Найближчі вибираються вже тут. */
const POINTS = '/api/points?type=resilience&limit=200&fields=id,name,settlement,address,hours,phone,lat,lng';
const SET = setUrl('help');
const KIND: Record<OpKind, string> = { appeal: 'Звернення', help: 'Запит на допомогу', attachment: 'Вкладення', supplement: 'Доповнення', feedback: 'Оцінка відповіді', response: 'Відгук на запит', 'help-update': 'Зміна запиту' };

/** `kept`: копія справді лежить на пристрої, а не лише показана. */
type Saved<T> = { data: T; at: number; kept: boolean };

/** Найсвіжіша збережена відповідь. Кеш читається напряму: запит через Service Worker запустив би оновлення мережею. */
async function fromDevice<T>(fits: (u: URL) => boolean, pick: (body: object) => T | null): Promise<Saved<T> | null> {
  let best: Saved<T> | null = null;
  try {
    for (const name of await caches.keys()) {
      if (!name.startsWith('vp-data')) continue;
      const c = await caches.open(name);
      for (const req of await c.keys()) {
        if (!fits(new URL(req.url))) continue;
        const res = await c.match(req, { ignoreVary: true });
        const at = Number(res?.headers.get('x-fetched-at'));
        if (!res || !at || (best && best.at >= at)) continue;
        // Пошкоджений запис пропускаємо: далі може бути цілий.
        const body: unknown = await res.json().catch(() => null);
        const data = body && typeof body === 'object' ? pick(body) : null;
        if (data) best = { data, at, kept: true };
      }
    }
  } catch {
    /* Cache API недоступний: показуємо те, що встигли прочитати */
  }
  return best;
}
const savedPower = (queue: string) =>
  fromDevice<OutageSchedule>(
    (u) => (u.pathname === '/api/outages' || u.pathname === '/api/bootstrap') && u.searchParams.get('queue') === queue,
    (b) => ('days' in b ? (b as OutageSchedule) : (b as Bootstrap).outage),
  );
/** Довідник іншої сторінки теж годиться: беремо новіше з того, що лежить на пристрої. */
const savedPoints = () =>
  fromDevice<PointsPage>(
    (u) => [POINTS, SET].includes(u.pathname + decodeURIComponent(u.search)),
    (b) => {
      const all = b as PointsPage;
      const items = all.items.filter((p) => !p.type || p.type === 'resilience');
      // Обрізаний набір міг втратити й пункти незламності: повним його не називаємо.
      return { ...all, items, total: all.total <= all.items.length ? items.length : all.total };
    },
  );

const controlled = () => caps.serviceWorker && !!navigator.serviceWorker?.controller;
/** Мережа лише тоді, коли показати нічого або людина попросила. */
async function fetchNewer<T>(path: string, old: Saved<T> | null): Promise<Saved<T>> {
  const kept = controlled();
  const r = await apiGet<T>(path, { policy: 'network-first' });
  if (r.fromCache) throw new Error('Сервер не відповів.');
  return old && old.at > r.fetchedAt ? old : { data: r.data, at: r.fetchedAt, kept };
}

function nearest(items: Partial<Point>[], from: LatLng) {
  return items
    .filter((p): p is Partial<Point> & LatLng => p.lat !== undefined && p.lng !== undefined)
    .map((p) => ({ p, km: km(from, p) }))
    .sort((a, b) => a.km - b.km)
    .slice(0, 3);
}

type Device = { queue: string | null; power: Saved<OutageSchedule> | null; points: Saved<PointsPage> | null };

function useDevice(queue: string | null) {
  const [got, setGot] = useState<Device | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState(0);
  const forced = useRef(false);
  const refresh = () => {
    forced.current = true;
    setRun((n) => n + 1);
  };

  useEffect(() => {
    let live = true;
    // Прохання діє на один прохід: зміна черги сама мережі не просить.
    const force = forced.current;
    forced.current = false;
    void (async () => {
      const d: Device = { queue, power: queue ? await savedPower(queue) : null, points: await savedPoints() };
      if (!live) return;
      setGot({ ...d });
      setError(null);
      const needPower = queue && (force || !answer(d.power?.data ?? null));
      const needPoints = force || !d.points;
      if ((!needPower && !needPoints) || (!force && runtime.get().mode === 'offline')) return;
      setBusy(true);
      try {
        if (needPower) d.power = await fetchNewer(`/api/outages?queue=${encodeURIComponent(queue)}`, d.power);
        if (needPoints) d.points = await fetchNewer(POINTS, d.points);
      } catch (e) {
        if (live) setError((e as Error).message);
      }
      if (!live) return;
      setGot({ ...d });
      setBusy(false);
    })();
    return () => {
      live = false;
      setBusy(false);
    };
  }, [queue, run]);

  // Найперше відкриття: воркер узяв сторінку під контроль уже після її завантаження. Зберігаємо через нього і дані, і файл сторінки.
  useEffect(() => {
    if (!caps.serviceWorker || !navigator.serviceWorker || navigator.serviceWorker.controller) return;
    const keep = () => {
      void fetch(import.meta.url).catch(() => undefined);
      refresh();
    };
    navigator.serviceWorker.addEventListener('controllerchange', keep, { once: true });
    return () => navigator.serviceWorker.removeEventListener('controllerchange', keep);
  }, []);

  return { got: got?.queue === queue ? got : null, busy, error, refresh };
}

type Mine = { appeals: LocalAppeal[]; ops: OutboxOp[] } | 'failed' | null;
/** Черга й номери читаються з IndexedDB: до першого читання не стверджуємо, що вона порожня. */
function useMine(): Mine {
  const [mine, set] = useState<Mine>(null);
  useEffect(() => {
    let live = true;
    let last = 0;
    const read = () => {
      const my = ++last;
      const put = (m: Mine) => live && my === last && set(m);
      void Promise.all([db().then((d) => d.getAllFromIndex('appeals', 'createdAt')), listOps()]).then(
        ([appeals, ops]) => put({ appeals: appeals.reverse(), ops }),
        () => put('failed'),
      );
    };
    read();
    const off = [outbox.subscribe(read), on('appeal-accepted', read)];
    return () => {
      live = false;
      off.forEach((f) => f());
    };
  }, []);
  return mine;
}

function At({ s }: { s: Saved<unknown> }) {
  return (
    <p class="dim num">
      {s.kept ? 'Збережено' : 'Отримано'} {asOf(s.at)}
      {s.kept ? '.' : caps.serviceWorker ? ', на пристрої ще не збережено.' : ', на пристрої не зберігається: так працює обрана конфігурація.'}
    </p>
  );
}

function Power({ queue, got }: { queue: string | null; got: Device | null }) {
  const s = got?.power ?? null;
  const [, tick] = useState(0);
  const a = answer(s?.data ?? null);
  // Один таймер до найближчої зміни стану (або опівночі) замість годинника, що цокає.
  const left = Math.min(a?.min ?? 1440, 1440 - kyivNow().minute);
  useEffect(() => {
    const t = setTimeout(() => tick((n) => n + 1), left * 60_000 - (Date.now() % 60_000) + 250);
    const seen = () => document.visibilityState === 'visible' && tick((n) => n + 1);
    document.addEventListener('visibilitychange', seen);
    return () => {
      clearTimeout(t);
      document.removeEventListener('visibilitychange', seen);
    };
  });
  return (
    <section aria-labelledby="mn-power">
      <h2 id="mn-power">Світло{queue && `, черга ${queue}`}</h2>
      {!queue ? (
        <p>Адресу не обрано. <a href="/nalashtuvannia">Обрати</a></p>
      ) : !got ? (
        <p>Читаємо збережене…</p>
      ) : a ? (
        <>
          <p class="say">{a.title}</p>
          <p class="at num">{a.min === null ? 'За графіком. До кінця наявного графіка змін немає.' : `${a.lead} ${a.when}, за графіком.`}</p>
          {a.then && <p class="num">{a.then}</p>}
        </>
      ) : (
        <p>{s ? 'Збережений графік не охоплює сьогодні, тому стан невідомий.' : 'Графіка цієї черги на пристрої немає.'}</p>
      )}
      {s && <At s={s} />}
    </section>
  );
}

function Points({ from, got }: { from: LatLng | null; got: Device | null }) {
  const s = got?.points ?? null;
  // Обрізаний перелік може не містити найближчих.
  const whole = !!s && s.data.total <= s.data.items.length;
  const list = useMemo(() => (s && whole && from ? nearest(s.data.items, from) : []), [s, whole, from]);
  return (
    <section aria-labelledby="mn-points">
      <h2 id="mn-points">Найближчі пункти незламності</h2>
      {!from ? (
        <p>Адресу не обрано, тому найближчі невідомі. <a href="/nalashtuvannia">Обрати</a></p>
      ) : !got ? (
        <p>Читаємо збережене…</p>
      ) : list.length ? (
        <ul>
          {list.map(({ p, km }) => (
            <li key={p.id}>
              <b>{p.name}</b>
              <p>{p.settlement}, {p.address}</p>
              <p class="num">{kmText(km)} по прямій, {side(from, p)}. Години: {p.hours}</p>
              {p.phone ? <a class="num" href={`tel:${p.phone.replace(/\s/g, '')}`}>{p.phone}</a> : <p>Телефону немає</p>}
            </li>
          ))}
        </ul>
      ) : (
        <p>{s && !whole ? 'Збережений перелік неповний, тому найближчі невідомі.' : 'Переліку пунктів на пристрої немає.'}</p>
      )}
      {from && s && <At s={s} />}
      {list.length > 0 && <p class="dim">Пункти й телефони вигадані: це демо-дані.</p>}
    </section>
  );
}

function Appeals({ mine }: { mine: Mine }) {
  if (mine === null || mine === 'failed')
    return (
      <section aria-labelledby="mn-mine">
        <h2 id="mn-mine">Ваші звернення й черга</h2>
        <p>{mine ? 'Прочитати звернення й чергу з пам’яті пристрою не вдалося.' : 'Читаємо збережене…'}</p>
      </section>
    );
  const numbered = mine.appeals.filter((a) => a.receipt);
  const waiting = mine.ops.filter((o) => o.status !== 'accepted' && o.status !== 'cancelled');
  return (
    <>
      <section aria-labelledby="mn-mine">
        <h2 id="mn-mine">Номери ваших звернень</h2>
        {numbered.length ? (
          <ul>
            {numbered.map((a) => (
              <li key={a.opId}>
                <p class="num"><b>№ {a.receipt!.number}</b> {APPEAL_CATEGORY[a.category]}</p>
                <p class="num">
                  Прийнято сервером {asOf(a.receipt!.acceptedAt)}.
                  {a.status && a.statusFetchedAt && ` ${APPEAL_STATE[a.status.state]}, підтверджено ${asOf(a.statusFetchedAt)}.`}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p>Звернень із номером від сервера на цьому пристрої немає.</p>
        )}
      </section>
      <section aria-labelledby="mn-queue">
        <h2 id="mn-queue">Ще не передано</h2>
        {waiting.length ? (
          <ul>
            {waiting.map((o) => (
              <li key={o.id}>
                <b>{KIND[o.kind]}{o.kind === 'appeal' && `: ${APPEAL_CATEGORY[(o.body as AppealInput).category]}`}</b>
                <p class="num">{OP_STATUS[o.status]}. Створено {asOf(o.createdAt)}.{o.kind === 'appeal' && ' Номера ще немає.'}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p>{caps.outbox ? 'Черга порожня.' : 'У цій конфігурації черги немає.'}</p>
        )}
        {(waiting.length > 0 || numbered.length > 0) && <a href="/zvernennia">Мої звернення</a>}
      </section>
    </>
  );
}

/** Лише текст із пам'яті пристрою: без зображень, шрифтів, анімацій, мапи й опитувань. */
export default function Minimum() {
  const s = useStore(settings);
  const mine = useMine();
  const { got, busy, error, refresh } = useDevice(s.queue);
  useSheet();
  return (
    <div class="mn">
      <div>
        <h1 tabIndex={-1}>Мінімум</h1>
        <p class="dim">Лише текст, збережений на цьому пристрої.</p>
        <nav aria-label="Вихід із «Мінімуму»">
          <a href="/">Головна</a>
          <a href="/shche">Ще</a>
        </nav>
      </div>
      <Power queue={s.queue} got={got} />
      <Points from={s.address} got={got} />
      <section aria-labelledby="mn-tel" class="tel">
        <h2 id="mn-tel">Екстрені номери й гаряча лінія</h2>
        <ul>
          {EMERGENCY.map((e) => (
            <li key={e.number}><a href={`tel:${e.number}`}><b>{e.number}</b> {e.label}</a></li>
          ))}
          <li>Гаряча лінія прототипу: {HOTLINE.label}</li>
        </ul>
      </section>
      <Appeals mine={mine} />
      <section aria-label="Оновлення">
        <button type="button" disabled={busy} onClick={refresh}>{busy ? 'Оновлюємо…' : 'Оновити графік і пункти'}</button>
        <p class="dim">Само не оновлюється. Потрібен зв’язок.</p>
        <p role="status">{error && `Оновити не вдалося: ${error} Показано те, що є на пристрої.`}</p>
      </section>
    </div>
  );
}
