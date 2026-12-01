import { BASE } from './base.ts';
import { emit } from './bus.ts';
import { keepUrls } from './directory.ts';
import { caps } from './params.ts';
import { runtime } from './runtime.ts';
import { settings } from './settings.ts';
import { activePaths } from './use-data.ts';

let waiting: ServiceWorker | null = null;

/** Дозавантаження решти сторінок: лише повний режим, видима сторінка, через 20 с спокою. */
function scheduleWarm() {
  const t = setInterval(() => {
    if (runtime.get().mode !== 'full' || document.visibilityState !== 'visible' || !navigator.serviceWorker.controller) return;
    clearInterval(t);
    navigator.serviceWorker.controller.postMessage({ type: 'warm' });
  }, 20_000);
}

const KEEP_DELAY_MS = 2_000;
let keepTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * Довідник громади лягає на пристрій після вибору адреси та з відкриттям сторінок, що його показують.
 * Критичний шлях не чекає: спершу сторінка, потім це. Уже свіжі записи воркер не перезапитує.
 */
export function keepDirectory() {
  if (!caps.serviceWorker || import.meta.env.DEV || !('serviceWorker' in navigator) || keepTimer) return;
  keepTimer = setTimeout(() => {
    keepTimer = null;
    if (runtime.get().mode === 'offline') return;
    void navigator.serviceWorker.ready.then((reg) => reg.active?.postMessage({ type: 'keep', urls: keepUrls(settings.get().queue) }));
  }, KEEP_DELAY_MS);
}

/** Реєстрація після готовності сторінки: попереднє кешування не конкурує з критичним шляхом. */
export async function setupServiceWorker() {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  if (!caps.serviceWorker) {
    // Базова лінія full не має кешу: прибираємо воркер, що лишився від іншої конфігурації.
    for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    for (const n of await caches.keys()) if (n.startsWith('vp-')) await caches.delete(n);
    return;
  }
  navigator.serviceWorker.addEventListener('message', (e: MessageEvent<{ type: string; url: string; ok?: boolean; reached?: boolean }>) => {
    if (e.data?.type === 'data-updated') emit('data-updated', { url: e.data.url });
    if (e.data?.type === 'api') emit('api', { ok: !!e.data.ok, reachedServer: !!e.data.reached, path: new URL(e.data.url).pathname });
  });
  // Перше відвідування: дані вже показано, але отримано до появи воркера. Просимо його їх зберегти.
  if (!navigator.serviceWorker.controller)
    navigator.serviceWorker.addEventListener(
      'controllerchange',
      () => navigator.serviceWorker.controller?.postMessage({ type: 'prime', urls: [...activePaths] }),
      { once: true },
    );
  const reg = await navigator.serviceWorker.register(`${BASE}/sw.js`, { scope: `${BASE}/`, updateViaCache: 'none' });
  const watch = (w: ServiceWorker | null) => {
    if (!w) return;
    const check = () => {
      if (w.state === 'installed' && navigator.serviceWorker.controller) {
        waiting = w;
        emit('sw-update');
      }
    };
    check();
    w.addEventListener('statechange', check);
  };
  if (caps.adaptive) scheduleWarm();
  let queue = settings.get().queue;
  settings.subscribe((s) => {
    if (s.queue === queue) return;
    queue = s.queue;
    if (queue) keepDirectory();
  });
  watch(reg.waiting);
  reg.addEventListener('updatefound', () => watch(reg.installing));
}

export function applyUpdate() {
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
  waiting?.postMessage({ type: 'skip-waiting' });
}

/** Браузер може очистити локальне сховище: просимо зберігати й повідомляємо про результат. */
export async function requestPersist(): Promise<'granted' | 'denied' | 'unsupported'> {
  if (!navigator.storage?.persist) return 'unsupported';
  return (await navigator.storage.persisted()) || (await navigator.storage.persist()) ? 'granted' : 'denied';
}
