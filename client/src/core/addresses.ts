import type { AddressList, DemoAddress } from '../../../server/src/contract.ts';
import { matchesAddress } from '../../../server/src/address-search.ts';
import { apiGet } from './api.ts';

let all: Promise<DemoAddress[]> | null = null;

/**
 * Пошук адреси на пристрої. Перелік завантажується один раз і лягає в кеш довідкових даних,
 * тож набраний текст нікуди не надсилається, а пошук працює й без зв'язку.
 */
export async function searchAddresses(q: string, limit = 12): Promise<DemoAddress[]> {
  all ??= apiGet<AddressList>('/api/addresses', { quiet: true }).then(
    (r) => r.data.items,
    (e: unknown) => {
      all = null;
      throw e;
    },
  );
  const t = q.trim();
  return t ? (await all).filter((a) => matchesAddress(a.label, t)).slice(0, limit) : [];
}
