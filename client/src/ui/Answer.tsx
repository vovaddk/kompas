import { useEffect, useRef, useState } from 'preact/hooks';
import type { AppealStatus } from '../../../server/src/contract.ts';
import { ApiFailure, apiPost, postDirect } from '../core/api.ts';
import { announce, emit } from '../core/bus.ts';
import { db, type LocalAppeal } from '../core/db.ts';
import { caps } from '../core/params.ts';
import { outbox, sync } from '../core/sync-runtime.ts';
import { useStore } from '../core/store.ts';
import { asOf, dayTitle, kyivNow } from '../core/time.ts';
import { enqueueFeedback } from '../sync/outbox.ts';
import { Field } from './Field.tsx';
import { Icon } from './icons.tsx';
import { Note, OpPill } from './parts.tsx';

/** Збережений раніше стан відповідей не мав. */
export const answersOf = (s: AppealStatus | null) => s?.answers ?? [];

export function Due({ s }: { s: AppealStatus }) {
  if (s.state === 'answered' || !s.dueAt) return null;
  const late = Date.parse(s.dueAt) < Date.now();
  const day = dayTitle(kyivNow(Date.parse(s.dueAt)).date).toLowerCase();
  return <p class="small">{late ? `Строк відповіді минув: ${day}.` : `Відповідь має бути до: ${day}.`}</p>;
}

