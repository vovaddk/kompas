import type { AppealStatus } from '../../../server/src/contract.ts';
import { db, type LocalAppeal } from '../core/db.ts';

type Store = {
  getAll(): Promise<LocalAppeal[]>;
  put(a: LocalAppeal): Promise<unknown>;
};

/** Новіший стан не перекривається запізнілою старішою відповіддю: версія лише зростає. */
export async function putStatus(store: Store, s: AppealStatus, now = Date.now()) {
  if (typeof s?.id !== 'string' || typeof s.version !== 'number') return;
  const a = (await store.getAll()).find((x) => x.receipt?.id === s.id);
  if (a && (a.status?.version ?? 0) <= s.version)
    await store.put({ ...a, status: s, statusFetchedAt: now });
}

export async function saveStatus(s: AppealStatus) {
  const tx = (await db()).transaction('appeals', 'readwrite');
  await putStatus(tx.store, s);
  await tx.done;
}
