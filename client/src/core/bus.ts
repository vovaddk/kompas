/** Події між ядром, інтерфейсом і режимом /test. */
export type Events = {
  'api': { ok: boolean; reachedServer: boolean; path: string };
  'outbox-changed': void;
  'data-updated': { url: string };
  'announce': string;
  'validation-error': { form: string; count: number };
  'appeal-saved': { opId: string };
  'appeal-accepted': { opId: string; number: string };
  /** Сервер прийняв доповнення або оцінку: стан звернення варто перечитати. */
  'appeal-updated': void;
  /** Сервер прийняв запит, відгук або дію автора. */
  'help-updated': void;
  'resync': { reason: string };
  'sw-update': void;
};
type Handler<K extends keyof Events> = (p: Events[K]) => void;
const map = new Map<keyof Events, Set<Handler<never>>>();

export function on<K extends keyof Events>(k: K, fn: Handler<K>): () => void {
  const s = map.get(k) ?? new Set();
  map.set(k, s);
  s.add(fn as Handler<never>);
  return () => void s.delete(fn as Handler<never>);
}
export function emit<K extends keyof Events>(k: K, ...p: Events[K] extends void ? [] : [Events[K]]) {
  // Мітки для стенда: не залежать від того, чи встиг завантажитися модуль метрик.
  if (k === 'appeal-saved' || k === 'appeal-accepted') performance.mark(k);
  for (const f of [...(map.get(k) ?? [])]) (f as (x?: unknown) => void)(p[0]);
}
export const announce = (text: string) => emit('announce', text);
