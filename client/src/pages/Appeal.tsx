import { useEffect, useRef, useState } from 'preact/hooks';
import type { AppealCategory, AppealReceipt } from '../../../server/src/contract.ts';
import { ApiFailure, postDirect } from '../core/api.ts';
import { ACCEPT, checkFile, compressImage, kb } from '../core/attachments.ts';
import { announce, emit } from '../core/bus.ts';
import { APPEAL_CATEGORY, codeText, REQUIRED_BLOCKS } from '../core/content.ts';
import { db, type Draft } from '../core/db.ts';
import { useExtra } from '../core/extras.ts';
import { rule, useForm } from '../core/form.ts';
import { caps } from '../core/params.ts';
import { requestPersist } from '../core/pwa.ts';
import { runtime } from '../core/runtime.ts';
import { patchSettings, settings } from '../core/settings.ts';
import { useStore } from '../core/store.ts';
import { outbox, registerBackgroundSync, sync } from '../core/sync-runtime.ts';
import { asOf } from '../core/time.ts';
import { enqueueAppeal, release } from '../sync/outbox.ts';
import { Field, RequiredBlocks } from '../ui/Field.tsx';
import { Icon } from '../ui/icons.tsx';
import { Disabled, Note, OpPill } from '../ui/parts.tsx';
import { useField } from '../ui/use-field.ts';

type K = 'category' | 'description' | 'address' | 'contact';
const EMPTY: Record<K, string> = { category: '', description: '', address: '', contact: '' };
const RULES = {
  category: rule.choice('Оберіть категорію.'),
  description: rule.text('Опис', 20, 4000),
  address: rule.text('Адреса', 5, 300),
  contact: rule.text('Контакт', 5, 120),
};
const FIELDS = Object.keys(RULES) as K[];
const DRAFT_ID = 'appeal';

type Direct =
  | { state: 'idle' }
  | { state: 'sending' }
  | { state: 'accepted'; number: string; code: string }
  | { state: 'failed'; message: string };
type File2 = { name: string; blob: Blob; original: number; compressed: boolean };

