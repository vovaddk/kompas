import { useEffect, useRef, useState } from 'preact/hooks';
import type { HelpState, MyHelp, MyResponse, ResponseState } from '../../../server/src/contract.ts';
import { apiGet, ApiFailure } from '../core/api.ts';
import { on } from '../core/bus.ts';
import { pollMs, runtime } from '../core/runtime.ts';
import { useStore } from '../core/store.ts';
import { outbox, sync } from '../core/sync-runtime.ts';
import { asOf } from '../core/time.ts';
import { cancel, enqueueHelpAction, retry } from '../sync/outbox.ts';
import { dropMine, isFinal, listMine, patchMine, type LocalHelp } from '../sync/my-help.ts';
import type { OutboxOp } from '../sync/types.ts';
import { Icon } from './icons.tsx';
import { Note, OpPill } from './parts.tsx';

const STATE: Record<HelpState, string> = { open: 'Відкрито', done: 'Виконано', withdrawn: 'Знято', expired: 'Строк минув' };
const REPLY: Record<ResponseState, string> = { sent: 'Відгук чекає на вас', agreed: 'Домовилися', declined: 'Ви відмовилися' };
const ANSWER: Record<ResponseState, string> = {
  sent: 'Автор ще не відповів. Ваш контакт у нього є.',
  agreed: 'Автор погодився й зв’яжеться з вами сам.',
  declined: 'Автор відмовився: допомога вже не потрібна.',
};

async function refreshOne(h: LocalHelp) {
  if (!h.receipt) return;
  const path = h.role === 'author' ? `/api/help-requests/${h.receipt.id}` : `/api/help-responses/${h.receipt.id}`;
  const r = await apiGet<MyHelp | MyResponse>(path, { headers: { 'x-secret': h.receipt.secret } });
  await patchMine(h.opId, { status: r.data, statusFetchedAt: Date.now() });
}

