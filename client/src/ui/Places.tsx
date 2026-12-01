import { useEffect, useRef, useState } from 'preact/hooks';
import type { OutageSchedule } from '../../../server/src/contract.ts';
import { TTL_MS } from '../adaptive/config.ts';
import type { CachePolicy } from '../adaptive/types.ts';
import { apiGet, type Fetched } from '../core/api.ts';
import { announce, on } from '../core/bus.ts';
import { isTag, kmText, nearestLit, sortPlaces, TAGS, until, type Choice, type Lit, type PlaceTag } from '../core/places.ts';
import { runtime } from '../core/runtime.ts';
import { chooseAddress, settings, tagAddress, type SavedAddress } from '../core/settings.ts';
import { useStore } from '../core/store.ts';
import { asOf, duration, plural } from '../core/time.ts';
import { activePaths } from '../core/use-data.ts';
import { editAddress } from './edit-address.ts';
import { useKept } from './hold.tsx';
import { Icon } from './icons.tsx';
import { LoadError, Prov, useTick } from './parts.tsx';
import { answer, type Answer } from './PowerPanel.tsx';
import '../styles/places.css';

type Got = { data: OutageSchedule | null; fetchedAt: number | null; fromCache: boolean };
type Slot = { got: Fetched<OutageSchedule> | null; error: string | null };
const pathOf = (queue: string) => `/api/outages?queue=${encodeURIComponent(queue)}`;

/**
 * Графіки черг, крім обраної: її вже запитала сторінка. Кожна черга запитується один раз, далі лише за кнопкою,
 * після відновлення зв'язку або коли Service Worker отримав новіший графік. Без `useData`: той пише спільну мітку
 * часу, і свіжий графік роботи зробив би свіжим на вигляд старий графік дому.
 */
function useQueues(queues: string[], ready: boolean, refresh: number, known: Record<string, Got>) {
  const [slots, setSlots] = useState<Record<string, Slot>>({});
  const asked = useRef(new Set<string>());
  const need = useRef(queues);
  need.current = queues;
  const live = useRef(ready);
  live.current = ready;
  const load = (q: string, policy: CachePolicy) => {
    asked.current.add(q);
    const put = (f: (old: Slot | undefined) => Slot) => setSlots((s) => ({ ...s, [q]: f(s[q]) }));
    void apiGet<OutageSchedule>(pathOf(q), { policy, quiet: true, timeoutMs: 8000 }).then(
      // Пізня відповідь із кешу не витісняє новішої.
      (r) => put((old) => ({ got: old?.got && old.got.fetchedAt > r.fetchedAt ? old.got : r, error: null })),
      (e: Error) => put((old) => ({ got: old?.got ?? null, error: e.message })),
    );
  };
  useEffect(() => {
    if (!ready) return;
    for (const q of queues) if (!asked.current.has(q) && !known[q]) load(q, runtime.get().candidate.cache);
    return () => queues.forEach((q) => q !== settings.get().queue && activePaths.delete(pathOf(q)));
  }, [queues.join(), ready]);
  // Після кожного малювання: сторінка, відпускаючи попередню чергу, прибирає її шлях уже після нас.
  useEffect(() => {
    if (ready) queues.forEach((q) => activePaths.add(pathOf(q)));
  });
  useEffect(() => {
    const all = () => live.current && need.current.forEach((q) => load(q, 'network-first'));
    if (refresh) all();
    const off = [
      on('resync', all),
      on('data-updated', ({ url }) => {
        const q = need.current.find((x) => new URL(pathOf(x), location.origin).href === url);
        if (q && live.current) load(q, 'cache-first');
      }),
    ];
    return () => off.forEach((f) => f());
  }, [refresh]);
  return { slots, reload: () => need.current.forEach((q) => load(q, 'network-first')) };
}

const nameOf = (a: SavedAddress) => (a.tag ? TAGS[a.tag] : a.label);
const stampOf = (g: { fetchedAt: number | null; fromCache: boolean }) =>
  g.fetchedAt === null ? '' : `станом на ${asOf(g.fetchedAt)}${g.fromCache || Date.now() - g.fetchedAt > TTL_MS.outages ? ', збережена копія' : ''}`;

