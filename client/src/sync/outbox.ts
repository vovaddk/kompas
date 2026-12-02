import type {
  AppealInput,
  HelpAction,
  HelpInput,
  HelpRequest,
  ResponseInput,
} from '../../../server/src/contract.ts';
import { emit } from '../core/bus.ts';
import { db } from '../core/db.ts';
import { mineKey, newMine } from './my-help.ts';
import type { OutboxOp } from './types.ts';

type New = Pick<OutboxOp, 'kind' | 'method' | 'path' | 'body' | 'priority'> & Partial<OutboxOp>;

function make(o: New): OutboxOp {
  return {
    id: crypto.randomUUID(),
    status: 'queued',
    createdAt: Date.now(),
    attempts: 0,
    nextAttemptAt: 0,
    ...o,
  };
}

/** Звернення й вкладення — окремі операції з власними Idempotency-Key. Запис атомарний. */
export async function enqueueAppeal(
  input: Omit<AppealInput, 'attachmentExpected'>,
  file: { blob: Blob; name: string } | null,
  o: { hold?: boolean } = {},
): Promise<string> {
  const op = make({
    kind: 'appeal',
    method: 'POST',
    path: '/api/appeals',
    body: { ...input, attachmentExpected: !!file },
    priority: 0,
    status: o.hold ? 'saved' : 'queued',
  });
  const d = await db();
  const tx = d.transaction(['outbox', 'appeals'], 'readwrite');
  await tx.objectStore('outbox').put(op);
  if (file)
    await tx.objectStore('outbox').put(
      make({
        kind: 'attachment',
        method: 'POST',
        path: '/api/appeals/{appealId}/attachments',
        body: null,
        blob: file.blob,
        fileName: file.name,
        dependsOn: op.id,
        priority: 5,
        createdAt: op.createdAt + 1,
        status: o.hold ? 'saved' : 'queued',
      }),
    );
  await tx.objectStore('appeals').put({
    opId: op.id,
    category: input.category,
    summary: input.description.slice(0, 80),
    createdAt: op.createdAt,
    receipt: null,
    status: null,
    statusFetchedAt: null,
  });
  await tx.done;
  emit('outbox-changed');
  emit('appeal-saved', { opId: op.id });
  return op.id;
}

export async function enqueueHelp(input: HelpInput): Promise<string> {
  const op = make({
    kind: 'help',
    method: 'POST',
    path: '/api/help-requests',
    body: input,
    priority: 1,
  });
  await putWithMine(
    op,
    newMine({ opId: op.id, role: 'author', requestId: null, kind: input.kind, title: input.title }),
  );
  return op.id;
}

/** Операція та запис про неї з'являються разом: секрет із відповіді сервера матиме куди лягти. */
async function putWithMine(op: OutboxOp, mine: ReturnType<typeof newMine>) {
  const tx = (await db()).transaction(['outbox', 'kv'], 'readwrite');
  await tx.objectStore('outbox').put(op);
  await tx.objectStore('kv').put(mine, mineKey(op.id));
  await tx.done;
  emit('outbox-changed');
}

/** Відгук на чужий запит. */
export async function enqueueResponse(
  to: Pick<HelpRequest, 'id' | 'title' | 'kind'>,
  input: ResponseInput,
): Promise<string> {
  const op = make({
    kind: 'response',
    method: 'POST',
    path: `/api/help-requests/${to.id}/responses`,
    body: input,
    priority: 1,
  });
  await putWithMine(
    op,
    newMine({ opId: op.id, role: 'helper', requestId: to.id, kind: to.kind, title: to.title }),
  );
  return op.id;
}

/** Дія автора з власним запитом: домовленість із тим, хто відгукнувся, або закриття. */
export async function enqueueHelpAction(requestId: string, action: HelpAction): Promise<string> {
  const op = make({
    kind: 'help-update',
    method: 'PATCH',
    path: `/api/help-requests/${requestId}`,
    body: action,
    priority: 2,
  });
  await (await db()).put('outbox', op);
  emit('outbox-changed');
  return op.id;
}

type Feedback = { solved: boolean; comment: string };
const feedbackOp = (appealId: string, version: number, f: Feedback) =>
  make({
    kind: 'feedback',
    method: 'POST',
    path: `/api/appeals/${appealId}/feedback`,
    body: { version, ...f },
    priority: 2,
  });
/** «Вирішено» або «Не вирішено». */
export async function enqueueFeedback(
  appealId: string,
  version: number,
  f: Feedback,
): Promise<string> {
  const op = feedbackOp(appealId, version, f);
  await (await db()).put('outbox', op);
  emit('outbox-changed');
  return op.id;
}

export async function enqueueSupplement(
  appealId: string,
  version: number,
  supplement: string,
): Promise<string> {
  const op = make({
    kind: 'supplement',
    method: 'PATCH',
    path: `/api/appeals/${appealId}`,
    body: { version, supplement },
    priority: 2,
  });
  await (await db()).put('outbox', op);
  emit('outbox-changed');
  return op.id;
}

async function patch(id: string, f: (o: OutboxOp) => OutboxOp | null) {
  const tx = (await db()).transaction('outbox', 'readwrite');
  const cur = await tx.store.get(id);
  if (cur) {
    const next = f(cur);
    if (next) await tx.store.put(next);
    else await tx.store.delete(id);
  }
  await tx.done;
  emit('outbox-changed');
}

