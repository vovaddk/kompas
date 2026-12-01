import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { config } from './params.ts';
import { allows, runtime } from './runtime.ts';
import { useStore } from './store.ts';

/**
 * Важкі модулі підключаються лише тут і лише через dynamic import().
 * Якщо v_i = 0, відповідний файл не запитується взагалі.
 */
const LOADERS = {
  'full-css': () => import('../extras/full-style.ts'),
  'home-extras': () => import('../extras/HomeExtras.tsx'),
  'day-scale': () => import('../extras/DayScale.tsx'),
  'form-extras': () => import('../extras/FormExtras.tsx'),
  'reference-extras': () => import('../extras/ReferenceExtras.tsx'),
  'map-js': () => import('../extras/MapView.tsx'),
  // Немає в маніфесті ресурсів: плакат не входить до жодної операції й завантажується лише за натисканням.
  'print-poster': () => import('../extras/PrintPoster.tsx'),
} as const;
export type ExtraId = keyof typeof LOADERS;
type Mod<K extends ExtraId> = Awaited<ReturnType<(typeof LOADERS)[K]>>;

const ready = new Map<ExtraId, unknown>();
const loading = new Map<ExtraId, Promise<unknown>>();

export function loadExtra<K extends ExtraId>(id: K): Promise<Mod<K>> {
  if (ready.has(id)) return Promise.resolve(ready.get(id) as Mod<K>);
  let p = loading.get(id);
  if (!p) {
    p = LOADERS[id]().then(
      (m) => {
        ready.set(id, m);
        return m;
      },
      (e: unknown) => {
        // Невдале завантаження можна повторити: у кеші помилка не лишається.
        loading.delete(id);
        throw e;
      },
    );
    loading.set(id, p);
  }
  return p as Promise<Mod<K>>;
}

export type ExtraState<K extends ExtraId> =
  | { status: 'off' }
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; mod: Mod<K> };

export function useExtra<K extends ExtraId>(id: K): ExtraState<K> {
  const on = useStore(runtime, (r) => allows(r, id));
  const [, bump] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!on || ready.has(id)) return;
    let live = true;
    setFailed(false);
    loadExtra(id).then(
      () => live && bump((n) => n + 1),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [id, on]);
  if (!on) return { status: 'off' };
  if (ready.has(id)) return { status: 'ready', mod: ready.get(id) as Mod<K> };
  return { status: failed ? 'failed' : 'loading' };
}

/** Конфігурація full статична: сторінка й усі її доповнення завантажуються разом, без поступового нарощування. */
export const preloadFor = (ids: readonly ExtraId[]): Promise<unknown> =>
  config === 'full' ? Promise.all(ids.map((i) => loadExtra(i).catch(() => null))) : Promise.resolve();

export type Lazy = ComponentType<Record<string, unknown>>;
