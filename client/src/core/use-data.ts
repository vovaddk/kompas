import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { CachePolicy } from '../adaptive/types.ts';
import { apiGet, ApiFailure, type Fetched } from './api.ts';
import { on } from './bus.ts';
import { dataStamp } from './data-stamp.ts';
import { pollMs, runtime } from './runtime.ts';

/** Шляхи, показані зараз: їх варто зберегти, щойно Service Worker візьме сторінку під контроль. */
export const activePaths = new Set<string>();

export type Remote<T> = {
  data: T | null;
  fetchedAt: number | null;
  fromCache: boolean;
  loading: boolean;
  error: string | null;
  reload: () => void;
};

/**
 * Довідкові дані: кеш показується одразу, мережа оновлює.
 * Автооновлення йде з періодом поточного режиму й лише на видимій сторінці.
 */
export function useData<T>(path: string | null, o: { poll?: boolean } = {}): Remote<T> {
  const [res, setRes] = useState<Fetched<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const seq = useRef(0);
  // Для якого шляху стоять дані й прапорець завантаження: на першому кадрі після зміни адреси — ще для старого.
  const settledFor = useRef<string | null>(null);

  const load = useCallback(
    async (policy?: CachePolicy) => {
      if (!path) return;
      const my = ++seq.current;
      setLoading(true);
      try {
        const r = await apiGet<T>(path, { policy: policy ?? runtime.get().candidate.cache });
        if (my !== seq.current) return;
        setRes(r);
        dataStamp.set(r.fetchedAt);
        setError(null);
      } catch (e) {
        if (my !== seq.current) return;
        setError(e instanceof ApiFailure ? e.message : 'Не вдалося завантажити дані.');
      } finally {
        if (my === seq.current) {
          settledFor.current = path;
          setLoading(false);
        }
      }
    },
    [path],
  );

  useEffect(() => {
    setRes(null);
    setError(null);
    void load();
    if (!path) return;
    activePaths.add(path);
    const off = [
      // Service Worker оновив кеш у фоні.
      on('data-updated', ({ url }) => {
        if (url === new URL(path, location.origin).href) void load('cache-first');
      }),
      on('resync', () => void load('network-first')),
    ];
    let t: ReturnType<typeof setTimeout> | null = null;
    const arm = () => {
      const ms = o.poll ? pollMs() : null;
      if (ms === null) return;
      t = setTimeout(() => {
        if (document.visibilityState === 'visible') void load('network-first');
        arm();
      }, ms);
    };
    arm();
    let mode = runtime.get().mode;
    off.push(
      runtime.subscribe((r) => {
        if (r.mode === mode) return;
        mode = r.mode;
        if (t) clearTimeout(t);
        arm();
      }),
    );
    return () => {
      seq.current++;
      activePaths.delete(path);
      if (t) clearTimeout(t);
      off.forEach((f) => f());
    };
  }, [path, load, o.poll]);

  return {
    data: res?.data ?? null,
    fetchedAt: res?.fetchedAt ?? null,
    fromCache: res?.fromCache ?? false,
    loading: loading || (!!path && settledFor.current !== path),
    error,
    reload: useCallback(() => void load('network-first'), [load]),
  };
}
