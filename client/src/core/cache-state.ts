import { toRoute } from './base.ts';
import { RESOURCES } from '../adaptive/manifest.ts';
import { stableName } from './stable-name.ts';

/** Ці ресурси вже працюють на відкритій сторінці: мережею вони вдруге не підуть. */
const RUNNING = ['shell-html', 'core-js', 'core-css'];

/**
 * cᵢ(t) = sᵢ·aᵢ·1{t − tᵢ ≤ TTLᵢ}, формула (24).
 * Для статичних ресурсів TTL нескінченний: незмінність гарантує хеш у назві файлу.
 * Порівнюються назви без хешу: маніфест входить у збірку, тому сам хеш змінюється від його оновлення.
 */
export async function readCacheState(): Promise<Record<string, number>> {
  const out: Record<string, number> = Object.fromEntries(RUNNING.map((id) => [id, 1]));
  const have = new Set(
    performance.getEntriesByType('resource').map((e) => stableName(toRoute(new URL(e.name).pathname))),
  );
  if ('caches' in globalThis) {
    try {
      for (const name of await caches.keys()) {
        if (!name.startsWith('vp-static')) continue;
        for (const req of await (await caches.open(name)).keys()) have.add(stableName(toRoute(new URL(req.url).pathname)));
      }
    } catch {
      /* Cache API заборонено: вважаємо, що кешу немає */
    }
  }
  for (const r of Object.values(RESOURCES)) if (r.url && have.has(r.url)) out[r.id] = 1;
  return out;
}
