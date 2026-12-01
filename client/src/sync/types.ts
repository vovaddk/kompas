import type { AppealStatus } from '../../../server/src/contract.ts';

/** Стан операції в черзі. «accepted» можливий лише після відповіді сервера. */
export type OpStatus =
  'saved' | 'queued' | 'sending' | 'accepted' | 'error' | 'conflict' | 'cancelled';
export type OpKind =
  'appeal' | 'help' | 'attachment' | 'supplement' | 'feedback' | 'response' | 'help-update';

export type OutboxOp = {
  /** Водночас Idempotency-Key: однаковий для всіх повторів. */
  id: string;
  kind: OpKind;
  method: 'POST' | 'PATCH';
  /** Для вкладень і доповнень шлях містить {appealId}, доки батьківська операція не підтверджена. */
  path: string;
  body: unknown;
  blob?: Blob;
  fileName?: string;
  /** Операція, після підтвердження якої можна надсилати цю. */
  dependsOn?: string;
  status: OpStatus;
  createdAt: number;
  attempts: number;
  nextAttemptAt: number;
  /** Не раніше цього моменту за вказівкою сервера (Retry-After). */
  heldUntil?: number;
  /** Менше — раніше: текст звернення перед вкладенням. */
  priority: number;
  message?: string;
  fields?: Record<string, string>;
  receipt?: { id: string; number?: string; acceptedAt: string; code?: string };
  conflict?: AppealStatus;
};
