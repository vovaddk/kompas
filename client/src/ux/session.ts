import { createStore } from '../core/store.ts';
import type { Session } from './model.ts';

const KEY = 'vp.ux.active';
const ARCHIVE = 'vp.ux.archive';
const read = <T>(k: string, d: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(k) ?? 'null') as T | null) ?? d;
  } catch {
    return d;
  }
};

/** Сесія живе в localStorage: між конфігураціями сторінка перезавантажується. */
export const session = createStore<Session | null>(read<Session | null>(KEY, null));
session.subscribe((s) => {
  if (s) localStorage.setItem(KEY, JSON.stringify(s));
  else localStorage.removeItem(KEY);
  dispatchEvent(new Event('vp-ux'));
});

export const archive = {
  all: () => read<Session[]>(ARCHIVE, []),
  add: (s: Session) =>
    localStorage.setItem(ARCHIVE, JSON.stringify([...archive.all().filter((x) => x.participant !== s.participant), s])),
  clear: () => localStorage.removeItem(ARCHIVE),
};
