import type { ApiError, AppealStatus } from '../../../server/src/contract.ts';
import type { SyncPolicy } from '../adaptive/types.ts';
import { db } from '../core/db.ts';
import {
  backoffMs,
  classify,
  parseRetryAfter,
  planBatch,
  retryDelayMs,
  SYNC,
  uploadTimeoutMs,
} from './policy.ts';
import { putStatus } from './appeal-status.ts';
import { mineFromOp, mineKey, type LocalHelp } from './my-help.ts';
import type { OutboxOp } from './types.ts';

/**
 * Двигун синхронізації без DOM: працює і на сторінці, і в Service Worker.
 * Операція виходить із черги лише після підтвердження сервера або скасування.
 */
export type EngineHooks = {
  changed?: () => void;
  outcome?: (o: { ok: boolean; reachedServer: boolean; path: string }) => void;
  /** Політика «вкладення зараз не надсилаємо» (s у кандидаті u). */
  policy: () => SyncPolicy;
};
export type DrainResult = {
  sent: number;
  failed: number;
  stoppedBy: 'empty' | 'pause' | 'policy' | 'limited';
};

async function listOps(): Promise<OutboxOp[]> {
  return (await db()).getAllFromIndex('outbox', 'createdAt');
}

/** Операція могла бути скасована, поки запит був у дорозі. Підтверджене сервером важливіше. */
async function update(id: string, patch: Partial<OutboxOp>): Promise<OutboxOp | null> {
  const tx = (await db()).transaction('outbox', 'readwrite');
  const cur = await tx.store.get(id);
  const next = cur ? { ...cur, ...patch } : null;
  if (next) await tx.store.put(next);
  await tx.done;
  return next;
}

/** Позначає операцію «Надсилається», лише якщо її не скасували, поки пакет чекав своєї черги. */
async function claim(id: string): Promise<OutboxOp | null> {
  const tx = (await db()).transaction('outbox', 'readwrite');
  const cur = await tx.store.get(id);
  const ok = cur?.status === 'queued';
  if (ok) await tx.store.put({ ...cur, status: 'sending' });
  await tx.done;
  return ok ? cur : null;
}

/** Відповідь 2xx стає підтвердженням, лише якщо сервер справді видав ідентифікатор і номер. */
function receiptOf(op: OutboxOp, d: Record<string, unknown>): OutboxOp['receipt'] | null {
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const id = str(op.kind === 'attachment' ? d.attachmentId : d.id);
  const number = str(d.number);
  const needsNumber = op.kind === 'appeal' || op.kind === 'help' || op.kind === 'response';
  if (!id || (needsNumber && !number)) return null;
  // Без секрета запитом чи відгуком потім не скористатися: така відповідь неповна.
  if ((op.kind === 'help' || op.kind === 'response') && !str(d.secret)) return null;
  return {
    id,
    number: number ?? undefined,
    acceptedAt: str(d.acceptedAt) ?? str(d.updatedAt) ?? new Date().toISOString(),
    code: str(d.code) ?? undefined,
  };
}

/** Вказівка Retry-After стосується клієнта загалом, тому зупиняє всю чергу, а не одну операцію. */
async function holdAll(until: number) {
  const tx = (await db()).transaction('outbox', 'readwrite');
  for (const o of await tx.store.getAll())
    if (o.status === 'queued')
      await tx.store.put({
        ...o,
        heldUntil: Math.max(o.heldUntil ?? 0, until),
        nextAttemptAt: Math.max(o.nextAttemptAt, until),
      });
  await tx.done;
}

async function request(op: OutboxOp, parentId: string | undefined): Promise<Response> {
  const path = op.path.replace('{appealId}', parentId ?? '');
  const headers: Record<string, string> = { 'Idempotency-Key': op.id };
  let body: BodyInit;
  if (op.blob) {
    headers['content-type'] = op.blob.type;
    headers['x-file-name'] = encodeURIComponent(op.fileName ?? 'file');
    body = op.blob;
  } else {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(op.body);
  }
  return fetch(path, {
    method: op.method,
    headers,
    body,
    signal: AbortSignal.timeout(uploadTimeoutMs(op.blob?.size ?? 0)),
    cache: 'no-store',
  });
}

