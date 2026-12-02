type Box = { s: number; w: number; n: number; e: number };
type Data = { W: number; H: number } & Record<'build' | 'foot' | 'green' | 'main' | 'mid' | 'rail' | 'stream' | 'street' | 'water', string>;
export type City = { id: string; box: Box; load: () => Promise<Data>; /** Місто поза намальованою областю: оглядової підкладки навколо немає. */ far?: boolean; /** Власний запас від краю, якщо справжня адреса лежить біля нього. */ margin?: number };

/**
 * Міста зі справжніми вулицями OpenStreetMap. Кожне є окремим файлом: вантажиться лише місто адреси.
 * Межі збігаються з BOX у файлі даних. Кольори дає map.css, тому темна палітра не потребує других даних.
 */
const CITIES: City[] = [
  { id: 'lviv', box: { s: 49.808, w: 23.985, n: 49.872, e: 24.075 }, load: () => import('./lviv-data.ts') },
  { id: 'khmelnytskyi', box: { s: 49.388, w: 26.942, n: 49.452, e: 27.032 }, load: () => import('./khmelnytskyi-data.ts'), far: true },
  // Вул. Юрія Пасхаліна, 43А лежить за 0,6 км від південного краю даних: з типовим запасом там малювалося б вигадане місто.
  { id: 'smila', box: { s: 49.195, w: 31.84, n: 49.25, e: 31.93 }, load: () => import('./smila-data.ts'), far: true, margin: 0.004 },
];
/** Запас близько кілометра: біля краю справжніх вулиць намальоване місто виглядає цілішим. */
const MARGIN = 0.009;
const within = (b: Box, p: { lat: number; lng: number }, m: number) => p.lat > b.s + m && p.lat < b.n - m && p.lng > b.w + m * 1.5 && p.lng < b.e - m * 1.5;
export const cityAt = (p: { lat: number; lng: number }): City | undefined => CITIES.find((c) => within(c.box, p, c.margin ?? MARGIN));
export const inCity = (c: City, p: { lat: number; lng: number }): boolean => within(c.box, p, 0);
export const boundsOf = ({ box: b }: City): [[number, number], [number, number]] => [[b.s, b.w], [b.n, b.e]];

const FADE = 420;
/** Краї розчиняються в кольорі землі: смуги замість маски, бо маска малює проміжний растр усього міста. */
const edges = (X: number, Y: number, W: number, H: number) =>
  (
    [
      ['l', `x="${X}" y="${Y}" width="${FADE}" height="${H}"`, ''],
      ['r', `x="${-X - FADE}" y="${Y}" width="${FADE}" height="${H}"`, 'x1="1" x2="0"'],
      ['t', `x="${X}" y="${Y}" width="${W}" height="${FADE}"`, 'x2="0" y2="1"'],
      ['b', `x="${X}" y="${-Y - FADE}" width="${W}" height="${FADE}"`, 'x2="0" y1="1" y2="0"'],
    ] as const
  ).map(([id, rect, dir]) => ({
    def: `<linearGradient id="o-${id}" ${dir}><stop class="o-fade"/><stop class="o-fade" offset="1" stop-opacity="0"/></linearGradient>`,
    rect: `<rect ${rect} fill="url(#o-${id})"/>`,
  }));

export function streetsSvg({ W, H, build, foot, green, main, mid, rail, stream, street, water }: Data): SVGSVGElement {
  const X = -W / 2;
  const Y = -H / 2;
  const edge = edges(X, Y, W, H);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `${X} ${Y} ${W} ${H}`);
  const line = (k: string, d: string) => `<path class="o-line ${k}" d="${d}"/>`;
  svg.innerHTML =
    `<defs>${edge.map((e) => e.def).join('')}</defs><rect class="c-land" x="${X}" y="${Y}" width="${W}" height="${H}"/>` +
    `<path class="c-park" transform="scale(2)" d="${green}"/><path class="c-block" transform="scale(3)" d="${build}"/><path class="o-water" transform="scale(2)" d="${water}"/>` +
    line('o-stream', stream) + line('o-rail', rail) +
    line('o-case o-street', street) + line('o-case o-mid', mid) + line('o-case o-main', main) +
    line('o-foot', foot) + line('o-street', street) + line('o-mid', mid) + line('o-main', main) +
    edge.map((e) => e.rect).join('');
  return svg;
}