/** Відповіді сервера та «Вирішено / Не вирішено». Оцінка йде тією самою чергою, що й звернення. */
export function Answers({ id, s }: { id: string; s: AppealStatus }) {
  const ops = useStore(outbox);
  const op = ops.find((o) => o.kind === 'feedback' && o.status !== 'accepted' && o.path.includes(id));
  const [asking, setAsking] = useState(false);
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const no = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const was = useRef(false);
  // Кнопка, яку натиснули, зникає: фокус іде за людиною, а не на початок сторінки.
  useEffect(() => {
    if (asking) area.current?.focus();
    else if (was.current) (no.current ?? box.current)?.focus();
    was.current = asking;
  }, [asking]);
  const list = answersOf(s);
  if (!list.length) return null;
  const open = s.state === 'answered' && list.at(-1)!.solved === null && !op;

  const send = async (solved: boolean) => {
    const comment = solved ? '' : why.trim();
    setBusy(true);
    setError(null);
    try {
      if (caps.outbox) {
        await enqueueFeedback(id, s.version, { solved, comment });
        announce('Оцінку збережено, чекає на передавання.');
        void sync(true);
      } else {
        await postDirect(`/api/appeals/${id}/feedback`, { version: s.version, solved, comment });
        emit('appeal-updated');
      }
      setAsking(false);
      setWhy('');
    } catch (e) {
      // Застаріла версія: показуємо новий стан, інакше кожна спроба дала б те саме.
      if ((e as ApiFailure).status === 409) emit('appeal-updated');
      setError((e as ApiFailure).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="answers stack-s" ref={box} tabIndex={-1}>
      {list.map((a, i) => (
        <section key={a.at} class="answer" aria-label={list.length > 1 ? `Відповідь ${i + 1}` : 'Відповідь'}>
          <p class="row small">
            <b>Відповідь</b>
            <span class="muted num">{asOf(a.at)}</span>
            <span class="demo">демонстраційна</span>
            {a.solved !== null && (
              <span class={`pill ${a.solved ? 'ok' : 'wait'}`}>
                <Icon name={a.solved ? 'check' : 'sync'} /> {a.solved ? 'Ви підтвердили: вирішено' : 'Не вирішено, повернено на розгляд'}
              </span>
            )}
          </p>
          <p>{a.text}</p>
        </section>
      ))}
      {op && op.status !== 'conflict' && (
        <p class="row small">
          Ваша оцінка: <OpPill status={op.status} />
        </p>
      )}
      {error && <Note kind="err" role="alert">Оцінку не прийнято. {error}</Note>}
      {open && !asking && (
        <div class="stack-s">
          <p><b>Проблему вирішено?</b></p>
          <p class="row">
            <button class="btn" type="button" disabled={busy} onClick={() => void send(true)}>
              <Icon name="check" /> Вирішено
            </button>
            <button ref={no} class="btn" type="button" disabled={busy} onClick={() => setAsking(true)}>
              Не вирішено
            </button>
          </p>
        </div>
      )}
      {open && asking && (
        <form
          class="stack-s"
          onSubmit={(e) => {
            e.preventDefault();
            void send(false);
          }}
        >
          <label for={`why-${id}`} style={{ fontWeight: 600 }}>
            Що лишилося невирішеним <span class="muted">(за бажанням)</span>
          </label>
          <textarea ref={area} id={`why-${id}`} class="input" maxLength={1000} value={why} onInput={(e) => setWhy(e.currentTarget.value)} />
          <p class="row">
            <button class="btn primary" type="submit" disabled={busy}>Повернути на розгляд</button>
            <button class="btn" type="button" onClick={() => setAsking(false)}>Скасувати</button>
          </p>
        </form>
      )}
    </div>
  );
}

/** Звернення, подане з іншого пристрою: номер і код разом. */
export function Lookup({ onFound }: { onFound: () => void }) {
  const [number, setNumber] = useState('');
  const [code, setCode] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: Event) => {
    e.preventDefault();
    const bad: Record<string, string> = {};
    if (!/^ЗВ-\d{4}-\d{6}$/i.test(number.trim())) bad.number = 'Номер має вигляд ЗВ-2026-000001.';
    if (code.replace(/\D/g, '').length !== 10) bad.code = 'Код складається з десяти цифр.';
    setFields(bad);
    setError(null);
    if (Object.keys(bad).length) return void document.getElementById(bad.number ? 'look-number' : 'look-code')?.focus();
    setBusy(true);
    try {
      const s = await apiPost<AppealStatus>('/api/appeals/lookup', { number: number.trim().toUpperCase(), code: code.replace(/\D/g, '') });
      const d = await db();
      const known = (await d.getAll('appeals')).find((a) => a.receipt?.id === s.id);
      const rec: LocalAppeal = {
        opId: known?.opId ?? `ext-${s.id}`,
        category: s.category,
        summary: known?.summary ?? '',
        createdAt: known?.createdAt ?? Date.parse(s.acceptedAt),
        receipt: { id: s.id, number: s.number, acceptedAt: s.acceptedAt, code: code.replace(/\D/g, '') },
        status: s,
        statusFetchedAt: Date.now(),
      };
      await d.put('appeals', rec);
      announce(`Звернення ${s.number} додано.`);
      setNumber('');
      setCode('');
      onFound();
    } catch (x) {
      const f = x as ApiFailure;
      if (f.body?.fields) setFields(f.body.fields);
      setError(f.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details class="lookup">
      <summary>Звернення з іншого пристрою</summary>
      <form class="form" noValidate onSubmit={(e) => void submit(e)}>
        <p class="muted">Номер і код є на екрані поданого звернення. Без коду звернення не відкрити: так його не побачать сторонні.</p>
        <Field id="look-number" label="Номер" required error={fields.number}>
          <input id="look-number" class="input" autocomplete="off" spellcheck={false} placeholder="ЗВ-2026-000001" aria-invalid={fields.number ? 'true' : 'false'} aria-describedby={fields.number ? 'look-number-e' : undefined} value={number} onInput={(e) => setNumber(e.currentTarget.value)} />
        </Field>
        <Field id="look-code" label="Код" required error={fields.code}>
          <input id="look-code" class="input" inputMode="numeric" autocomplete="off" maxLength={14} aria-invalid={fields.code ? 'true' : 'false'} aria-describedby={fields.code ? 'look-code-e' : undefined} value={code} onInput={(e) => setCode(e.currentTarget.value)} />
        </Field>
        {error && <Note kind="err" role="alert">{error}</Note>}
        <p class="actions">
          <button class="btn primary" type="submit" disabled={busy}>{busy ? 'Шукаємо…' : 'Відкрити звернення'}</button>
        </p>
      </form>
    </details>
  );
}