async function sendOne(
  planned: OutboxOp,
  all: OutboxOp[],
  hooks: EngineHooks,
): Promise<'ok' | 'fail' | 'settled' | 'limited'> {
  const op = await claim(planned.id);
  if (!op) return 'settled';
  const parent = op.dependsOn ? all.find((o) => o.id === op.dependsOn) : undefined;
  hooks.changed?.();
  const attempts = op.attempts + 1;
  const path = op.path;
  let res: Response;
  try {
    res = await request(op, parent?.receipt?.id);
  } catch {
    // Відповіді немає: невідомо, чи сервер виконав запит. Повтор із тим самим ключем безпечний.
    await update(op.id, {
      status: 'queued',
      attempts,
      nextAttemptAt: Date.now() + backoffMs(attempts),
      message: 'Немає відповіді сервера, повторимо.',
    });
    hooks.outcome?.({ ok: false, reachedServer: false, path });
    hooks.changed?.();
    return 'fail';
  }
  const kind = classify(res.status);
  if (kind.kind === 'accepted') {
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const receipt = data && receiptOf(op, data);
    if (!receipt) {
      // Обірване тіло або відповідь без номера: підтвердження немає, повтор із тим самим ключем безпечний.
      await update(op.id, {
        status: 'queued',
        attempts,
        nextAttemptAt: Date.now() + backoffMs(attempts),
        message: 'Відповідь сервера неповна, повторимо.',
      });
      hooks.outcome?.({ ok: false, reachedServer: false, path });
      hooks.changed?.();
      return 'fail';
    }
    await accept(op.id, attempts, receipt, data);
    hooks.outcome?.({ ok: true, reachedServer: true, path });
    hooks.changed?.();
    return 'ok';
  }

  const err = (await res.json().catch(() => null)) as ApiError | null;
  if (kind.kind === 'conflict') {
    await update(op.id, {
      status: 'conflict',
      attempts,
      message: err?.message,
      conflict: err?.current,
    });
    if (err?.current) {
      const tx = (await db()).transaction('appeals', 'readwrite');
      await putStatus(tx.store, err.current);
      await tx.done;
    }
    hooks.outcome?.({ ok: true, reachedServer: true, path });
    hooks.changed?.();
    return 'settled';
  }
  if (kind.kind === 'action') {
    await update(op.id, {
      status: 'error',
      attempts,
      message: err?.message ?? kind.message,
      fields: err?.fields,
    });
    hooks.outcome?.({ ok: true, reachedServer: true, path });
    hooks.changed?.();
    return 'settled';
  }
  const wait = parseRetryAfter(res.headers.get('retry-after'), Date.now());
  const until = Date.now() + retryDelayMs(attempts, wait);
  await update(op.id, {
    status: 'queued',
    attempts,
    nextAttemptAt: until,
    message:
      res.status === 429 ? 'Сервер просить зачекати.' : 'Сервер тимчасово недоступний, повторимо.',
  });
  if (wait !== null) await holdAll(until);
  // 429 — ознака навантаження, а не втрати зв'язку: ні успіхом, ні збоєм мережі не вважається.
  if (res.status !== 429) hooks.outcome?.({ ok: false, reachedServer: true, path });
  hooks.changed?.();
  return wait !== null ? 'limited' : 'fail';
}

/**
 * Підтвердження, номер, секрет і стан звернення записуються однією транзакцією: вкладку можуть закрити
 * будь-якої миті, а без секрета запитом потім не керувати. Немає операції в черзі — її скасовано або стерто,
 * тоді не пишемо нічого.
 */
