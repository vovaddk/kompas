import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { AppealCategory, AppealStatus } from '../../../server/src/contract.ts';
import type { SuccessTable } from '../adaptive/success.ts';
import type { OutboxOp } from '../sync/types.ts';

export type Draft = {
  id: string;
  form: 'appeal' | 'help';
  values: Record<string, string | boolean>;
  attachment: { name: string; type: string; blob: Blob } | null;
  updatedAt: number;
  /** Зауваження сервера до полів: звернення відхилене й повернене на виправлення. */
  errors?: Record<string, string>;
};
/** Подане з цього пристрою звернення разом з останнім ПІДТВЕРДЖЕНИМ статусом. */
export type LocalAppeal = {
  opId: string;
  category: AppealCategory;
  summary: string;
  createdAt: number;
  /** Коду не мають звернення, прийняті до його появи. */
  receipt: { id: string; number: string; acceptedAt: string; code?: string } | null;
  status: AppealStatus | null;
  statusFetchedAt: number | null;
};
export type JournalEntry = {
  at: number;
  op: string;
  from: string | null;
  to: string;
  why: string;
  G: number | null;
  Ghat: number | null;
  J: number;
};

interface Schema extends DBSchema {
  drafts: { key: string; value: Draft };
  outbox: { key: string; value: OutboxOp; indexes: { createdAt: number } };
  appeals: { key: string; value: LocalAppeal; indexes: { createdAt: number } };
  journal: { key: number; value: JournalEntry };
  kv: { key: string; value: unknown };
}

let p: Promise<IDBPDatabase<Schema>> | null = null;
/** Одна база для сторінки та Service Worker. Персональні дані зберігаються лише тут, не в Cache API. */
export function db() {
  p ??= openDB<Schema>('volonter-plus', 1, {
    upgrade(d) {
      d.createObjectStore('drafts', { keyPath: 'id' });
      d.createObjectStore('outbox', { keyPath: 'id' }).createIndex('createdAt', 'createdAt');
      d.createObjectStore('appeals', { keyPath: 'opId' }).createIndex('createdAt', 'createdAt');
      d.createObjectStore('journal', { autoIncrement: true });
      d.createObjectStore('kv');
    },
    blocking(_cur, _next, ev) {
      (ev.target as IDBDatabase).close();
      p = null;
    },
    terminated() {
      p = null;
    },
  });
  return p;
}

export const getStats = async () => ((await (await db()).get('kv', 'success')) as SuccessTable | undefined) ?? {};
export const putStats = async (t: SuccessTable) => void (await (await db()).put('kv', t, 'success'));

const JOURNAL_MAX = 500;
export async function appendJournal(e: JournalEntry) {
  const d = await db();
  await d.add('journal', e);
  const n = await d.count('journal');
  if (n > JOURNAL_MAX) {
    let c = await d.transaction('journal', 'readwrite').store.openCursor();
    for (let i = n - JOURNAL_MAX; c && i > 0; i--) {
      await c.delete();
      c = await c.continue();
    }
  }
}

/** Повне видалення локальних даних: чернетки, черга, історія, статистика й кеш довідкових відповідей. */
export async function wipeLocal() {
  const d = await db();
  await Promise.all((['drafts', 'outbox', 'appeals', 'journal', 'kv'] as const).map((s) => d.clear(s)));
  if ('caches' in globalThis) for (const k of await caches.keys()) if (k.startsWith('vp-data')) await caches.delete(k);
}
