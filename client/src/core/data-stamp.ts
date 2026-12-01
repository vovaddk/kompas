import { createStore } from './store.ts';

/** Час останнього отримання довідкових даних, показаних на сторінці. */
export const dataStamp = createStore<number | null>(null);