type Row = Lit & { address: SavedAddress; got: Got; a: Answer | null; loading: boolean };

function Nearest({ rows, from }: { rows: Row[]; from: SavedAddress | null }) {
  if (rows.some((r) => r.loading)) return <p class="pl-lead">Порівнюємо графіки адрес…</p>;
  const c: Choice<Row> = nearestLit(rows, from);
  if (c.kind === 'none') return <p class="pl-lead">Дійсного графіка немає за жодною адресою, порівняти нічого.</p>;
  const { place: p } = c;
  const unknown = rows.filter((r) => !r.state).length;
  const lead =
    c.kind === 'on'
      ? from ? 'Найближче місце, де світло є' : 'Найдовше світло буде'
      : c.kind === 'maybe'
        ? `Напевно світла немає ніде. ${from ? 'Найближче, де в' : 'В'}ідключення лише можливе`
        : 'Світла немає за жодною адресою. Найраніше з’явиться';
  const till = c.kind === 'off' ? p.a?.when : p.a && until(p.a.minute, p.min);
  const facts = [
    p.id === from?.id ? 'обрана адреса' : c.km !== null && Number.isFinite(c.km) ? (c.km < 0.05 ? kmText(c.km) : `${kmText(c.km)} по прямій`) : '',
    till || (c.kind === 'off' ? '' : 'до кінця графіка'),
  ].filter(Boolean);
  return (
    <>
      <p class="pl-lead">{lead}</p>
      <p class="pl-best" data-place={p.id}>{nameOf(p.address)}</p>
      <p class="pl-facts">{facts.join(', ')}</p>
      <p class="muted small num">
        За графіком, {stampOf(p.got)}.
        {unknown > 0 && ` Без дійсного графіка ${unknown} ${plural(unknown, 'адреса', 'адреси', 'адрес')}, ${unknown === 1 ? 'її' : 'їх'} не враховано.`}
      </p>
    </>
  );
}

function PlaceRow({ r, current, naming, onShow }: { r: Row; current: boolean; naming: boolean; onShow: () => void }) {
  const { address: x, a } = r;
  const name = nameOf(x);
  return (
    <li class="pl" data-state={a?.state ?? 'none'} aria-busy={r.loading && !a ? 'true' : undefined}>
      <div class="pl-who">
        <h3>{name}</h3>
        {x.tag && <p class="muted">{x.label}</p>}
        <p class="muted small num">Черга {x.queue}{r.got.data ? `, ${stampOf(r.got)}` : ''}</p>
      </div>
      <p class="pl-state">{a ? a.title : r.loading ? 'Світло…' : 'Невідомо'}</p>
      <div class="pl-when">
        {a ? (
          <>
            <p class="pl-until num">{until(a.minute, a.min) || 'без змін'}</p>
            <p class="small">{a.min === null ? 'до кінця наявного графіка' : `${a.lead} через\u00a0${duration(a.min).replaceAll(' ', '\u00a0')}`}</p>
          </>
        ) : (
          <p class="small">{r.loading ? 'Дізнаємося графік.' : r.got.data ? 'Збережений графік застарів. Оновіть його, коли з’явиться зв’язок.' : 'Графіка цієї черги на пристрої немає.'}</p>
        )}
      </div>
      <div class="pl-act">
        {naming ? (
          <select class="input" aria-label={`Підпис адреси ${x.label}`} value={x.tag ?? ''} onChange={(e) => {
            const v = e.currentTarget.value;
            tagAddress(x.id, isTag(v) ? v : null);
          }}>
            <option value="">Без підпису</option>
            {(Object.keys(TAGS) as PlaceTag[]).map((t) => <option key={t} value={t}>{TAGS[t]}</option>)}
          </select>
        ) : current ? (
          <span class="muted small">Обрана адреса</span>
        ) : (
          <button class="btn quiet" type="button" aria-label={`Показати графік: ${name}`} onClick={onShow}>Показати графік</button>
        )}
      </div>
    </li>
  );
}

