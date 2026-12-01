/** Чисті правила кешування, п. 2.6. Покриті юніт-тестами. */
export type ReferenceGroup = 'outages' | 'bootstrap' | 'help' | 'points' | 'addresses';
export type Category =
  | { kind: 'navigation' }
  | { kind: 'static' }
  | { kind: 'reference'; group: ReferenceGroup }
  | { kind: 'private' };

const GROUPS: [prefix: string, group: ReferenceGroup][] = [
  ['/api/outages', 'outages'],
  ['/api/bootstrap', 'bootstrap'],
  ['/api/help-requests', 'help'],
  ['/api/points', 'points'],
  ['/api/addresses', 'addresses'],
];

/** near дозволено кешувати лише загрубленим до 0,1° (близько 10 км): це рівень міста, а не місця людини. */
const preciseNear = (v: string | null) =>
  v !== null &&
  v.split(',').some((x) => Math.abs(Number(x) * 10 - Math.round(Number(x) * 10)) > 1e-6);

type Req = { url: string; method: string; mode?: string };

/** Усе, що не віднесено явно до статичних чи довідкових, вважається персональним і не кешується. */
export function categorize(req: Req, origin: string, base = ''): Category {
  const u = new URL(req.url);
  if (u.origin !== origin || req.method !== 'GET') return { kind: 'private' };
  if (u.pathname.startsWith('/api/')) {
    // Набраний користувачем текст адреси й точні координати не мають осідати в ключах кешу.
    if (u.searchParams.has('q') || preciseNear(u.searchParams.get('near')))
      return { kind: 'private' };
    const g = GROUPS.find(([p]) => u.pathname === p);
    return g ? { kind: 'reference', group: g[1] } : { kind: 'private' };
  }
  if (!u.pathname.startsWith(`${base}/`)) return { kind: 'private' };
  if (req.mode === 'navigate') return { kind: 'navigation' };
  if (
    u.pathname.startsWith(`${base}/assets/`) ||
    u.pathname.startsWith(`${base}/demo/`) ||
    u.pathname.startsWith(`${base}/icons/`)
  )
    return { kind: 'static' };
  return { kind: 'private' };
}

export const ttlFor = (g: ReferenceGroup, table: Record<ReferenceGroup, number>) => table[g];

/** cᵢ(t) = sᵢ·aᵢ·1{t − tᵢ ≤ TTLᵢ}, формула (24). */
export function cacheWeight(i: {
  stored: boolean;
  accessible: boolean;
  fetchedAt: number;
  now: number;
  ttl: number;
}): 0 | 1 {
  return i.stored && i.accessible && i.now - i.fetchedAt <= i.ttl ? 1 : 0;
}