async function accept(
  id: string,
  attempts: number,
  receipt: NonNullable<OutboxOp['receipt']>,
  data: Record<string, unknown>,
) {
  const tx = (await db()).transaction(['outbox', 'kv', 'appeals'], 'readwrite');
  const ops = tx.objectStore('outbox');
  const op = await ops.get(id);
  if (op) {
    // Персональні дані після підтвердження на пристрої більше не потрібні.
    await ops.put({
      ...op,
      status: 'accepted',
      attempts,
      message: undefined,
      blob: undefined,
      body: null,
      receipt,
    });
    const number = receipt.number ?? '';
    if (op.kind === 'help' || op.kind === 'response') {
      const kv = tx.objectStore('kv');
      // Операція з черги попередньої версії запису про себе не має: створюємо його тепер.
      const mine = ((await kv.get(mineKey(id))) as LocalHelp | undefined) ?? mineFromOp(op);
      const { acceptedAt } = receipt;
      const secret = String(data.secret);
      await kv.put(
        { ...mine, receipt: { id: receipt.id, number, acceptedAt, secret } },
        mineKey(id),
      );
    }
    const appeals = tx.objectStore('appeals');
    if (op.kind === 'appeal' && number) {
      const a = await appeals.get(id);
      if (a)
        await appeals.put({
          ...a,
          receipt: { id: receipt.id, number, acceptedAt: receipt.acceptedAt, code: receipt.code },
        });
    }
    if (op.kind === 'feedback' || op.kind === 'supplement')
      await putStatus(appeals, data as unknown as AppealStatus);
  }
  await tx.done;
}

/** Операції, що лишилися «Надсилається» після закриття вкладки, повертаються в чергу. */
async function recoverInterrupted() {
  const tx = (await db()).transaction('outbox', 'readwrite');
  for (const o of await tx.store.getAll())
    if (o.status === 'sending') await tx.store.put({ ...o, status: 'queued' });
  await tx.done;
}

/** Явна дія користувача скасовує очікування backoff, але не вказівку Retry-After. */
async function skipBackoff() {
  const tx = (await db()).transaction('outbox', 'readwrite');
  for (const o of await tx.store.getAll())
    if (o.status === 'queued')
      await tx.store.put({
        ...o,
        nextAttemptAt: o.heldUntil && o.heldUntil > Date.now() ? o.heldUntil : 0,
      });
  await tx.done;
}

async function drainUnlocked(hooks: EngineHooks, force: boolean): Promise<DrainResult> {
  await recoverInterrupted();
  if (force) await skipBackoff();
  let sent = 0;
  let failed = 0;
  let streak = 0;
  for (;;) {
    const policy = hooks.policy();
    if (policy === 'none' && !force) return { sent, failed, stoppedBy: 'policy' };
    const all = await listOps();
    const batch = planBatch(all, Date.now(), policy === 'none' ? 'deferred' : policy);
    if (!batch.length) return { sent, failed, stoppedBy: 'empty' };
    // Пакет надсилається послідовно: один пристрій не створює паралельного навантаження.
    for (const op of batch) {
      const r = await sendOne(op, all, hooks);
      if (r === 'limited') return { sent, failed: failed + 1, stoppedBy: 'limited' };
      if (r === 'fail') {
        failed++;
        if (++streak >= SYNC.pauseAfter) return { sent, failed, stoppedBy: 'pause' };
      } else {
        streak = 0;
        if (r === 'ok') sent++;
      }
    }
  }
}

/** Лише одна вкладка або Service Worker синхронізує чергу одночасно (Web Locks). */
export async function drain(hooks: EngineHooks, force = false): Promise<DrainResult | null> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (!locks) return drainUnlocked(hooks, force);
  return locks.request('vp-outbox', { ifAvailable: true }, (lock) =>
    lock ? drainUnlocked(hooks, force) : null,
  );
}

export { listOps };
