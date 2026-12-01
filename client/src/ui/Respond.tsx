import { useEffect, useRef, useState } from 'preact/hooks';
import type { HelpRequest, ResponseReceipt } from '../../../server/src/contract.ts';
import { ApiFailure, postDirect } from '../core/api.ts';
import { announce, emit } from '../core/bus.ts';
import { rule, useForm } from '../core/form.ts';
import { caps } from '../core/params.ts';
import { registerBackgroundSync, sync } from '../core/sync-runtime.ts';
import { newMine, putMine } from '../sync/my-help.ts';
import { enqueueResponse } from '../sync/outbox.ts';
import { Field } from './Field.tsx';
import { Icon } from './icons.tsx';
import { Note } from './parts.tsx';

type K = 'message' | 'contact';

/** Відгук на чужий запит: контакт бачить лише автор, і лише доки запит відкритий. */
export function Respond({ to, onClose }: { to: HelpRequest; onClose: () => void }) {
  const f = useForm<K>('reply', { message: '', contact: '' }, { message: rule.text('Повідомлення', 5, 500), contact: rule.text('Контакт', 5, 120) });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Той самий зміст іде з тим самим ключем: повтор після збою не створить другого відгуку.
  const direct = useRef<{ key: string; sig: string } | null>(null);
  useEffect(() => f.ref.current?.querySelector<HTMLElement>('textarea')?.focus(), []);
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!f.validate()) return;
    const body = { message: f.values.message.trim(), contact: f.values.contact.trim() };
    setError(null);
    setBusy(true);
    try {
      if (caps.outbox) {
        await enqueueResponse(to, body);
        announce('Відгук збережено, чекає на передавання.');
        void registerBackgroundSync();
        void sync(true);
      } else {
        const sig = JSON.stringify(body);
        if (direct.current?.sig !== sig) direct.current = { key: crypto.randomUUID(), sig };
        const r = await postDirect<ResponseReceipt>(`/api/help-requests/${to.id}/responses`, body, direct.current.key);
        announce(`Відгук прийнято, номер ${r.number}.`);
        if (caps.drafts) {
          const { id, number, acceptedAt, secret } = r;
          await putMine({ ...newMine({ opId: crypto.randomUUID(), role: 'helper', requestId: to.id, kind: to.kind, title: to.title }), receipt: { id, number, acceptedAt, secret } });
          emit('help-updated');
        }
      }
      onClose();
    } catch (x) {
      const fail = x as ApiFailure;
      if (fail.body?.fields) f.serverErrors(fail.body.fields);
      setError(fail.message);
      setBusy(false);
    }
  };
  return (
    <form class="form reply" ref={f.ref} noValidate aria-label={`Відгук: ${to.title}`} onSubmit={(e) => void submit(e)}>
      {to.seeded && <Note kind="info">Демо-запит: справжнього автора немає, тож ваш контакт не зберігається, а згода імітується через хвилину.</Note>}
      <Field id="reply-message" label={to.kind === 'need' ? 'Чим і коли допоможете' : 'Що вам потрібно'} required error={f.errors.message}>
        <textarea class="input" maxLength={500} {...f.bind('message')} />
      </Field>
      <Field id="reply-contact" label="Ваш контакт" required hint="Побачить лише автор запиту. Після закриття запиту його буде стерто. У прототипі не вводьте справжніх даних." hintId="rc-h" error={f.errors.contact}>
        <input class="input" maxLength={120} autocomplete="off" {...f.bind('contact', 'rc-h')} />
      </Field>
      <p class="small muted">Зустрічайтеся в людному місці, не переказуйте грошей наперед, не передавайте документів.</p>
      {error && <Note kind="err" role="alert">Відгук не прийнято. {error}</Note>}
      <p class="actions">
        <button class="btn primary" type="submit" disabled={busy}><Icon name="send" /> Надіслати відгук</button>
        <button class="btn" type="button" onClick={onClose}>Скасувати</button>
      </p>
    </form>
  );
}
