import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { HelpCategory, HelpInput, HelpKind, HelpPage, HelpReceipt } from '../../../server/src/contract.ts';
import { ApiFailure, postDirect } from '../core/api.ts';
import { announce, emit, on } from '../core/bus.ts';
import { OPEN_CITIES } from '../core/cities.ts';
import { HELP_CATEGORY, OP_STATUS } from '../core/content.ts';
import { HELP_URL } from '../core/directory.ts';
import { useExtra } from '../core/extras.ts';
import { rule, useForm } from '../core/form.ts';
import { caps } from '../core/params.ts';
import { keepDirectory } from '../core/pwa.ts';
import { allows, runtime } from '../core/runtime.ts';
import { settings } from '../core/settings.ts';
import { useStore } from '../core/store.ts';
import { outbox, registerBackgroundSync, sync } from '../core/sync-runtime.ts';
import { asOf, plural } from '../core/time.ts';
import { useData } from '../core/use-data.ts';
import { newMine, putMine, type LocalHelp } from '../sync/my-help.ts';
import { enqueueHelp } from '../sync/outbox.ts';
import { Field } from '../ui/Field.tsx';
import { HELP_ICON } from '../ui/glyphs.ts';
import { MapHold, useKept, useMapSlot } from '../ui/hold.tsx';
import { Icon } from '../ui/icons.tsx';
import { MyHelpList, useMine } from '../ui/MyHelp.tsx';
import { Disabled, LoadError, Note, OpPill, Prov, Skeleton } from '../ui/parts.tsx';
import { Respond } from '../ui/Respond.tsx';

const PAGE = 10;
const KIND_LABEL: Record<HelpKind, string> = { need: 'Потрібна допомога', offer: 'Можу допомогти' };