/** «Збережено на пристрої» → «Очікує передавання» разом із вкладенням. */
export async function release(id: string) {
  const tx = (await db()).transaction('outbox', 'readwrite');
  for (const o of await tx.store.getAll())
    if ((o.id === id || o.dependsOn === id) && o.status === 'saved')
      await tx.store.put({ ...o, status: 'queued', nextAttemptAt: 0 });
  await tx.done;
  emit('outbox-changed');
}
export const retry = (id: string) =>
  patch(id, (o) =>
    o.status === 'error' ? { ...o, status: 'queued', nextAttemptAt: 0, message: undefined } : o,
  );

/**
 * Відхилене сервером звернення повертається у форму разом із вкладенням і зауваженнями до полів.
 * Нова спроба отримає новий ключ: зміст зміниться, а старий ключ сервер пам'ятає за старим змістом.
 */
export async function toDraft(id: string): Promise<boolean> {
  const d = await db();
  const tx = d.transaction(['outbox', 'appeals', 'drafts'], 'readwrite');
  const ops = tx.objectStore('outbox');
  const cur = await ops.get(id);
  const ok = cur?.kind === 'appeal' && cur.status === 'error' && !!cur.body;
  if (ok) {
    const values = Object.fromEntries(
      Object.entries(cur.body as Record<string, string | boolean>).filter(([k]) => k !== 'attachmentExpected'),
    );
    const child = (await ops.getAll()).find((o) => o.dependsOn === id);
    await tx.objectStore('drafts').put({
      id: 'appeal',
      form: 'appeal',
      values,
      attachment: child?.blob ? { name: child.fileName ?? 'file', type: child.blob.type, blob: child.blob } : null,
      updatedAt: Date.now(),
      errors: cur.fields,
    });
    await ops.delete(id);
    if (child) await ops.delete(child.id);
    await tx.objectStore('appeals').delete(id);
  }
  await tx.done;
  emit('outbox-changed');
  return ok;
}

/** Скасувати можна лише те, що не надсилається просто зараз: інакше сервер може його вже прийняти. */
export async function cancel(id: string): Promise<boolean> {
  const d = await db();
  const tx = d.transaction(['outbox', 'appeals', 'kv'], 'readwrite');
  const ops = tx.objectStore('outbox');
  const cur = await ops.get(id);
  const ok = !!cur && cur.status !== 'sending' && cur.status !== 'accepted';
  if (ok) {
    await ops.delete(id);
    for (const child of await ops.getAll()) if (child.dependsOn === id) await ops.delete(child.id);
    // Спроба могла дійти до сервера без відповіді: запис лишаємо, якщо вже щось надсилали.
    if (cur.kind === 'appeal' && cur.attempts === 0) await tx.objectStore('appeals').delete(id);
    if ((cur.kind === 'help' || cur.kind === 'response') && cur.attempts === 0)
      await tx.objectStore('kv').delete(mineKey(id));
  }
  await tx.done;
  emit('outbox-changed');
  return ok;
}

/** Конфлікт 409: користувач вирішує сам. Нова версія — новий запит, отже й новий ключ. */
export async function resolveConflict(id: string, how: 'mine' | 'server'): Promise<void> {
  const tx = (await db()).transaction('outbox', 'readwrite');
  const cur = await tx.store.get(id);
  if (cur?.status === 'conflict') {
    if (how === 'server') await tx.store.delete(id);
    else if (cur.conflict && cur.kind === 'feedback') {
      // Оцінюють лише надану відповідь: доки звернення знову на розгляді, оцінка нічого не означає.
      if (cur.conflict.state === 'answered') {
        const { solved, comment } = cur.body as Feedback;
        await tx.store.delete(id);
        await tx.store.put(feedbackOp(cur.conflict.id, cur.conflict.version, { solved, comment }));
      } else
        await tx.store.put({
          ...cur,
          status: 'error',
          message: 'Звернення знову на розгляді. Оцінити можна буде нову відповідь.',
        });
    } else if (cur.conflict) {
      // Видалення старої та створення нової — одна транзакція: текст користувача не загубиться.
      const { supplement } = cur.body as { supplement: string };
      await tx.store.delete(id);
      await tx.store.put(
        make({
          kind: 'supplement',
          method: 'PATCH',
          path: `/api/appeals/${cur.conflict.id}`,
          body: { version: cur.conflict.version, supplement },
          priority: 2,
        }),
      );
    } else
      await tx.store.put({
        ...cur,
        status: 'error',
        message: 'Сервер не повідомив актуальної версії. Спробуйте ще раз.',
      });
  }
  await tx.done;
  emit('outbox-changed');
}

/** Прибирає підтверджені операції, старші за добу. */
export async function pruneAccepted(now = Date.now()) {
  const d = await db();
  const all = await d.getAll('outbox');
  for (const o of all) {
    const child = all.some((x) => x.dependsOn === o.id && x.status !== 'accepted');
    if (o.status === 'accepted' && !child && now - o.createdAt > 86_400_000)
      await d.delete('outbox', o.id);
  }
}
