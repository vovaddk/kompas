/// <reference lib="webworker" />
import { TTL_MS } from '../adaptive/config.ts';
import { drain } from '../sync/engine.ts';
import { cacheWeight, categorize, ttlFor, type Category } from './policy.ts';

declare const self: ServiceWorkerGlobalScope;
/** Підставляє збірка: версія та критичні файли полегшеного шляху. */
declare const __SW_VERSION__: string;
declare const __SW_PRECACHE__: string[];
declare const __SW_WARM__: string[];
/** Підкаталог сайту та чи є за ним справжній API (на GitHub Pages немає). */
declare const __SW_BASE__: string;
declare const __SW_API__: boolean;

const STATIC = `vp-static-${__SW_VERSION__}`;
const DATA = 'vp-data-v1';

const SHELL = `${__SW_BASE__}/index.html`;
const ASSETS = `${__SW_BASE__}/assets/`;

self.addEventListener('install', (e) => {
  e.waitUntil(
    (async () => {
      const c = await caches.open(STATIC);
      // Незмінні файли попередньої версії переносимо, щоб не платити за них трафіком удруге.
      const old = (await caches.keys()).filter((n) => n.startsWith('vp-static-') && n !== STATIC);
      await Promise.all(
        __SW_PRECACHE__.map(async (url) => {
          for (const n of url.startsWith(ASSETS) ? old : []) {
            const hit = await (await caches.open(n)).match(url);
            if (hit) return c.put(url, hit);
          }
          // Хешовані файли можна взяти з HTTP-кешу: сторінка їх щойно завантажила.
          const res = await fetch(url, {
            cache: url.startsWith(ASSETS) ? 'default' : 'no-cache',
          });
          if (!res.ok) throw new Error(`precache ${url}: ${res.status}`);
          await c.put(url, res);
        }),
      );
      // Перша інсталяція активується сама; оновлення чекає згоди користувача.
      if (!self.registration.active) await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const n of await caches.keys())
        if (n.startsWith('vp-') && n !== STATIC && n !== DATA) await caches.delete(n);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (e) => {
  const m = e.data as { type?: string; urls?: string[] };
  if (m?.type === 'skip-waiting') void self.skipWaiting();
  if (m?.type === 'warm') e.waitUntil(warm());
  if (m?.type === 'prime' && Array.isArray(m.urls)) e.waitUntil(prime(m.urls));
  // Довідник без сторінки, що його показує, офлайн не відкриється: зберігаємо разом.
  if (m?.type === 'keep' && Array.isArray(m.urls)) e.waitUntil(prime(m.urls).then(warm));
});

/** Решта сторінок для роботи офлайн: у повному режимі сама, в інших разом із довідником. */
async function warm() {
  const c = await caches.open(STATIC);
  for (const url of __SW_WARM__) {
    if (await c.match(url)) continue;
    const res = await fetch(url).catch(() => null);
    if (!res?.ok) return; // зв'язок погіршився: спробуємо наступного разу
    await c.put(url, res);
  }
}

/** Свіжий запис не перезапитується; no-cache дає умовний запит: сервер відповідає 304, а тіло береться з HTTP-кешу. */
async function prime(urls: string[]) {
  if (!__SW_API__) return;
  const c = await caches.open(DATA);
  for (const u of urls) {
    const url = new URL(u, self.location.origin).href;
    const cat = categorize({ url, method: 'GET' }, self.location.origin);
    if (cat.kind !== 'reference') continue;
    const at = Number((await c.match(url))?.headers.get('x-fetched-at') ?? 0);
    if (Date.now() - at <= ttlFor(cat.group, TTL_MS)) continue;
    const res = await fetch(url, { cache: 'no-cache' }).catch(() => null);
    if (!res?.ok) continue;
    await c.put(url, await stamp(res));
    // Сторінка могла вже показати старе або порожнє.
    await notify({ type: 'data-updated', url });
  }
}

async function notify(msg: unknown) {
  for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage(msg);
}

/** 1. Статичні ресурси: cache-first із версіюванням. */
async function staticFirst(req: Request): Promise<Response> {
  const c = await caches.open(STATIC);
  const hit = await c.match(req, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.status === 200) await c.put(req, res.clone());
  return res;
}

async function shell(req: Request): Promise<Response> {
  const hit = await (await caches.open(STATIC)).match(SHELL);
  return hit ?? fetch(req);
}

const stamp = async (res: Response): Promise<Response> => {
  const h = new Headers(res.headers);
  h.set('x-fetched-at', String(Date.now()));
  // Тіло вже розпаковане браузером.
  h.delete('content-encoding');
  h.delete('content-length');
  return new Response(await res.arrayBuffer(), { status: res.status, headers: h });
};
const fromCache = (res: Response): Response => {
  const h = new Headers(res.headers);
  h.set('x-from-cache', '1');
  return new Response(res.body, { status: res.status, headers: h });
};

/** Вимір мережі з Service Worker: сторінка не бачить справжньої затримки запитів, які він виконує. */
function report(url: string) {
  const e = (performance.getEntriesByName(url, 'resource') as PerformanceResourceTiming[]).at(-1);
  if (!e || !e.transferSize || !e.requestStart) return;
  void notify({
    type: 'sample',
    sample: {
      at: Date.now(),
      bytes: e.transferSize,
      requestStart: e.requestStart,
      responseStart: e.responseStart,
      responseEnd: e.responseEnd,
      serverMs: e.serverTiming?.find((s) => s.name === 'app')?.duration,
      latency: true,
    },
  });
  performance.clearResourceTimings();
}

async function network(req: Request, c: Cache): Promise<Response> {
  const h = new Headers(req.headers);
  const prev = await c.match(req.url);
  // 304 замість повного тіла, якщо джерело не змінилося.
  const etag = prev?.headers.get('etag');
  if (etag) h.set('if-none-match', etag);
  h.delete('x-cache-policy');
  const res = await fetch(req.url, { headers: h, cache: 'no-store', signal: req.signal });
  if (res.status === 304 && prev) {
    const fresh = await stamp(prev);
    await c.put(req.url, fresh.clone());
    report(req.url);
    return fresh;
  }
  if (!res.ok) return res;
  const stamped = await stamp(res);
  await c.put(req.url, stamped.clone());
  report(req.url);
  return stamped;
}

const offlineResponse = () =>
  new Response(
    JSON.stringify({ error: 'offline', message: 'Немає зв’язку, і збереженої копії ще немає.' }),
    {
      status: 503,
      headers: { 'content-type': 'application/json', 'x-sw-offline': '1' },
    },
  );

/** 2. Довідкові дані: stale-while-revalidate з TTL або політика k із кандидата u. */
async function reference(
  e: FetchEvent,
  cat: Extract<Category, { kind: 'reference' }>,
): Promise<Response> {
  const req = e.request;
  const policy = req.headers.get('x-cache-policy') ?? 'swr';
  const c = await caches.open(DATA);
  const hit = await c.match(req.url);
  const at = Number(hit?.headers.get('x-fetched-at') ?? 0);
  const fresh =
    cacheWeight({
      stored: !!hit,
      accessible: true,
      fetchedAt: at,
      now: Date.now(),
      ttl: ttlFor(cat.group, TTL_MS),
    }) === 1;

  if (policy === 'network-first' || !hit) {
    try {
      const res = await network(req, c);
      if (res.ok || !hit) return res;
      return fromCache(hit);
    } catch {
      return hit ? fromCache(hit) : offlineResponse();
    }
  }
  // cache-first бере свіжу копію без мережі; swr і прострочена копія оновлюються у фоні.
  if (!(policy === 'cache-first' && fresh)) {
    const before = hit.headers.get('etag');
    // Копія до віддачі: тіло hit передається сторінці й удруге не читається.
    const copy = hit.clone();
    e.waitUntil(
      fetch(req.url, {
        headers: before ? { 'if-none-match': before } : {},
        cache: 'no-store',
        signal: AbortSignal.timeout(25_000),
      })
        .then(async (res) => {
          setTimeout(() => report(req.url), 0);
          if (res.status === 304) await c.put(req.url, await stamp(copy));
          else if (res.ok) {
            await c.put(req.url, await stamp(res));
            await notify({ type: 'data-updated', url: req.url });
          }
          await notify({
            type: 'api',
            ok: res.ok || res.status === 304,
            reached: true,
            url: req.url,
          });
        })
        .catch(() => notify({ type: 'api', ok: false, reached: false, url: req.url })),
    );
  }
  return fromCache(hit);
}

// Натискання на нагадування відкриває вже відкритий застосунок або графік.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    (async () => {
      const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))[0];
      if (open) return void (await open.focus());
      await self.clients.openWindow(`${__SW_BASE__}/svitlo`);
    })(),
  );
});

self.addEventListener('fetch', (e) => {
  const cat = categorize(e.request, self.location.origin, __SW_BASE__);
  if (cat.kind === 'navigation') e.respondWith(shell(e.request));
  else if (cat.kind === 'static') e.respondWith(staticFirst(e.request));
  else if (cat.kind === 'reference') e.respondWith(reference(e, cat));
  // 3. Персональні та транзакційні дані: Service Worker їх не торкається й не кешує.
});

type SyncEvent = ExtendableEvent & { tag: string };
self.addEventListener(
  'sync' as 'fetch',
  ((e: SyncEvent) => {
    if (e.tag !== 'vp-outbox' || !__SW_API__) return;
    e.waitUntil(
      drain({ policy: () => 'batched' }).then(async (r) => {
        await notify({ type: 'outbox-changed' });
        // Невдача — браузер повторить подію сам.
        if (r && r.failed > 0) throw new Error('не все передано');
      }),
    );
  }) as never,
);
