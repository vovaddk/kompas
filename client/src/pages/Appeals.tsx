import { useEffect, useState } from 'preact/hooks';
import type { AppealState, AppealStatus } from '../../../server/src/contract.ts';
import { POLL_MS } from '../adaptive/config.ts';
import { apiGet } from '../core/api.ts';
import { announce, on } from '../core/bus.ts';
import { APPEAL_CATEGORY, APPEAL_STATE, codeText, OP_KIND, OP_STATUS } from '../core/content.ts';
import { db, type LocalAppeal } from '../core/db.ts';
import { dataStamp } from '../core/data-stamp.ts';
import { pollMs, runtime } from '../core/runtime.ts';
import { useStore } from '../core/store.ts';
import { outbox, sync } from '../core/sync-runtime.ts';
import { asOf, duration } from '../core/time.ts';
import { saveStatus } from '../sync/appeal-status.ts';
import { navigate } from '../core/router.ts';
import { cancel, enqueueSupplement, release, resolveConflict, retry, toDraft } from '../sync/outbox.ts';
import type { OutboxOp } from '../sync/types.ts';
import { Answers, answersOf, Due, Lookup } from '../ui/Answer.tsx';
import { Icon } from '../ui/icons.tsx';
import { Note, OpPill, Prov, Skeleton } from '../ui/parts.tsx';

async function refreshOne(a: LocalAppeal) {
  if (!a.receipt) return;
  const r = await apiGet<AppealStatus>(`/api/appeals/${a.receipt.id}`);
  await saveStatus(r.data);
}

