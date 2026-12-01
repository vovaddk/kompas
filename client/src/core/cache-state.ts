import { toRoute } from './base.ts';
import { RESOURCES } from '../adaptive/manifest.ts';

/**
 * cᵢ(t) = sᵢ·aᵢ·1{t − tᵢ ≤ TTLᵢ}, формула (24).
 * Для статичних ресурсів TTL нескінченний: незмінність гарантує хеш у назві файлу.
 */
export async function readCacheState(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const loaded = new Set(
    performance.getEntriesByType('resource').map((e) => toRoute(new URL(e.name).pathname)),
  );
  const keys = new Set<string>();
  if ('caches' in globalThis) {
    try {
      for (const name of await caches.keys()) {
        if (!name.startsWith('vp-static')) continue;
        for (const req of await (await caches.open(name)).keys()) keys.add(toRoute(new URL(req.url).pathname));
      }
    } catch {
      /* Cache API заборонено: вважаємо, що кешу немає */
    }
  }
  for (const r of Object.values(RESOURCES)) {
    if (!r.url) continue;
    // Уже завантажене на цій сторінці вдруге мережею не піде.
    if (keys.has(r.url) || loaded.has(r.url) || r.id === 'shell-html') out[r.id] = 1;
  }
  return out;
}
