import { useEffect, useState } from 'preact/hooks';

/** Мінімальне спостережуване сховище: жодних залежностей, сумісне з хуками Preact. */
export type Store<T> = {
  get(): T;
  set(next: T | ((prev: T) => T)): void;
  subscribe(fn: (v: T) => void): () => void;
};

export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const subs = new Set<(v: T) => void>();
  return {
    get: () => value,
    set(next) {
      const v = typeof next === 'function' ? (next as (p: T) => T)(value) : next;
      if (Object.is(v, value)) return;
      value = v;
      for (const f of [...subs]) f(v);
    },
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
}

export function useStore<T, S = T>(store: Store<T>, pick: (v: T) => S = (v) => v as unknown as S): S {
  const [s, setS] = useState(() => pick(store.get()));
  useEffect(() => {
    const on = (v: T) => setS(() => pick(v));
    on(store.get());
    return store.subscribe(on);
  }, [store]);
  return s;
}