export default function Appeal() {
  const f = useForm<K>('appeal', EMPTY, RULES);
  useField('none');
  const keep = useStore(settings, (s) => s.keepDrafts);
  const mode = useStore(runtime, (r) => r.mode);
  const extra = useExtra('form-extras');
  const [file, setFile] = useState<File2 | null>(null);
  const [pending, setPending] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [draftAt, setDraftAt] = useState<number | null>(null);
  const [persist, setPersist] = useState<string | null>(null);
  const [opId, setOpId] = useState<string | null>(null);
  const [direct, setDirect] = useState<Direct>({ state: 'idle' });
  const [blocked, setBlocked] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const loadedDraft = useRef(false);
  // Ключ прямого подання живе, доки не змінився вміст: повтор після збою не створить дубліката.
  const directKey = useRef<{ key: string; body: string } | null>(null);

  // Відновлення чернетки. Обов'язкові блоки й форма від IndexedDB не залежать.
  useEffect(() => {
    if (!caps.drafts) return;
    void db()
      .then((d) => d.get('drafts', DRAFT_ID))
      .then((d) => {
        // Користувач уже почав вводити — не перезаписуємо його текст.
        if (d && !f.touched.current.size) {
          f.setValues({ ...EMPTY, ...(d.values as Record<K, string>) });
          if (d.attachment) setFile({ name: d.attachment.name, blob: d.attachment.blob, original: d.attachment.blob.size, compressed: false });
          setDraftAt(d.updatedAt);
          // Повернене на виправлення: зауваження сервера одразу біля полів.
          if (d.errors) {
            f.serverErrors(d.errors);
            if (!keep) void db().then((x) => x.delete('drafts', DRAFT_ID));
          }
        }
      })
      .catch(() => undefined)
      .finally(() => (loadedDraft.current = true));
  }, []);

  // Готовність критичної форми: форма та всі сім блоків у DOM і інтерактивні.
  useEffect(() => {
    if (document.querySelectorAll('[data-required-block]').length === REQUIRED_BLOCKS.length) performance.mark('critical-form-ready');
  }, []);

  const saveDraft = async () => {
    const d: Draft = {
      id: DRAFT_ID,
      form: 'appeal',
      values: f.values,
      attachment: file ? { name: file.name, type: file.blob.type, blob: file.blob } : null,
      updatedAt: Date.now(),
    };
    await (await db()).put('drafts', d);
    setDraftAt(d.updatedAt);
  };

  // Автозбереження з debounce і лише за явної згоди.
  useEffect(() => {
    if (!caps.drafts || !keep || !loadedDraft.current || opId) return;
    if (!Object.values(f.values).some(Boolean) && !file) return;
    const t = setTimeout(() => void saveDraft().catch(() => setDraftAt(null)), 600);
    return () => clearTimeout(t);
  }, [f.values, file, keep, opId]);

  const toggleKeep = async (yes: boolean) => {
    patchSettings({ keepDrafts: yes });
    if (!yes) {
      await (await db()).delete('drafts', DRAFT_ID).catch(() => undefined);
      setDraftAt(null);
      setPersist(null);
      return;
    }
    const p = await requestPersist();
    setPersist(p === 'granted' ? null : 'Браузер може сам очистити локальне сховище, якщо на пристрої бракуватиме місця. Не відкладайте подання надовго.');
  };
  const removeLocal = async () => {
    await (await db()).delete('drafts', DRAFT_ID).catch(() => undefined);
    f.reset(EMPTY);
    setFile(null);
    setDraftAt(null);
    announce('Локальну чернетку видалено.');
  };

  const onFile = (x: File | undefined) => {
    setFileError(null);
    setPending(null);
    if (!x) return;
    const e = checkFile(x);
    if (e) return setFileError(e);
    // Стискаємо тільки з дозволу: спершу питаємо.
    if (mode !== 'full' && x.type.startsWith('image/') && x.size > 200_000) return setPending(x);
    setFile({ name: x.name, blob: x, original: x.size, compressed: false });
  };
  const answerCompress = async (yes: boolean) => {
    const x = pending!;
    setPending(null);
    const c = yes ? await compressImage(x).catch(() => null) : null;
    const ext = c?.type === 'image/webp' ? 'webp' : 'jpg';
    setFile(c ? { name: x.name.replace(/\.\w+$/, `.${ext}`), blob: c, original: x.size, compressed: true } : { name: x.name, blob: x, original: x.size, compressed: false });
  };

  const input = () => ({
    category: f.values.category as AppealCategory,
    description: f.values.description.trim(),
    address: f.values.address.trim(),
    contact: f.values.contact.trim(),
  });

  const submit = async (e: Event, hold = false) => {
    e.preventDefault();
    setBlocked(null);
    if (!f.validate()) return;
    if (caps.outbox) {
      try {
        const id = await enqueueAppeal(input(), file && { blob: file.blob, name: file.name }, { hold });
        setOpId(id);
        await (await db()).delete('drafts', DRAFT_ID);
        setDraftAt(null);
        void registerBackgroundSync();
        if (!hold) void sync(true);
        else announce('Збережено на пристрої. Звернення ще не передано.');
      } catch {
        // Без IndexedDB черги немає: чесно пробуємо надіслати напряму.
        await sendDirect();
      }
      return;
    }
    // Чернетка лишається на пристрої тільки за згодою користувача.
    if (caps.drafts && keep)
      await saveDraft().then(
        () => emit('appeal-saved', { opId: 'direct' }),
        () => undefined,
      );
    await sendDirect();
  };

  const sendDirect = async () => {
    setDirect({ state: 'sending' });
    const body = { ...input(), attachmentExpected: !!file };
    const sig = JSON.stringify(body);
    if (directKey.current?.body !== sig) directKey.current = { key: crypto.randomUUID(), body: sig };
    try {
      const r = await postDirect<AppealReceipt>('/api/appeals', body, directKey.current.key);
      if (file) await postDirect(`/api/appeals/${r.id}/attachments`, file.blob).catch(() => setBlocked('Текст прийнято, але вкладення передати не вдалося.'));
      setDirect({ state: 'accepted', number: r.number, code: r.code });
      emit('appeal-accepted', { opId: 'direct', number: r.number });
      announce(`Звернення прийнято сервером, номер ${r.number}.`);
      if (caps.drafts) await (await db()).delete('drafts', DRAFT_ID).catch(() => undefined);
    } catch (err) {
      const fail = err as ApiFailure;
      if (fail.body?.fields) f.serverErrors(fail.body.fields);
      setDirect({ state: 'failed', message: fail.message });
    }
  };

  if (opId) return <Submitted opId={opId} onNew={() => { setOpId(null); f.reset(EMPTY); setFile(null); }} />;
  if (direct.state === 'accepted')
    return (
      <div class="stack">
        <section class="bleed sky blue ticket">
          <h1 tabIndex={-1}>Звернення прийнято</h1>
          <p><OpPill status="accepted" number={direct.number} /></p>
          <TicketNumber number={direct.number} code={direct.code} />
        </section>
        {blocked && <Note kind="wait">{blocked}</Note>}
        <p><button class="btn" type="button" onClick={() => { setDirect({ state: 'idle' }); f.reset(EMPTY); setFile(null); directKey.current = null; }}>Подати ще одне</button></p>
      </div>
    );

  const Hints = extra.status === 'ready' ? extra.mod.CategoryHints : null;
  const Art = extra.status === 'ready' ? extra.mod.BlockArt : null;
  const Suggest = extra.status === 'ready' ? extra.mod.AddressSuggest : null;
  const sending = direct.state === 'sending';
  const filled = FIELDS.filter((k) => !RULES[k](f.values[k])).length;

  return (
    <div class="bleed sky blue appeal">
      <div class="poster-head">
        <div>
          <h1 tabIndex={-1}>Нове звернення</h1>
          <p class="lead">Чотири поля. Сервер підтвердить отримання номером, і лише тоді звернення вважається поданим.</p>
        </div>
      </div>
      {mode === 'offline' && (
        <Note kind="off" role="status">
          Зв’язку із сервером немає. Форма працює: звернення збережеться на пристрої й буде передане, щойно сервер відповість.
        </Note>
      )}
      <div class="cols form-cols">
        <form class="form" ref={f.ref} noValidate onSubmit={(e) => void submit(e)} aria-labelledby="form-title">
          <div class="stack-s">
            <h2 id="form-title">Дані звернення</h2>
            <p class="filled">
              <span>Заповнено {filled} з {FIELDS.length} обов’язкових полів</span>
              <i aria-hidden="true">{FIELDS.map((k, i) => <span key={k} class={i < filled ? 'on' : ''} />)}</i>
            </p>
          </div>
          <Field id="appeal-category" label="Категорія" required error={f.errors.category}>
            <select class="input" required {...f.bind('category')}>
              <option value="">Оберіть зі списку</option>
              {Object.entries(APPEAL_CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          {Hints && f.values.category && <Hints category={f.values.category as AppealCategory} />}
          <Field id="appeal-description" label="Опис проблеми" required hint="Що сталося, коли почалося, скількох людей стосується. Від 20 символів." hintId="d-h" error={f.errors.description}>
            <textarea class="input" required maxLength={4000} {...f.bind('description', 'd-h')} />
          </Field>
          <Field id="appeal-address" label="Адреса або населений пункт" required error={f.errors.address}>
            <input class="input" required maxLength={300} autocomplete="street-address" {...f.bind('address')} />
          </Field>
          {Suggest && <Suggest value={f.values.address} onPick={(v: string) => f.set('address', v)} />}
          <Field id="appeal-contact" label="Контакт для відповіді" required hint="Телефон або електронна пошта. У прототипі не вводьте справжніх даних." hintId="c-h" error={f.errors.contact}>
            <input class="input" required maxLength={120} autocomplete="off" autocapitalize="none" spellcheck={false} {...f.bind('contact', 'c-h')} />
          </Field>

          <div class="field">
            <label for="appeal-file">Фото або документ <span class="muted">(за бажанням)</span></label>
            <span class="hint" id="file-h">WebP, JPEG, PNG або PDF до 8 МБ. За слабкого зв’язку спершу піде текст, а файл довантажиться пізніше.</span>
            {file ? (
              <div class="file">
                <span class="pill"><Icon name="file" /> {file.name}, {kb(file.blob.size)}</span>
                {file.compressed && <span class="small muted">стиснено з {kb(file.original)}</span>}
                <button class="btn quiet" type="button" onClick={() => setFile(null)}>Прибрати файл</button>
              </div>
            ) : (
              <p class="file">
                <input ref={fileRef} id="appeal-file" class="vh" type="file" accept={ACCEPT} aria-describedby="file-h" onChange={(e) => { onFile(e.currentTarget.files?.[0]); e.currentTarget.value = ''; }} />
                <button class="btn" type="button" tabIndex={-1} aria-hidden="true" onClick={() => fileRef.current?.click()}><Icon name="file" /> Обрати файл</button>
              </p>
            )}
            {pending && (
              <Note kind="info" role="status">
                <span>Фото займає {kb(pending.size)}. Стиснути його на пристрої перед передаванням? Зменшиться роздільна здатність.</span>
                <span class="row">
                  <button class="btn" type="button" onClick={() => void answerCompress(true)}>Стиснути</button>
                  <button class="btn" type="button" onClick={() => void answerCompress(false)}>Лишити оригінал</button>
                </span>
              </Note>
            )}
            {fileError && <span class="field-error" role="alert"><Icon name="alert" /> {fileError}</span>}
          </div>

          {caps.drafts && (
            <div class="stack-s">
              <label class="check agree">
                <input type="checkbox" checked={keep} onChange={(e) => void toggleKeep(e.currentTarget.checked)} />
                <span>Зберігати чернетку на цьому пристрої<br /><span class="hint">Текст, адреса й контакт лишаться в цьому браузері до подання або видалення.</span></span>
              </label>
              {persist && <Note kind="wait">{persist}</Note>}
              {draftAt && (
                <p class="row">
                  <span class="pill" data-testid="draft"><Icon name="device" /> Чернетка, збережено {asOf(draftAt)}</span>
                  <button class="btn quiet" type="button" onClick={() => void removeLocal()}>Видалити локальні дані</button>
                </p>
              )}
            </div>
          )}

          {direct.state === 'failed' && (
            <Note kind="err" role="alert">
              <b>Звернення не прийнято.</b>
              <span>{direct.message} {caps.drafts && keep ? 'Чернетка лишилася на пристрої.' : 'Текст лишився у формі, але після закриття сторінки зникне.'}</span>
            </Note>
          )}
          <p class="actions">
            <button class="btn primary big" type="submit" disabled={sending}>
              <Icon name="send" /> {sending ? 'Надсилається…' : direct.state === 'failed' ? 'Надіслати ще раз' : 'Подати звернення'}
            </button>
            {caps.outbox && (
              <button class="btn" type="button" onClick={(e) => void submit(e, true)}>
                <Icon name="device" /> Зберегти й подати пізніше
              </button>
            )}
          </p>
        </form>

        <aside class="stack know" aria-labelledby="info-title">
          <h2 id="info-title">Що варто знати перед поданням</h2>
          {/* Місце під малюнки є, щойно вони дозволені: блоки не зсуваються, коли ті завантажаться. */}
          <RequiredBlocks blocks={REQUIRED_BLOCKS} art={extra.status === 'off' ? undefined : (id) => (Art ? <Art id={id} /> : <span class="art" />)} />
          <Disabled id="form-extras" what="Ілюстровані підказки" />
        </aside>
      </div>
    </div>
  );
}

/** Стан щойно поданого звернення. «Прийнято» з'являється лише з номером від сервера. */
function Submitted({ opId, onNew }: { opId: string; onNew: () => void }) {
  const ops = useStore(outbox);
  const op = ops.find((o) => o.id === opId);
  const att = ops.find((o) => o.dependsOn === opId);
  const h = useRef<HTMLHeadingElement>(null);
  useEffect(() => h.current?.focus(), []);
  const st = op?.status ?? 'queued';
  const title = st === 'accepted' ? 'Звернення прийнято сервером' : st === 'error' || st === 'conflict' ? 'Потрібна ваша дія' : 'Звернення збережено, сервер ще не підтвердив';
  const bad = st === 'error' || st === 'conflict';
  // Відмова сервера стається під час передавання: на пристрої звернення збережено.
  const stage = st === 'accepted' ? 3 : st === 'sending' || bad ? 2 : st === 'queued' ? 1 : 0;
  return (
    <div class="stack-l">
      <section class="bleed sky blue ticket">
        <h1 tabIndex={-1} ref={h}>{title}</h1>
        <p><OpPill status={st} number={op?.receipt?.number} /></p>
        {op?.receipt?.number && <TicketNumber number={op.receipt.number} code={op.receipt.code} />}
      </section>
      <section class="stack">
        <ol class="steps across" aria-label="Етапи передавання">
          {['Збережено на пристрої', 'Очікує передавання', 'Надсилається', 'Прийнято сервером'].map((t, i) => (
            <li key={t} class={i < stage || st === 'accepted' ? 'done' : i === stage ? (bad ? 'bad' : 'now') : ''}>
              <Icon name={i < stage || st === 'accepted' ? 'check' : bad && i === stage ? 'alert' : STEP_ICON[i]!} />
              <span>
                {t}
                {i === 3 && op?.receipt?.number ? ` № ${op.receipt.number}` : ''}
              </span>
            </li>
          ))}
        </ol>
        {op?.message && st !== 'accepted' && <Note kind={st === 'error' ? 'err' : 'wait'}>{op.message}</Note>}
        {att && att.status !== 'accepted' && <Note kind="wait" icon="file">Вкладення ще не передане. Воно довантажиться окремо, коли зв’язок дозволить.</Note>}
        {att?.status === 'accepted' && <Note kind="ok" icon="file">Вкладення передано.</Note>}
        {st === 'saved' && <p><button class="btn primary" type="button" onClick={() => void release(opId).then(() => sync(true))}>Подати зараз</button></p>}
        {(st === 'queued' || st === 'sending') && <p class="muted">Сторінку можна закрити: звернення чекає на пристрої й піде, коли ви знову відкриєте застосунок і буде зв’язок.</p>}
      </section>
      <p class="row">
        <a class="btn" href="/zvernennia">Мої звернення</a>
        <button class="btn quiet" type="button" onClick={onNew}>Подати ще одне</button>
      </p>
      <RequiredBlocks blocks={REQUIRED_BLOCKS.filter((b) => b.id === 'statuses' || b.id === 'contacts')} />
    </div>
  );
}

// Недосягнутий етап — порожнє коло: сіра галочка читалася б як уже пройдений.
const STEP_ICON = ['device', 'clock', 'send', 'ring'];

/** Номер є лише у відповіді сервера, тому цей блок з'являється тільки після підтвердження. */
function TicketNumber({ number, code }: { number: string; code?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard?.writeText(code ? `${number}, код ${codeText(code)}` : number).then(() => {
      setCopied(true);
      announce(code ? 'Номер і код скопійовано.' : 'Номер скопійовано.');
    }, () => undefined);
  return (
    <div class="stack-s">
      <div class="ticket-no">
        <strong>{number}</strong>
        {'clipboard' in navigator && (
          <button class="btn" type="button" onClick={copy}>
            <Icon name={copied ? 'check' : 'copy'} /> {copied ? 'Скопійовано' : code ? 'Скопіювати номер і код' : 'Скопіювати номер'}
          </button>
        )}
      </div>
      {code && (
        <>
          <p>Код: <strong class="num">{codeText(code)}</strong></p>
          <p class="muted">Збережіть номер і код: разом вони відкриють звернення на іншому пристрої.</p>
        </>
      )}
    </div>
  );
}
