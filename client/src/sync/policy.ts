import type { SyncPolicy } from '../adaptive/types.ts';
import type { OutboxOp } from './types.ts';

/** Чисті правила черги: спільні для сторінки, Service Worker і навантажувального тесту. */
export const SYNC = {
  baseDelayMs: 1_000,
  maxDelayMs: 5 * 60_000,
  /** Після стількох поспіль невдач черга бере паузу. */
  pauseAfter: 4,
  pauseMs: 60_000,
  /** Випадкове розсіювання старту після відновлення зв'язку. */
  startSpreadMs: 3_000,
  timeoutMs: 25_000,
  batch: { immediate: 4, batched: 2, deferred: 1, none: 0 } satisfies Record<SyncPolicy, number>,
} as const;

/** Великому вкладенню 25 с замало: додаємо час із розрахунку 16 КБ/с, щоб слабкий канал не починав щоразу з нуля. */
export const uploadTimeoutMs = (bytes: number) =>
  SYNC.timeoutMs + Math.round((bytes / 16_384) * 1000);

/** Експоненційний backoff із повним jitter: U(0,5…1) × min(max, base·2ⁿ). */
export function backoffMs(attempt: number, rnd: () => number = Math.random): number {
  const cap = Math.min(SYNC.maxDelayMs, SYNC.baseDelayMs * 2 ** Math.min(attempt, 20));
  return Math.round(cap * (0.5 + rnd() * 0.5));
}

/** Затримка до наступної спроби: вказівка сервера має пріоритет, але до неї додається розсіювання. */
export function retryDelayMs(
  attempt: number,
  retryAfterMs: number | null,
  rnd: () => number = Math.random,
): number {
  const own = backoffMs(attempt, rnd);
  return retryAfterMs === null
    ? own
    : retryAfterMs + Math.round(rnd() * Math.max(2 * SYNC.baseDelayMs, own));
}

/** Пауза після серії невдач теж розсіюється, інакше всі клієнти прокинуться разом. */
export const pauseDelayMs = (rnd: () => number = Math.random) =>
  Math.round(SYNC.pauseMs * (0.5 + rnd() * 0.5));

/** Retry-After: секунди або дата. Невалідне значення ігнорується. */
export function parseRetryAfter(v: string | null, now: number): number | null {
  if (!v) return null;
  const s = Number(v);
  if (Number.isFinite(s) && s >= 0) return s * 1000;
  const d = Date.parse(v);
  return Number.isNaN(d) ? null : Math.max(0, d - now);
}

export type ResponseClass =
  | { kind: 'accepted' }
  | { kind: 'conflict' }
  | { kind: 'action'; message: string }
  | { kind: 'retry' };

export function classify(status: number): ResponseClass {
  if (status >= 200 && status < 300) return { kind: 'accepted' };
  if (status === 409) return { kind: 'conflict' };
  if (status === 408 || status === 425 || status === 429 || status >= 500) return { kind: 'retry' };
  return { kind: 'action', message: 'Сервер відхилив дані. Перевірте їх і надішліть ще раз.' };
}

/** Операції, готові до надсилання: за пріоритетом, потім за часом, не більше розміру пакета. */
export function planBatch(ops: readonly OutboxOp[], now: number, policy: SyncPolicy): OutboxOp[] {
  const byId = new Map(ops.map((o) => [o.id, o]));
  return (
    ops
      .filter((o) => o.status === 'queued' && o.nextAttemptAt <= now)
      .filter((o) => {
        if (!o.dependsOn) return true;
        const parent = byId.get(o.dependsOn);
        return !!parent?.receipt;
      })
      // За поганого зв'язку вкладення чекає, поки не підуть усі текстові операції.
      .filter(
        (o) =>
          o.kind !== 'attachment' ||
          policy === 'immediate' ||
          !ops.some((x) => x.status === 'queued' && x.kind !== 'attachment'),
      )
      .sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt)
      .slice(0, SYNC.batch[policy])
  );
}

/** Коли наступного разу варто прокинутися. null — нема чого чекати. */
export function nextWake(ops: readonly OutboxOp[], now: number): number | null {
  const byId = new Map(ops.map((o) => [o.id, o]));
  const t: number[] = [];
  for (const o of ops) {
    if (o.status !== 'queued') continue;
    const parent = o.dependsOn ? byId.get(o.dependsOn) : undefined;
    // Залежна операція чекає на батьківську: сама по собі черги не будить.
    if (o.dependsOn && !parent?.receipt) continue;
    t.push(o.nextAttemptAt);
  }
  return t.length ? Math.max(0, Math.min(...t) - now) : null;
}

/** Баланс черги Q(t+1) = Q(t) + Aₜ − Kₜ − Xₜ, формула (25). */
export const queueBalance = (q: number, added: number, confirmed: number, cancelled: number) =>
  q + added - confirmed - cancelled;

export const isPending = (o: OutboxOp) =>
  o.status === 'queued' || o.status === 'sending' || o.status === 'saved';
