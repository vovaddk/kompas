import type { DemoAddress } from '../../../server/src/contract.ts';
import type { ModeChoice, UserProfile } from '../adaptive/types.ts';
import { isTag, withSaved, withTag, type PlaceTag } from './places.ts';
import { createStore } from './store.ts';

/** `tag`: підпис, який дала людина («Дім»). Записи старих версій його не мають. */
export type SavedAddress = Pick<DemoAddress, 'id' | 'label' | 'queue' | 'lat' | 'lng' | 'settlement'> & { tag?: PlaceTag };
export type Settings = {
  choice: ModeChoice;
  profile: UserProfile;
  /** Активна адреса чи лише черга. Зберігається тільки за дією користувача. */
  address: SavedAddress | null;
  queue: string | null;
  /** Збережені адреси, доступні офлайн. */
  saved: SavedAddress[];
  /** Згода зберігати чернетки з персональними даними на пристрої. */
  keepDrafts: boolean;
};

const KEY = 'vp.settings';
const DEFAULTS: Settings = { choice: 'auto', profile: 'auto', address: null, queue: null, saved: [], keepDrafts: false };

/** Старий або пошкоджений запис не ламає застосунок: невідомі підписи відкидаються, адреси лишаються. */
export function readSettings(raw: string | null): Settings {
  try {
    const s = { ...DEFAULTS, ...(JSON.parse(raw ?? '{}') as Partial<Settings>) };
    const saved = Array.isArray(s.saved) ? s.saved.filter((x) => typeof x?.id === 'string' && typeof x.queue === 'string') : [];
    return { ...s, saved: saved.map(({ tag, ...x }) => (isTag(tag) ? { ...x, tag } : x)) };
  } catch {
    return DEFAULTS;
  }
}
function load(): Settings {
  try {
    return readSettings(localStorage.getItem(KEY));
  } catch {
    return DEFAULTS;
  }
}

export const settings = createStore<Settings>(load());
settings.subscribe((s) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* сховище переповнене або заборонене: налаштування діють до кінця сесії */
  }
});
export const patchSettings = (p: Partial<Settings>) => settings.set((s) => ({ ...s, ...p }));

export function chooseAddress(a: SavedAddress) {
  const { id, label, queue, lat, lng, settlement } = a;
  const slim = { id, label, queue, lat, lng, settlement };
  settings.set((s) => ({
    ...s,
    address: slim,
    queue,
    saved: withSaved(s.saved, slim),
  }));
}
export const tagAddress = (id: string, tag: PlaceTag | null) => settings.set((s) => ({ ...s, saved: withTag(s.saved, id, tag) }));
export const resetSettings = () => {
  localStorage.removeItem(KEY);
  settings.set(DEFAULTS);
};
