import { createStore } from '../core/store.ts';
/** «Змінити адресу» живе в шапці, а вибір адреси на сторінці: стан спільний. */
export const editAddress = createStore(false);
