import type { HelpInput, HelpKind, MyHelp, MyResponse } from '../../../server/src/contract.ts';
import { db } from '../core/db.ts';
import type { OutboxOp } from './types.ts';

/**
 * Власні запити й відгуки цього пристрою. Секрет дає право бачити відгуки й закривати запит, тому живе лише тут.
 * Лежать у наявному сховищі kv: нова версія бази зламала б попередній Service Worker, який ще чекає оновлення.
 */
export type LocalHelp = {
  opId: string;
  role: 'author' | 'helper';
  /** Для відгуку: на який запит. */
  requestId: string | null;
  kind: HelpKind;
  title: string;
  createdAt: number;
  receipt: { id: string; number: string; acceptedAt: string; secret: string } | null;
  /** Останній ПІДТВЕРДЖЕНИЙ стан. */
  status: MyHelp | MyResponse | null;
  statusFetchedAt: number | null;
  /** Сервер відповів, що такого запису вже немає. */
  gone?: true;
};
export const mineKey = (opId: string) => `help:${opId}`;

export async function putMine(h: LocalHelp) {
  await (await db()).put('kv', h, mineKey(h.opId));
}
export async function dropMine(opId: string) {
  await (await db()).delete('kv', mineKey(opId));
}
export async function listMine(): Promise<LocalHelp[]> {
  const all = (await (
    await db()
  ).getAll('kv', IDBKeyRange.bound('help:', 'help:\uffff'))) as LocalHelp[];
  return all.sort((a, b) => b.createdAt - a.createdAt);
}
/** Запис міг зникнути разом із «Видалити локальні дані», поки запит був у дорозі: тоді секрет не повертаємо. */
export async function patchMine(opId: string, p: Partial<LocalHelp>) {
  const tx = (await db()).transaction('kv', 'readwrite');
  const cur = (await tx.store.get(mineKey(opId))) as LocalHelp | undefined;
  if (cur) await tx.store.put({ ...cur, ...p }, mineKey(opId));
  await tx.done;
}
export const newMine = (
  h: Pick<LocalHelp, 'opId' | 'role' | 'requestId' | 'kind' | 'title'>,
): LocalHelp => ({
  ...h,
  createdAt: Date.now(),
  receipt: null,
  status: null,
  statusFetchedAt: null,
});

/** Запис про операцію, створену до появи «Моїх запитів». */
export function mineFromOp(op: OutboxOp): LocalHelp {
  const b = (op.body ?? {}) as Partial<HelpInput>;
  const to = /^\/api\/help-requests\/([^/]+)\/responses$/.exec(op.path)?.[1] ?? null;
  return {
    ...newMine({
      opId: op.id,
      role: op.kind === 'help' ? 'author' : 'helper',
      requestId: to,
      kind: b.kind ?? 'need',
      title: b.title ?? 'Запит на допомогу',
    }),
    createdAt: op.createdAt,
  };
}

/** Далі стан не зміниться: опитувати сервер немає потреби. */
export function isFinal(h: LocalHelp): boolean {
  if (h.gone) return true;
  if (!h.status) return false;
  if ('responses' in h.status) return h.status.state !== 'open';
  // Демо-запит ніколи не закривається: після імітованої згоди більше нічого не станеться.
  if (h.status.seeded && h.status.state === 'agreed') return true;
  return h.status.requestState !== 'open' || h.status.state === 'declined';
}