export default function Help() {
  const r = useStore(runtime);
  const photos = allows(r, 'photos') && r.mode !== 'offline';
  const map = useExtra('map-js');
  const [kind, setKind] = useState<HelpKind>('need');
  const [limit, setLimit] = useState(PAGE);
  const [creating, setCreating] = useState(() => new URLSearchParams(location.search).has('novyi'));
  const [town, setTown] = useState('');
  const [replying, setReplying] = useState<string | null>(null);
  const home = useStore(settings, (s) => s.address?.settlement ?? null);
  // Один запит на всі режими: вид, місто й порція відбираються на пристрої, тому перелік відкривається й без зв'язку.
  const d = useData<HelpPage>(HELP_URL);
  const kept = useKept('help', d);
  const data = kept.data;
  const mine = useMine();
  useEffect(() => keepDirectory(), []);
  useEffect(() => on('help-updated', d.reload), [d.reload]);
  const towns = useMemo(() => [...new Set((data?.items ?? []).map((h) => h.settlement))].sort((a, b) => a.localeCompare(b, 'uk')), [data]);
  const all = useMemo(() => (data?.items ?? []).filter((h) => h.kind === kind && (!town || h.settlement === town)), [data, kind, town]);
  const list = useMemo(() => all.slice(0, limit), [all, limit]);
  const ops = useStore(outbox);
  // Скасований відгук більше не наш: на запит можна відгукнутися знову.
  const own = new Map(
    (mine.items ?? [])
      .filter((m) => m.receipt || ops.some((o) => o.id === m.opId))
      .map((m) => [m.role === 'author' ? m.receipt?.id : m.requestId, m] as const),
  );
  const ownText = (m: LocalHelp) => {
    if (m.role === 'author') return 'Це ваш запит';
    if (m.receipt) return `Ви відгукнулися, № ${m.receipt.number}`;
    const op = ops.find((o) => o.id === m.opId);
    return `Ваш відгук: ${(op ? OP_STATUS[op.status] : '').toLowerCase()}`;
  };
  const points = useMemo(
    () =>
      list
        .filter((h) => h.lat !== undefined)
        .map((h) => ({ id: h.id, name: h.title, icon: HELP_ICON[h.category], settlement: h.settlement, lat: h.lat, lng: h.lng })),
    [list],
  );
  const cut = !!data && data.total > data.items.length;
  const rich = map.status === 'ready' && r.mode !== 'offline';
  const slot = useMapSlot(r.mode === 'offline' ? 'off' : map.status);
  const hasMap = slot.show;
  const [active, setActive] = useState<string | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  // Як на «Карті»: без вибраного міста видно всю Україну, місто відкривається краплею або переліком.
  const choose = (name: string) => {
    setTown(name);
    setLimit(PAGE);
    setReplying(null);
    setActive(null);
    setClosed(null);
  };
  const opened = OPEN_CITIES.find((c) => c.name === town);
  return (
    <div class={`stage ${hasMap ? 'has-map' : 'flat'}${slot.pending ? ' pending' : ''}`}>
      {hasMap && (
        <div class="map-slot">
          {map.status === 'ready' && rich ? (
            town ? (
              <map.mod.default points={points} region focus={opened} height="var(--map-h)" label={`Мапа запитів, ${town}`} active={active} onPick={setActive} />
            ) : (
              <map.mod.UkraineMap height="var(--map-h)" onCity={(id) => choose(OPEN_CITIES.find((c) => c.id === id)!.name)} onClosed={setClosed} />
            )
          ) : (
            <MapHold status={map.status} offline={r.mode === 'offline'} />
          )}
        </div>
      )}
      <div class="stage-over">
        <div class="stage-top">
          <div class="pills" role="group" aria-label="Тип запиту">
            {(['need', 'offer'] as const).map((k) => (
              <button
                key={k}
                class="pill-b"
                type="button"
                aria-pressed={kind === k}
                onClick={() => {
                  setKind(k);
                  setLimit(PAGE);
                  setActive(null);
                  setReplying(null);
                }}
              >
                <Icon name={k === 'need' ? 'hands' : 'check'} /> {KIND_LABEL[k]}
              </button>
            ))}
          </div>
        </div>
        <div class="stage-left">
          {creating && (
            <Create
              onClose={() => {
                setCreating(false);
                d.reload();
              }}
            />
          )}
          <section class="fcard results">
            <h1 tabIndex={-1}>Допомога й волонтери</h1>
            <p class="muted">Люди поруч просять і пропонують: транспорт, їжу, живлення, прихисток.</p>
            {!creating && (
              <button class="mbtn" type="button" onClick={() => setCreating(true)}>
                <Icon name="plus" /> Створити запит
              </button>
            )}
            <MyHelpList {...mine} />
            <LoadError error={d.error} hasData={!!data} onRetry={d.reload} />
            <Disabled id="photos" what="Фото" />
            {slot.note}
            {!hasMap && <Disabled id="map-js" what="Мапа" />}
            {closed && (
              <p class="small" role="status">
                <b>{closed}</b> ще не відкрито: для цього міста немає вулиць і демо-запитів.
              </p>
            )}
            {towns.length > 1 && (
              <div class="field town">
                <label for="help-town">Де шукати</label>
                <select id="help-town" class="input" value={town} onChange={(e) => choose(e.currentTarget.value)}>
                  <option value="">Усі</option>
                  {home && !towns.includes(home) && <option value={home}>{home}</option>}
                  {town && town !== home && !towns.includes(town) && <option value={town}>{town}</option>}
                  {towns.map((t) => <option key={t} value={t}>{t}{t === home ? ' (ваша адреса)' : ''}</option>)}
                </select>
              </div>
            )}
            {data ? (
            <>
              {list.length ? (
                <ul class="lst">
                  {list.map((h) => (
                    <li key={h.id} class={hasMap && h.id === active ? 'on' : ''} onPointerEnter={hasMap ? () => setActive(h.id) : undefined}>
                      {photos && h.photo ? (
                        <img class="thumb" src={h.photo} width={112} height={112} loading="lazy" decoding="async" alt="" />
                      ) : (
                        <span class="gl">
                          <Icon name={HELP_ICON[h.category]} />
                        </span>
                      )}
                      <div class="ask">
                        <b>{h.title}</b>
                        <p>{h.text}</p>
                        <span class="tags">
                          <span>{h.settlement}</span>
                          <span>{HELP_CATEGORY[h.category]}</span>
                          <span class="num">{asOf(h.createdAt)}</span>
                          {h.responses > 0 && <span class="num">{h.responses} {plural(h.responses, 'відгук', 'відгуки', 'відгуків')}</span>}
                          {h.seeded && <span>демо-запит</span>}
                        </span>
                      </div>
                      {h.urgent && <span class="pill err">Терміново</span>}
                      <div class="acts">
                        {own.get(h.id) ? (
                          <span class="small muted">{ownText(own.get(h.id)!)}</span>
                        ) : (
                          <button class="call" type="button" id={`re-${h.id}`} aria-expanded={replying === h.id} onClick={() => setReplying(replying === h.id ? null : h.id)}>
                            <Icon name="hands" /> {h.kind === 'need' ? 'Можу допомогти' : 'Мені це потрібно'}<span class="vh">: {h.title}</span>
                          </button>
                        )}
                        {replying === h.id && !own.get(h.id) && (
                          <Respond to={h} onClose={() => {
                            setReplying(null);
                            // Форма зникає разом із фокусом: повертаємо його до кнопки або до розділу з відгуком.
                            void mine.load().then(() => requestAnimationFrame(() => (document.getElementById(`re-${h.id}`) ?? document.getElementById('mine-t'))?.focus()));
                          }} />
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <div class="empty">
                  <b>{cut ? 'Серед показаних таких запитів немає.' : 'Запитів поки немає.'}</b>
                  <p>{town ? 'У цьому населеному пункті запитів немає. Оберіть «Усі» або створіть свій.' : 'Створіть перший: його побачать усі, хто відкриє цю сторінку.'}</p>
                </div>
              )}
              {cut && <p class="small muted">Показано перші {data.items.length} із {data.total}: термінові й найновіші.</p>}
              {all.length > list.length && (
                <p>
                  <button class="btn" type="button" onClick={() => setLimit(limit + PAGE)}>
                    Показати ще
                  </button>
                </p>
              )}
            </>
          ) : (
            d.loading && (
              <div class="wait">
                <Skeleton lines={10} />
              </div>
            )
          )}
            <Prov data={kept.data} fetchedAt={kept.fetchedAt} fromCache={kept.fromCache} />
          </section>
        </div>
        <aside class="fcard stage-right">
          <h2>Потрібна служба, а не волонтер?</h2>
          <p>Подайте звернення: його отримає сервер і відповість номером.</p>
          <a class="mbtn" href="/zvernennia/nove"><Icon name="doc" /> Подати звернення</a>
          <a class="mbtn o" href="tel:112"><Icon name="phone" /> Екстрено: 112</a>
        </aside>
      </div>
    </div>
  );
}

type K = 'category' | 'title' | 'text' | 'settlement' | 'contact';
const empty = (): Record<K, string> => ({ category: '', title: '', text: '', settlement: settings.get().address?.settlement ?? '', contact: '' });

function Create({ onClose }: { onClose: () => void }) {
  const f = useForm<K>('help', empty(), {
    category: rule.choice('Оберіть категорію.'),
    title: rule.text('Заголовок', 8, 120),
    text: rule.text('Подробиці', 10, 2000),
    settlement: rule.text('Населений пункт', 2, 80),
    contact: rule.text('Контакт', 5, 120),
  });
  const [kind, setKind] = useState<HelpKind>('need');
  const [urgent, setUrgent] = useState(false);
  const [opId, setOpId] = useState<string | null>(null);
  const [number, setNumber] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Той самий зміст іде з тим самим ключем: повтор після збою не створить другого запиту.
  const direct = useRef<{ key: string; sig: string } | null>(null);
  const op = useStore(outbox).find((o) => o.id === opId);

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!f.validate()) return;
    const body: HelpInput = {
      kind,
      urgent,
      category: f.values.category as HelpCategory,
      title: f.values.title.trim(),
      text: f.values.text.trim(),
      settlement: f.values.settlement.trim(),
      contact: f.values.contact.trim(),
    };
    setError(null);
    setBusy(true);
    try {
      if (caps.outbox) {
        setOpId(await enqueueHelp(body));
        void registerBackgroundSync();
        void sync(true);
        return;
      }
      const sig = JSON.stringify(body);
      if (direct.current?.sig !== sig) direct.current = { key: crypto.randomUUID(), sig };
      const r = await postDirect<HelpReceipt>('/api/help-requests', body, direct.current.key);
      setNumber(r.number);
      announce(`Запит прийнято, номер ${r.number}.`);
      if (caps.drafts) {
        const { id, acceptedAt, secret } = r;
        await putMine({ ...newMine({ opId: crypto.randomUUID(), role: 'author', requestId: null, kind, title: body.title }), receipt: { id, number: r.number, acceptedAt, secret } });
        emit('help-updated');
      }
    } catch (x) {
      const fail = x as ApiFailure;
      if (fail.body?.fields) f.serverErrors(fail.body.fields);
      setError(fail.message);
    } finally {
      setBusy(false);
    }
  };

  if (op || number)
    return (
      <section class="panel sky blue ticket" role="status">
        <h2>{op?.status === 'accepted' || number ? 'Запит прийнято сервером' : 'Запит збережено на пристрої'}</h2>
        <p>
          <OpPill status={number ? 'accepted' : op!.status} number={number ?? op?.receipt?.number} />
        </p>
        {op?.message && op.status !== 'accepted' && <p class="muted">{op.message}</p>}
        <p>{caps.drafts ? 'Відгуки з’являться на цій сторінці в розділі «Мої запити й відгуки». Запит діє сім днів.' : 'У цій конфігурації пристрій нічого не зберігає: відгуків тут не побачити.'}</p>
        <p>
          <button class="btn" type="button" onClick={onClose}>
            Закрити
          </button>
        </p>
      </section>
    );
  return (
    <section class="fcard panel" aria-labelledby="help-new">
      <form class="form" ref={f.ref} noValidate onSubmit={(e) => void submit(e)}>
        <h2 id="help-new">Новий запит</h2>
        <fieldset>
          <legend>Що ви хочете зробити</legend>
          <div class="seg" style={{ marginTop: '0.5rem' }}>
            {(['need', 'offer'] as const).map((k) => (
              <label key={k} class="chip">
                <input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} />
                {k === 'need' ? 'Попросити про допомогу' : 'Запропонувати допомогу'}
              </label>
            ))}
          </div>
        </fieldset>
        <Field id="help-category" label="Категорія" required error={f.errors.category}>
          <select class="input" {...f.bind('category')}>
            <option value="">Оберіть зі списку</option>
            {Object.entries(HELP_CATEGORY).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        <Field id="help-title" label="Коротко" required hint="Від 8 символів" hintId="ht-h" error={f.errors.title}>
          <input class="input" maxLength={120} {...f.bind('title', 'ht-h')} />
        </Field>
        <Field id="help-text" label="Подробиці" required error={f.errors.text}>
          <textarea class="input" maxLength={2000} {...f.bind('text')} />
        </Field>
        <Field id="help-settlement" label="Населений пункт" required error={f.errors.settlement}>
          <input class="input" maxLength={80} autocomplete="address-level2" {...f.bind('settlement')} />
        </Field>
        <Field
          id="help-contact"
          label="Контакт"
          required
          hint="Не показується нікому: ви самі зв’яжетеся з тим, хто відгукнеться. У прототипі не вводьте справжніх даних."
          hintId="hc-h"
          error={f.errors.contact}
        >
          <input class="input" maxLength={120} autocomplete="off" {...f.bind('contact', 'hc-h')} />
        </Field>
        <label class="check">
          <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.currentTarget.checked)} /> Терміново
        </label>
        {error && (
          <Note kind="err" role="alert">
            <b>Запит не прийнято.</b>
            <span>{error}</span>
          </Note>
        )}
        <p class="actions">
          <button class="btn primary big" type="submit" disabled={busy}>
            <Icon name="send" /> {busy ? 'Надсилається…' : 'Створити запит'}
          </button>
          <button class="btn" type="button" onClick={onClose}>
            Закрити
          </button>
        </p>
      </form>
    </section>
  );
}
