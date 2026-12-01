import { emit } from './bus.ts';
import type { CachePolicy } from '../adaptive/types.ts';

export class ApiFailure extends Error {
  constructor(
    readonly kind: 'network' | 'timeout' | 'http',
    readonly status: number,
    readonly body: { message?: string; fields?: Record<string, string> } | null,
  ) {
    super(body?.message ?? (kind === 'timeout' ? 'Сервер не відповів вчасно.' : 'Немає зв’язку із сервером.'));
  }
}

export type Fetched<T> = {
  data: T;
  /** Коли дані отримано із сервера (не з кешу). */
  fetchedAt: number;
  fromCache: boolean;
};

type Opts = { policy?: CachePolicy; timeoutMs?: number; quiet?: boolean; headers?: Record<string, string> };

/** GET довідкових даних. Політика k передається Service Worker заголовком. */
export async function apiGet<T>(path: string, o: Opts = {}): Promise<Fetched<T>> {
  let res: Response;
  try {
    res = await fetch(path, {
      headers: { accept: 'application/json', 'x-cache-policy': o.policy ?? 'swr', ...o.headers },
      signal: AbortSignal.timeout(o.timeoutMs ?? 25_000),
    });
  } catch (e) {
    if (!o.quiet) emit('api', { ok: false, reachedServer: false, path });
    throw new ApiFailure((e as Error).name === 'TimeoutError' ? 'timeout' : 'network', 0, null);
  }
  const cachedAt = res.headers.get('x-fetched-at');
  const fromCache = res.headers.get('x-from-cache') === '1';
  // Відповідь із кешу нічого не каже про доступність сервера.
  if (!fromCache && !o.quiet) emit('api', { ok: res.ok, reachedServer: res.headers.get('x-sw-offline') !== '1', path });
  const body = await res.json().catch(() => null);
  if (!res.ok || body === null) throw new ApiFailure(res.headers.get('x-sw-offline') === '1' ? 'network' : 'http', res.status, body);
  return { data: body as T, fetchedAt: cachedAt ? Number(cachedAt) : Date.now(), fromCache };
}

/** Контрольний запит: лише при зміні умов або після тривалої невизначеності. */
export async function ping(timeoutMs = 8000): Promise<boolean> {
  try {
    const r = await fetch(`/api/ping?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
    await r.text();
    emit('api', { ok: r.ok, reachedServer: true, path: '/api/ping' });
    return r.ok;
  } catch {
    emit('api', { ok: false, reachedServer: false, path: '/api/ping' });
    return false;
  }
}

/** Запит, який нічого не змінює на сервері, але несе те, чому не місце в адресі. */
export async function apiPost<T>(path: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25_000), cache: 'no-store' });
  } catch (e) {
    emit('api', { ok: false, reachedServer: false, path });
    throw new ApiFailure((e as Error).name === 'TimeoutError' ? 'timeout' : 'network', 0, null);
  }
  // Відмова на хибний код є відповіддю сервера, а не збоєм.
  emit('api', { ok: res.status < 500, reachedServer: true, path });
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null) throw new ApiFailure('http', res.status, data);
  return data as T;
}

/** Пряме подання без черги (конфігурації full і lite-cache): тайм-аут 25 с, одна повторна спроба з тим самим ключем. */
export async function postDirect<T>(path: string, body: unknown, key: string = crypto.randomUUID(), attempts = 2): Promise<T> {
  for (let i = 1; ; i++) {
    let res: Response | null = null;
    let kind: 'network' | 'timeout' = 'network';
    try {
      res = await fetch(path, {
        method: 'POST',
        headers: body instanceof Blob ? { 'content-type': body.type, 'Idempotency-Key': key } : { 'content-type': 'application/json', 'Idempotency-Key': key },
        body: body instanceof Blob ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(25_000),
      });
    } catch (e) {
      kind = (e as Error).name === 'TimeoutError' ? 'timeout' : 'network';
    }
    emit('api', { ok: !!res?.ok, reachedServer: !!res, path });
    if (res?.ok) return (await res.json()) as T;
    const retryable = !res || res.status >= 500 || res.status === 429;
    if (retryable && i < attempts) continue;
    if (!res) throw new ApiFailure(kind, 0, null);
    throw new ApiFailure('http', res.status, await res.json().catch(() => null));
  }
}
