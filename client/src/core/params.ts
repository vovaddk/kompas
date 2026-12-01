import { toUrl } from './base.ts';

/** Примусові параметри сторінки: ?config=, ?metrics=1, ?timescale=. */
export type ConfigId = 'full' | 'lite-cache' | 'adaptive';

const KEY = 'vp.config';
const isConfig = (v: string | null): v is ConfigId => v === 'full' || v === 'lite-cache' || v === 'adaptive';

const query = new URLSearchParams(location.search);

function readConfig(): ConfigId {
  const q = query.get('config');
  if (isConfig(q)) {
    localStorage.setItem(KEY, q);
    return q;
  }
  const saved = localStorage.getItem(KEY);
  return isConfig(saved) ? saved : 'adaptive';
}

/**
 * Що саме дозволяє кожна конфігурація (розділ 9).
 * lite-cache — сильна базова лінія: кеш і чернетки є, немає лише адаптації та черги відкладеного надсилання.
 * `&outbox=1` додає їй чергу, щоб відокремити внесок черги від внеску адаптації.
 */
export type Capabilities = { serviceWorker: boolean; drafts: boolean; outbox: boolean; adaptive: boolean };
const CAPS: Record<ConfigId, Capabilities> = {
  full: { serviceWorker: false, drafts: false, outbox: false, adaptive: false },
  'lite-cache': { serviceWorker: true, drafts: true, outbox: query.get('outbox') === '1', adaptive: false },
  adaptive: { serviceWorker: true, drafts: true, outbox: true, adaptive: true },
};

export const config: ConfigId = readConfig();
export const caps: Capabilities = CAPS[config];

/** Прискорення таймерів опитування для стенда (1 — реальний час). */
export const timeScale = Math.max(1, Number(query.get('timescale')) || 1);
export const collectMetrics = query.get('metrics') === '1';

export function switchConfig(next: ConfigId, path = '/nalashtuvannia') {
  localStorage.setItem(KEY, next);
  location.assign(toUrl(path));
}
