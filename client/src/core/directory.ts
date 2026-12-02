import type { LatLng, Point, PointsPage, PointType } from '../../../server/src/contract.ts';
import { openState } from './hours.ts';
import { km } from './places.ts';

/**
 * Довідник пунктів на пристрої. Адреса запиту не залежить ні від людини, ні від режиму: один набір дорівнює одному
 * запису в кеші, тож збережене в повному режимі знаходиться й офлайн. Відстань, тип і порядок рахує пристрій,
 * координати людини нікуди не йдуть.
 */
export const SETS = {
  help: ['resilience', 'shelter', 'aid', 'water'],
  med: ['pharmacy', 'hospital', 'trauma'],
} as const satisfies Record<string, readonly PointType[]>;
export type SetId = keyof typeof SETS;

const FIELDS = 'id,type,name,settlement,address,hours,is24x7,phone,services,note,lat,lng';
/** Найбільше, що сервер віддає однією відповіддю. */
export const LIMIT = 500;
export const setUrl = (id: SetId) => `/api/points?type=${SETS[id].join(',')}&limit=${LIMIT}&fields=${FIELDS}`;
/** Спільний для всіх режимів запит головної: черга не вказує на людину, координат немає. */
export const bootstrapUrl = (queue: string | null) => `/api/bootstrap?mode=lite${queue ? `&queue=${encodeURIComponent(queue)}` : ''}`;
export const outageUrl = (queue: string) => `/api/outages?queue=${encodeURIComponent(queue)}`;
export const HELP_URL = '/api/help-requests?limit=100';

/** Усе, що має відкриватися без зв'язку. Близько 12 КБ одноразово, далі відповіді 304. */
export const keepUrls = (queue: string | null): string[] => [
  ...(queue ? [outageUrl(queue)] : []),
  bootstrapUrl(queue),
  setUrl('help'),
  setUrl('med'),
  HELP_URL,
];

/** at — хвилина доби за Києвом: відчинені тоді пункти стоять перед зачиненими. */
type Filter = { types?: readonly PointType[]; open24?: boolean; at?: number };
export type Near = Partial<Point>;

/** Найближчі спершу. Без точки відліку лишається порядок сервера; пункт без координат стоїть у кінці. */
export function fromHere(items: readonly Near[], near: LatLng | null, f: Filter = {}): Near[] {
  const fit = items.filter((p) => (!f.types || (!!p.type && f.types.includes(p.type))) && (!f.open24 || p.is24x7));
  if (!near) return fit;
  return fit
    .map((p) => {
      const d = p.lat === undefined || p.lng === undefined ? NaN : km(near, p as LatLng);
      return Number.isFinite(d) ? { p: { ...p, distanceKm: Math.round(d * 10) / 10 }, d } : { p, d: Infinity };
    })
    .map((x) => ({ ...x, shut: f.at !== undefined && openState(x.p.hours, x.p.is24x7, f.at)?.open === false ? 1 : 0 }))
    // Спершу відчинені, далі за відстанню: зачинений найближчий пункт не допоможе зараз.
    .sort((a, b) => a.shut - b.shut || (a.d === b.d ? 0 : a.d - b.d))
    .map((x) => x.p);
}

/** Обрізаний перелік може не містити найближчих: про це кажемо, а не мовчимо. */
export const isWhole = (p: PointsPage | null) => !!p && p.total <= p.items.length;