export default function Appeals() {
  const ops = useStore(outbox);
  const mode = useStore(runtime, (r) => r.mode);
  const [items, setItems] = useState<LocalAppeal[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    const all = await (await db()).getAllFromIndex('appeals', 'createdAt').catch(() => [] as LocalAppeal[]);
    all.reverse();
    setItems(all);
    return all;
  };
  const refresh = async (say = false, whole = say) => {
    setBusy(true);
    setError(null);
    try {
      const all = await load();
      // Послідовно: один пристрій не створює пачки паралельних запитів.
      // Надана відповідь сама не міняється: її перечитуємо на прохання людини або після її оцінки.
      for (const a of all) if (a.receipt && (whole || a.status?.state !== 'answered' || !answersOf(a.status).length)) await refreshOne(a);
      await load();
      dataStamp.set(Date.now());
      if (say) announce('Статуси оновлено.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void refresh();
    const off = [on('appeal-accepted', () => void refresh()), on('appeal-updated', () => void refresh(false, true)), on('resync', () => void refresh())];
    let t: ReturnType<typeof setTimeout>;
    const arm = () => {
      const ms = pollMs();
      t = setTimeout(() => {
        if (ms !== null && document.visibilityState === 'visible') void refresh();
        arm();
      }, ms ?? 30_000);
    };
    arm();
    return () => {
      clearTimeout(t);
      off.forEach((f) => f());
    };
  }, []);

  const poll = POLL_MS[mode];
  const others = ops.filter((o) => o.kind !== 'appeal' && o.kind !== 'attachment' && o.status !== 'accepted');
  return (
    <div class="stack">
      <div class="page-head">
        <div>
          <h1 tabIndex={-1}>Мої звернення</h1>
          <p class="muted">
            {poll === null
              ? 'Немає зв’язку: показано останні підтверджені статуси.'
              : `Статуси оновлюються автоматично раз на ${duration(poll / 60_000)}.`}
          </p>
        </div>
        <button class="btn" type="button" disabled={busy} onClick={() => void refresh(true)}>
          <Icon name="sync" /> {busy ? 'Оновлюється…' : 'Оновити статуси'}
        </button>
      </div>
      {error && (
        <Note kind="off" role="status">
          {error} Показано останні підтверджені відомості.
        </Note>
      )}
      {items?.length ? (
        <ul class="list">
          {items.map((a) => (
            <AppealRow
              key={a.opId}
              a={a}
              op={ops.find((o) => o.id === a.opId)}
              att={ops.find((o) => o.dependsOn === a.opId)}
              onChange={() => void load()}
            />
          ))}
        </ul>
      ) : items ? (
        <div class="empty">
          <b>З цього пристрою звернень ще не подавали.</b>
          <p>Після подання тут з’являться номер від сервера й хід розгляду. Історія лишається лише на цьому пристрої.</p>
          <a class="btn primary" href="/zvernennia/nove">
            <Icon name="doc" /> Подати звернення
          </a>
        </div>
      ) : error ? null : (
        <div class="wait"><Skeleton lines={5} /></div>
      )}
      {items && <Lookup onFound={() => void load()} />}
      {others.length > 0 && (
        <section class="stack-s">
          <h2>Інші операції в черзі</h2>
          <ul class="list">
            {others.map((o) => (
              <li key={o.id} class="stack-s">
                <b>{OP_KIND[o.kind]}</b>
                <p>
                  <OpPill status={o.status} />
                </p>
                {o.status === 'conflict' && <Conflict op={o} onDone={() => void refresh(false, true)} />}
                <OpActions op={o} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <Prov text="Розгляд імітується: «На розгляді» через хвилину, відповідь через десять. Тексти відповідей демонстраційні." />
    </div>
  );
}

function OpActions({ op, onChange }: { op: OutboxOp; onChange?: () => void }) {
  const [failed, setFailed] = useState(false);
  const cancellable = op.status === 'saved' || op.status === 'queued' || op.status === 'error';
  return (
    <>
      {op.message && op.status !== 'conflict' && <p class="muted small">{op.message}</p>}
      <p class="row">
        {op.status === 'saved' && (
          <button class="btn primary" type="button" onClick={() => void release(op.id).then(() => sync(true))}>
            Подати
          </button>
        )}
        {op.status === 'error' && op.kind === 'appeal' && op.body ? (
          // Той самий зміст сервер відхилить знову: відкриваємо форму з текстом і зауваженнями.
          <button class="btn primary" type="button" onClick={() => void toDraft(op.id).then((ok) => ok && navigate('/zvernennia/nove'))}>
            Виправити
          </button>
        ) : (
          op.status === 'error' && (
            <button class="btn" type="button" onClick={() => void retry(op.id).then(() => sync(true))}>
              Спробувати ще раз
            </button>
          )
        )}
        {cancellable && (
          <button
            class="btn danger"
            type="button"
            onClick={() =>
              void cancel(op.id).then((ok) => {
                setFailed(!ok);
                onChange?.();
              })
            }
          >
            Скасувати
          </button>
        )}
      </p>
      {op.attempts > 0 && op.status === 'queued' && (
        <p class="small muted">Спроб: {op.attempts}. Якщо скасувати тепер, сервер міг уже отримати дані.</p>
      )}
      {failed && <Note kind="wait">Уже надсилається, скасувати не можна.</Note>}
    </>
  );
}

function Conflict({ op, onDone }: { op: OutboxOp; onDone: () => void }) {
  const cur = op.conflict;
  const body = op.body as { supplement?: string; solved?: boolean } | null;
  const rating = op.kind === 'feedback';
  return (
    <Note kind="err" role="alert">
      <b>Звернення змінилося на сервері, поки ви {rating ? 'оцінювали відповідь' : 'писали доповнення'}.</b>
      {cur && (
        <span>
          На сервері: {APPEAL_STATE[cur.state].toLowerCase()}, оновлено {asOf(cur.updatedAt)}.
          {cur.supplement ? ` Доповнення: «${cur.supplement}»` : ''}
        </span>
      )}
      <span>{rating ? `Ваша оцінка: ${body?.solved ? 'вирішено' : 'не вирішено'}.` : `Ваше доповнення: «${body?.supplement}»`}</span>
      <span class="row">
        <button class="btn" type="button" onClick={() => void resolveConflict(op.id, 'mine').then(() => sync(true)).then(onDone)}>
          {rating ? 'Оцінити нову відповідь так само' : 'Додати моє до нової версії'}
        </button>
        <button class="btn" type="button" onClick={() => void resolveConflict(op.id, 'server').then(onDone)}>
          Лишити як на сервері
        </button>
      </span>
    </Note>
  );
}

const STATES: AppealState[] = ['received', 'in_review', 'answered'];
function AppealRow({ a, op, att, onChange }: { a: LocalAppeal; op?: OutboxOp; att?: OutboxOp; onChange: () => void }) {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const s = a.status;
  const send = (e: Event) => {
    e.preventDefault();
    if (!s || !a.receipt || text.trim().length < 5) return;
    void enqueueSupplement(a.receipt.id, s.version, text.trim()).then(() => sync(true)).then(onChange);
    setAdding(false);
    setText('');
  };
  return (
    <li class="stack appeal-row" data-appeal={a.opId}>
      <span class="list-main">
        <b class="appeal-no num">{a.receipt ? `№ ${a.receipt.number}` : 'Номера ще немає'}</b>
        <span>
          {APPEAL_CATEGORY[a.category]}{a.summary && `: ${a.summary}`}
        </span>
        <span class="muted small">{a.opId.startsWith('ext-') ? 'Додано за номером і кодом, прийнято' : 'Створено'} {asOf(a.createdAt)}</span>
      </span>
      <div class="row">
        {a.receipt ? (
          <OpPill status="accepted" number={a.receipt.number} />
        ) : op ? (
          <OpPill status={op.status} />
        ) : (
          <span class="pill">{OP_STATUS.cancelled}, підтвердження не отримано</span>
        )}
        {s && <span class="pill">{APPEAL_STATE[s.state]}</span>}
        {s && a.statusFetchedAt && <span class="small muted num">підтверджено сервером {asOf(a.statusFetchedAt)}</span>}
      </div>
      {s && (
        <ol class="trace" aria-hidden="true">
          {STATES.map((x, i) => (
            <li key={x} class={i <= STATES.indexOf(s.state) ? 'done' : ''}>{APPEAL_STATE[x]}</li>
          ))}
        </ol>
      )}
      {s && <Due s={s} />}
      {s && a.receipt && <Answers id={a.receipt.id} s={s} />}
      {a.receipt?.code && (
        <details class="code">
          <summary>Код для іншого пристрою</summary>
          <p><strong class="num">{codeText(a.receipt.code)}</strong></p>
          <p class="small muted">Разом із номером відкриває це звернення на іншому пристрої в розділі «Мої звернення».</p>
        </details>
      )}
      {op && !a.receipt && <OpActions op={op} onChange={onChange} />}
      {att && att.status !== 'accepted' && (
        <p class="row small">
          <Icon name="file" /> Вкладення ще не передане: {OP_STATUS[att.status].toLowerCase()}. {att.message ?? ''}
        </p>
      )}
      {(att?.status === 'accepted' || s?.attachment === 'received') && (
        <p class="row small">
          <Icon name="file" /> Вкладення передане.
        </p>
      )}
      {s?.supplement && <p class="small keep-lines">Доповнення: {s.supplement}</p>}
      {s && a.receipt && !adding && (
        <p>
          <button class="btn quiet" type="button" onClick={() => setAdding(true)}>
            <Icon name="plus" /> Доповнити
          </button>
        </p>
      )}
      {adding && (
        <form class="stack-s" onSubmit={send}>
          <label for={`sup-${a.opId}`} style={{ fontWeight: 600 }}>
            Доповнення до звернення
          </label>
          <textarea
            id={`sup-${a.opId}`}
            class="input"
            required
            minLength={5}
            maxLength={2000}
            value={text}
            onInput={(e) => setText(e.currentTarget.value)}
          />
          <p class="row">
            <button class="btn primary" type="submit">
              Надіслати доповнення
            </button>
            <button class="btn" type="button" onClick={() => setAdding(false)}>
              Скасувати
            </button>
          </p>
        </form>
      )}
    </li>
  );
}