type Props = {
  queue: string | null;
  /** Графік обраної черги, який сторінка вже запитала. */
  current: Got & { loading: boolean; error: string | null };
  /** Зростає з кожним «Оновити графік». */
  refresh: number;
};

/** Порівняння збережених адрес: стан світла зараз, до котрої години, де найближче світло. */
export function Places({ queue, current, refresh }: Props) {
  useTick(30_000);
  const s = useStore(settings);
  /** Порядок на час підписування: вибраний підпис не пересуває рядок із-під фокуса. */
  const [order, setOrder] = useState<string[] | null>(null);
  const naming = !!order;
  const kept = useKept(queue ?? '', current);
  // Обрану чергу сторінка вже знає: після переходу на іншу адресу її графік лишається зі своїм часом.
  const known = useRef<Record<string, Got>>({});
  if (queue && kept.data) known.current[queue] = { data: kept.data, fetchedAt: kept.fetchedAt, fromCache: kept.fromCache };
  const settled = !queue || !current.loading || !!kept.data;
  // Інші черги чекають на обрану: її графік не ділить канал ні з чим.
  const go = useRef(false);
  go.current ||= settled;
  const others = [...new Set(s.saved.map((x) => x.queue))].filter((q) => q !== queue).sort();
  const { slots, reload } = useQueues(others, go.current, refresh, known.current);
  if (!s.saved.length) return null;

  const gotOf = (q: string): Got => {
    const a = slots[q]?.got;
    const b = known.current[q];
    if (!a || !b) return a ?? b ?? { data: null, fetchedAt: null, fromCache: false };
    return (b.fetchedAt ?? 0) < a.fetchedAt ? a : b;
  };
  const sorted = sortPlaces(s.saved);
  if (order) sorted.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const rows = sorted.map((address): Row => {
    const got = gotOf(address.queue);
    const a = answer(got.data);
    const loading = !got.data && (address.queue === queue ? current.loading || !current.error : !slots[address.queue]);
    return { id: address.id, label: address.label, tag: address.tag, lat: address.lat, lng: address.lng, address, got, a, state: a?.state ?? null, min: a?.min ?? null, loading };
  });
  const failed = others.map((q) => slots[q]?.error).find(Boolean) ?? null;
  // Єдина адреса обраної черги вже на плакаті: повторювати її нема чого.
  const many = rows.length > 1 || rows[0]!.address.queue !== queue;
  const show = (x: SavedAddress) => {
    chooseAddress(x);
    announce(`Показано графік: ${nameOf(x)}, черга ${x.queue}.`);
    document.querySelector<HTMLElement>('main h1')?.focus();
  };
  const add = () => {
    const input = document.querySelector<HTMLElement>('.power .panel input');
    if (input) input.focus();
    else editAddress.set(true);
  };
  return (
    <section class="sec places" aria-labelledby="places-h">
      <div class="sec-head">
        <h2 id="places-h">Ваші адреси</h2>
        {many ? <div class="pl-near"><Nearest rows={rows} from={s.address} /></div> : <p class="pl-lead">Збережіть ще одну адресу, щоб бачити, де світло є зараз.</p>}
      </div>
      <div class="stack">
        {many && (
          <ul class="pls">
            {rows.map((r) => (
              <PlaceRow key={r.id} r={r} current={s.address?.id === r.id} naming={naming} onShow={() => show(r.address)} />
            ))}
          </ul>
        )}
        <div class="row pl-go">
          <button class="btn" type="button" onClick={add}><Icon name="plus" /> Додати адресу</button>
          {many && <button class="btn quiet" type="button" onClick={() => setOrder(naming ? null : sorted.map((x) => x.id))}>{naming ? 'Готово' : 'Підписати адреси'}</button>}
        </div>
        <LoadError error={failed} hasData={rows.every((r) => r.got.data)} onRetry={reload} />
        {many && <Prov text="Підписи й відстані лишаються на пристрої: для порівняння сервер отримує лише номери черг." />}
      </div>
    </section>
  );
}
