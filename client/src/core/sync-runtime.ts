import { emit, on, announce } from './bus.ts';
import { caps } from './params.ts';
import { runtime, syncPolicy } from './runtime.ts';
import { createStore } from './store.ts';
import { drain, listOps, type DrainResult, type EngineHooks } from '../sync/engine.ts';
import { pruneAccepted } from '../sync/outbox.ts';
import { isPending, nextWake, pauseDelayMs, SYNC } from '../sync/policy.ts';
import type { OutboxOp } from '../sync/types.ts';

export const outbox = createStore<OutboxOp[]>([]);
export const syncing = createStore(false);
export const pendingCount = (ops: readonly OutboxOp[]) => ops.filter(isPending).length;

/** Операції, про підтвердження яких уже повідомлено. null — ще не читали чергу. */
let known: Set<string> | null = null;

/** Підтвердження могла отримати інша вкладка або Service Worker, тож подію визначаємо за чергою, а не за запитом. */
function announceAccepted(ops: readonly OutboxOp[]) {
  const now = ops.filter((o) => o.status === 'accepted');
  for (const op of known ? now.filter((o) => !known!.has(o.id)) : []) {
    if (op.kind === 'appeal' && op.receipt?.number) {
      emit('appeal-accepted', { opId: op.id, number: op.receipt.number });
      announce(`Звернення прийнято сервером, номер ${op.receipt.number}.`);
    } else if (op.kind === 'attachment') announce('Вкладення передано.');
    else if (op.kind === 'help' || op.kind === 'response' || op.kind === 'help-update') {
      emit('help-updated');
      announce(op.kind === 'help' ? 'Запит прийнято сервером.' : op.kind === 'response' ? 'Відгук прийнято сервером.' : 'Зміну запиту прийнято сервером.');
    } else {
      emit('appeal-updated');
      announce(op.kind === 'feedback' ? 'Вашу оцінку прийнято сервером.' : 'Доповнення прийнято сервером.');
    }
  }
  known = new Set(now.map((o) => o.id));
}

async function refresh() {
  try {
    const ops = await listOps();
    outbox.set(ops);
    announceAccepted(ops);
  } catch {
    /* IndexedDB недоступна (приватний режим): черга порожня */
  }
}

const hooks: EngineHooks = {
  policy: syncPolicy,
  changed: () => void refresh(),
  outcome: (o) => emit('api', o),
};

let wake: ReturnType<typeof setTimeout> | null = null;
let pausedUntil = 0;

async function scheduleNext(r: DrainResult | null) {
  const ops = await listOps().catch(() => []);
  const next = nextWake(ops, Date.now());
  if (wake) clearTimeout(wake);
  wake = null;
  if (next === null) return;
  if (r?.stoppedBy === 'pause') pausedUntil = Date.now() + pauseDelayMs();
  if (r?.stoppedBy === 'policy') return; // прокинемося за подією відновлення зв'язку
  // Вкладення без слота в поточному пакеті: не крутимо порожній цикл.
  const wait = Math.max(next, pausedUntil - Date.now(), r === null ? 2000 : 300);
  wake = setTimeout(() => void sync(false), Math.min(wait, 2 ** 31 - 1));
}

/** force = true для кнопки «Синхронізувати зараз» і щойно поданих звернень. */
export async function sync(force: boolean): Promise<void> {
  if (!caps.outbox) return;
  if (!force && Date.now() < pausedUntil) return;
  if (force) pausedUntil = 0;
  syncing.set(true);
  let r: DrainResult | null = null;
  try {
    r = await drain(hooks, force);
  } catch (e) {
    console.error('Синхронізація', e);
  } finally {
    syncing.set(false);
    await refresh();
    await scheduleNext(r);
  }
}

/** Розсіювання старту: після спільного відновлення зв'язку клієнти не стартують одночасно. */
const spread = (f: () => void) => setTimeout(f, Math.random() * SYNC.startSpreadMs);

export function startSync() {
  if (!caps.outbox) return;
  void refresh().then(() => {
    if (pendingCount(outbox.get())) void sync(false);
    void pruneAccepted();
  });
  on('outbox-changed', () => void refresh());
  // Сервер підтвердив доступність: пауза й накопичений backoff, набуті без зв'язку, втрачають сенс.
  // Від шторму захищають випадковий зсув старту, послідовне надсилання й Retry-After.
  on('resync', () => {
    if (pendingCount(outbox.get())) spread(() => void sync(true));
  });
  // Service Worker міг надіслати чергу через Background Sync.
  navigator.serviceWorker?.addEventListener('message', (e: MessageEvent<{ type: string }>) => {
    if (e.data?.type === 'outbox-changed') void refresh();
  });
  let mode = runtime.get().mode;
  runtime.subscribe((r) => {
    if (mode === 'offline' && r.mode !== 'offline' && pendingCount(outbox.get())) spread(() => void sync(true));
    mode = r.mode;
  });
}

/** Background Sync — лише доповнення: базовий механізм працює без нього. */
export async function registerBackgroundSync() {
  try {
    const reg = await navigator.serviceWorker?.ready;
    await (reg as unknown as { sync?: { register(tag: string): Promise<void> } })?.sync?.register('vp-outbox');
  } catch {
    /* не підтримується або заборонено */
  }
}