/** Власні запити й відгуки: з пам'яті пристрою одразу, потім із сервера. */
export function useMine() {
  const [items, setItems] = useState<LocalHelp[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    const all = await listMine().catch(() => [] as LocalHelp[]);
    setItems(all);
    return all;
  };
  const refresh = async (whole = false) => {
    setError(null);
    try {
      // Послідовно: один пристрій не створює пачки паралельних запитів.
      for (const h of await load()) if (h.receipt && (whole || !isFinal(h))) await refreshOne(h).catch(async (e: ApiFailure) => {
        if (e.status !== 404) throw e;
        await patchMine(h.opId, { gone: true, status: null });
      });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    void refresh();
    const off = [on('help-updated', () => void refresh(true)), on('outbox-changed', () => void load()), on('resync', () => void refresh())];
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
  return { items, error, refresh, load };
}

const phone = (c: string) => (/^\+?[\d\s()-]{7,}$/.test(c.trim()) ? `tel:${c.replace(/[^\d+]/g, '')}` : /^\S+@\S+\.\S+$/.test(c.trim()) ? `mailto:${c.trim()}` : null);

function Stuck({ op }: { op: OutboxOp }) {
  if (op.status === 'accepted') return null;
  return (
    <div class="stack-s">
      <p><OpPill status={op.status} /></p>
      {op.message && <p class="small muted">{op.message}</p>}
      <p class="row">
        {op.status === 'error' && <button class="btn" type="button" onClick={() => void retry(op.id).then(() => sync(true))}>Спробувати ще раз</button>}
        {(op.status === 'error' || op.status === 'queued' || op.status === 'saved') && <button class="btn danger" type="button" onClick={() => void cancel(op.id)}>Скасувати</button>}
      </p>
      {op.attempts > 0 && op.status === 'queued' && <p class="small muted">Якщо скасувати тепер, сервер міг уже отримати дані.</p>}
    </div>
  );
}

function Author({ h, ops }: { h: LocalHelp; ops: readonly OutboxOp[] }) {
  const [closing, setClosing] = useState(false);
  const confirm = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  useEffect(() => {
    if (closing) confirm.current?.focus();
    else if (was.current) (close.current ?? document.getElementById('mine-t'))?.focus();
    was.current = closing;
  }, [closing]);
  const s = h.status as MyHelp | null;
  const pending = h.receipt ? ops.filter((o) => o.kind === 'help-update' && o.status !== 'accepted' && o.path.endsWith(h.receipt!.id)) : [];
  const act = (a: { state: 'done' | 'withdrawn' } | { response: string; decision: 'agreed' | 'declined' }) => {
    setClosing(false);
    void enqueueHelpAction(h.receipt!.id, { secret: h.receipt!.secret, ...a }).then(() => sync(true));
  };
  const busy = pending.some((o) => o.status !== 'error');
  return (
    <>
      {s && (
        <p class="row small">
          <span class="pill">{STATE[s.state]}</span>
          {s.state === 'open' && s.expiresAt && <span>діє до {asOf(s.expiresAt)}</span>}
          {h.statusFetchedAt && <span class="muted num">підтверджено сервером {asOf(h.statusFetchedAt)}</span>}
        </p>
      )}
      {s?.state === 'open' && (s.responses.length ? (
        <ul class="replies">
          {s.responses.map((r) => (
            <li key={r.id} class="stack-s">
              <p class="row small"><b class="num">№ {r.number}</b> <span class="muted num">{asOf(r.createdAt)}</span> <span class={`pill ${r.state === 'agreed' ? 'ok' : r.state === 'sent' ? 'wait' : ''}`}>{REPLY[r.state]}</span></p>
              <p class="keep-lines">{r.message}</p>
              <p>Контакт: {phone(r.contact) ? <a href={phone(r.contact)!}>{r.contact}</a> : <b>{r.contact}</b>}</p>
              {r.state === 'sent' && (
                <p class="row">
                  <button class="btn" type="button" disabled={busy} onClick={() => act({ response: r.id, decision: 'agreed' })}><Icon name="check" /> Домовилися<span class="vh">: відгук {r.number}</span></button>
                  <button class="btn quiet" type="button" disabled={busy} onClick={() => act({ response: r.id, decision: 'declined' })}>Не підходить<span class="vh">: відгук {r.number}</span></button>
                </p>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p class="muted">Відгуків ще немає.</p>
      ))}
      {s && s.state !== 'open' && s.responses.length > 0 && <p class="small muted">Відгуків було: {s.responses.length}. Контакти стерто.</p>}
      {pending.map((o) => <Stuck key={o.id} op={o} />)}
      {s?.state === 'open' && !busy && (closing ? (
        <Note kind="wait">
          <span>Запит зникне з переліку, а контакти тих, хто відгукнувся, буде стерто на сервері.</span>
          <span class="row">
            <button ref={confirm} class="btn primary" type="button" onClick={() => act({ state: 'done' })}>{h.kind === 'need' ? 'Допомогу отримано' : 'Допомогу надано'}</button>
            <button class="btn" type="button" onClick={() => act({ state: 'withdrawn' })}>Зняти запит</button>
            <button class="btn quiet" type="button" onClick={() => setClosing(false)}>Лишити</button>
          </span>
        </Note>
      ) : (
        <p><button ref={close} class="btn quiet" type="button" onClick={() => setClosing(true)}>Закрити запит<span class="vh">: {h.title}</span></button></p>
      ))}
    </>
  );
}

function Helper({ h }: { h: LocalHelp }) {
  const s = h.status as MyResponse | null;
  if (!s) return null;
  return (
    <>
      <p>{s.requestState !== 'open' && s.state !== 'agreed' ? 'Запит уже закрито.' : s.seeded && s.state === 'sent' ? 'Відгук прийнято. Ваш контакт не збережено.' : s.seeded ? 'Згоду імітовано: справжнього автора немає.' : ANSWER[s.state]}</p>
      {s.seeded && <p class="small muted">Демо-запит: автора немає, згода імітується через хвилину.</p>}
      {h.statusFetchedAt && <p class="small muted num">підтверджено сервером {asOf(h.statusFetchedAt)}</p>}
    </>
  );
}

export function MyHelpList({ items, error, refresh, load }: ReturnType<typeof useMine>) {
  const ops = useStore(outbox);
  const mode = useStore(runtime, (r) => r.mode);
  if (!items?.length) return null;
  return (
    <section class="my-help stack" aria-labelledby="mine-t">
      <div class="row between">
        <h2 id="mine-t" tabIndex={-1}>Мої запити й відгуки</h2>
        <button class="btn quiet" type="button" onClick={() => void refresh(true)}><Icon name="sync" /> Оновити</button>
      </div>
      {(error || mode === 'offline') && <Note kind="off" role="status">{error ?? 'Немає зв’язку.'} Показано останнє підтверджене.</Note>}
      <ul class="list">
        {items.map((h) => {
          const op = ops.find((o) => o.id === h.opId);
          return (
            <li key={h.opId} class="stack-s" data-mine={h.role}>
              <p class="small muted">{h.role === 'author' ? (h.kind === 'need' ? 'Ваш запит' : 'Ваша пропозиція') : 'Ваш відгук'} <span class="num">{h.receipt ? `№ ${h.receipt.number}` : ''}</span></p>
              <b>{h.title}</b>
              {!h.receipt && (op ? <Stuck op={op} /> : <p class="small">Скасовано, підтвердження не отримано.</p>)}
              {h.gone && <p class="small">На сервері цього запису вже немає.</p>}
              {h.receipt && !h.gone && (h.role === 'author' ? <Author h={h} ops={ops} /> : <Helper h={h} />)}
              {(isFinal(h) || (!h.receipt && !op)) && (
                <p><button class="btn quiet" type="button" onClick={() => void dropMine(h.opId).then(load)}>Прибрати з пристрою<span class="vh">: {h.title}</span></button></p>
              )}
            </li>
          );
        })}
      </ul>
      <p class="small muted">Ці записи є лише на цьому пристрої. Після видалення локальних даних керувати запитом не вийде.</p>
    </section>
  );
}
