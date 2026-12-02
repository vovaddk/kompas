import type {
  HelpCategory,
  HelpKind,
  Point,
  PointService,
  PointType,
  DemoAddress,
} from './contract.ts';
import { prng } from './sim.ts';
import { QUEUES } from './outages.ts';

/**
 * Населені пункти реальні; вулиці, назви й телефони вигадані. Вага визначає частку у спільному розіграші.
 * Міста поза Львівською областю мають вагу 0 і власне зерно (BEYOND), тому решта записів не змінюється.
 */
export const SETTLEMENTS: [name: string, lat: number, lng: number, weight: number][] = [
  ['Львів', 49.8397, 24.0297, 9],
  ['Дрогобич', 49.3496, 23.5061, 3],
  ['Стрий', 49.2627, 23.8561, 3],
  ['Самбір', 49.5183, 23.2041, 2],
  ['Борислав', 49.2863, 23.4275, 2],
  ['Трускавець', 49.2786, 23.505, 2],
  ['Золочів', 49.8075, 24.9031, 2],
  ['Броди', 50.0814, 25.1536, 1],
  ['Сокаль', 50.4836, 24.2836, 1],
  ['Яворів', 49.9386, 23.3825, 2],
  ['Городок', 49.7844, 23.6486, 1],
  ['Миколаїв', 49.5242, 23.9756, 1],
  ['Жовква', 50.0553, 23.9711, 1],
  ['Радехів', 50.2828, 24.6375, 1],
  ['Мостиська', 49.7947, 23.1492, 1],
  ['Турка', 49.1539, 23.0306, 1],
  ['Сколе', 49.0369, 23.5136, 1],
  ['Ходорів', 49.4039, 24.3225, 1],
  ['Хмельницький', 49.4196, 26.9871, 0],
  ['Сміла', 49.2340, 31.8740, 0],
];
/** Розкид пунктів (spread) і адрес (near) навколо центру, кількість адрес, початок вигаданого телефону. */
const BEYOND: Record<string, { spread: number; near: number; addresses: number; phone: string }> = {
  Хмельницький: { spread: 0.034, near: 0.02, addresses: 8, phone: '382 00' },
  Сміла: { spread: 0.02, near: 0.01, addresses: 6, phone: '4733 0' },
};

const STREETS = [
  'Калинова',
  'Світанкова',
  'Вербова',
  'Нагірна',
  'Яблунева',
  'Джерельна',
  'Липова Алея',
  'Кленова',
  'Обрійна',
  'Ставкова',
  'Млинарська',
  'Бузкова',
  'Гончарна',
  'Ткацька',
  'Перемичка',
  'Зоряна',
];

const NAMES: Record<PointType, string[]> = {
  resilience: [
    'Хаб «Тепла зала»',
    'Пункт незламності у гімназії',
    'Хаб «Розетка»',
    'Пункт незламності у бібліотеці',
    'Намет «Промінь»',
    'Хаб у будинку культури',
  ],
  shelter: [
    'Укриття гімназії',
    'Підвальне укриття ЖК «Обрій»',
    'Укриття бібліотеки',
    'Укриття спорткомплексу',
    'Підземний паркінг «Кільце»',
  ],
  aid: [
    'Гуманітарний склад «Долоні»',
    'Пункт видачі «Спільно»',
    'Волонтерський штаб «Вулик»',
    'Благодійна кухня «Борщ»',
  ],
  water: ['Бювет', 'Пункт розливу води', 'Автоцистерна з водою', 'Артезіанська колонка'],
  pharmacy: [
    'Аптека «Липовий цвіт»',
    'Аптека «Сім трав»',
    'Чергова аптека «Ромен»',
    'Аптека «Мурашник»',
  ],
  hospital: ['Міська лікарня № ', 'Дитяча лікарня № ', 'Центр первинної допомоги № '],
  trauma: ['Травмпункт № ', 'Відділення невідкладної допомоги № '],
};
const COUNT: Record<PointType, number> = {
  resilience: 48,
  shelter: 46,
  aid: 36,
  water: 34,
  pharmacy: 44,
  hospital: 32,
  trauma: 30,
};
const SERVICES: Record<PointType, PointService[]> = {
  resilience: ['heat', 'power', 'internet', 'water', 'food', 'generator'],
  shelter: ['heat', 'water', 'power'],
  aid: ['food', 'clothes', 'water'],
  water: ['water'],
  pharmacy: ['generator'],
  hospital: ['generator', 'heat'],
  trauma: ['generator'],
};
const NOTES = [
  'Вхід з подвір’я, є пандус.',
  'Можна з тваринами.',
  'Є тихе місце для дітей.',
  'Беріть власний зарядний кабель.',
  'До сорока місць.',
];

const pick = <T>(r: () => number, a: readonly T[]): T => a[Math.floor(r() * a.length)]!;
const round = (x: number) => Math.round(x * 1e5) / 1e5;

function place(r: () => number) {
  const total = SETTLEMENTS.reduce((s, x) => s + x[3], 0);
  let u = r() * total;
  const s = SETTLEMENTS.find((x) => (u -= x[3]) < 0) ?? SETTLEMENTS[0]!;
  const spread = s[0] === 'Львів' ? 0.05 : 0.018;
  return {
    settlement: s[0],
    lat: round(s[1] + (r() - 0.5) * spread),
    lng: round(s[2] + (r() - 0.5) * spread * 1.5),
  };
}

/** Пунктів кожного виду в місті поза областю. */
const BEYOND_COUNT: Record<PointType, number> = { resilience: 6, shelter: 6, aid: 4, water: 4, pharmacy: 5, hospital: 3, trauma: 2 };

/**
 * Справжні пункти, додані на прохання. Окремо від розіграшу: наявні пункти не змінюються, topUp дописує їх у базу.
 * Відомі лише вид і адреса. Години й послуги типові для пункту незламності, телефону немає, щоб не вигадувати номер.
 */
const REAL_POINTS: Point[] = [
  {
    id: 'resilience-smila-paskhalina-44b',
    type: 'resilience',
    name: 'Пункт незламності',
    settlement: 'Сміла',
    address: 'вул. Юрія Пасхаліна, 44Б',
    hours: 'цілодобово',
    is24x7: true,
    phone: null,
    services: ['heat', 'power', 'internet', 'water'],
    note: null,
    // Номерів на вулиці в OpenStreetMap немає: точка біля середини вулиці, на парному боці від 43А.
    lat: 49.20074,
    lng: 31.88479,
  },
];

export function makePoints(): Point[] {
  const r = prng(20260101);
  const r2 = prng(20260202);
  const out: Point[] = [];
  const last = { ...COUNT };
  for (const type of Object.keys(COUNT) as PointType[])
    for (let i = 1; i <= COUNT[type]; i++) out.push(makePoint(r, type, i, place(r)));
  for (const [name, lat, lng] of SETTLEMENTS) {
    const b = BEYOND[name];
    if (!b) continue;
    for (const type of Object.keys(COUNT) as PointType[])
      for (let k = 0; k < BEYOND_COUNT[type]; k++)
        out.push(
          makePoint(r2, type, ++last[type], {
            settlement: name,
            lat: round(lat + (r2() - 0.5) * b.spread),
            lng: round(lng + (r2() - 0.5) * b.spread * 1.5),
          }),
        );
  }
  return [...out, ...REAL_POINTS];
}

function makePoint(r: () => number, type: PointType, i: number, p: ReturnType<typeof place>): Point {
  const base = pick(r, NAMES[type]);
  const is24x7 =
    type === 'shelter' ||
    type === 'trauma' ||
    (type === 'hospital' && r() < 0.7) ||
    (type === 'pharmacy' && r() < 0.5) ||
    (type === 'resilience' && r() < 0.35);
  return {
    id: `${type}-${String(i).padStart(2, '0')}`,
    type,
    name: base.endsWith('№ ') ? `${base}${i}` : base,
    ...p,
    address: `вул. ${pick(r, STREETS)}, ${1 + Math.floor(r() * 90)}`,
    hours: is24x7 ? 'цілодобово' : pick(r, ['08:00–20:00', '09:00–18:00', '07:30–21:00']),
    is24x7,
    phone:
      type === 'water'
        ? null
        : `+380 ${BEYOND[p.settlement]?.phone ?? '32 000'} ${10 + Math.floor(r() * 89)} ${10 + Math.floor(r() * 89)}`,
    services: SERVICES[type].filter((_, k) => k === 0 || r() < 0.62),
    note: r() < 0.3 ? pick(r, NOTES) : null,
  };
}

/**
 * Справжні адреси, додані на прохання. Окремо від розіграшу, тому наявні адреси не змінюються,
 * а topUp дописує їх у вже наповнену базу. Черга відключень і графік до них однаково вигадані.
 */
const REAL_ADDRESSES: DemoAddress[] = [
  // Номера 43А в OpenStreetMap немає: точка стоїть посередині вулиці (way 281827104), похибка до 0,4 км.
  { id: 'adr-smila-paskhalina-43a', label: 'Сміла, вул. Юрія Пасхаліна, 43А', settlement: 'Сміла', queue: '2.1', lat: 49.20061, lng: 31.88463 },
];

export function makeAddresses(): DemoAddress[] {
  const r = prng(777);
  const out: DemoAddress[] = [];
  let i = 0;
  for (const [name, lat, lng, w] of SETTLEMENTS) {
    const n = BEYOND[name]?.addresses ?? (name === 'Львів' ? 16 : w + 1);
    for (let k = 0; k < n; k++) {
      const street = STREETS[(i * 5 + k) % STREETS.length]!;
      out.push({
        id: `adr-${++i}`,
        label: `${name}, вул. ${street}, ${1 + Math.floor(r() * 60)}`,
        settlement: name,
        queue: QUEUES[(i * 7) % QUEUES.length]!,
        lat: round(lat + (r() - 0.5) * (BEYOND[name]?.near ?? 0.02)),
        lng: round(lng + (r() - 0.5) * 1.5 * (BEYOND[name]?.near ?? 0.02)),
      });
    }
  }
  return [...out, ...REAL_ADDRESSES];
}

type H = [HelpKind, HelpCategory, string, string, boolean, string | null];
const HELP: H[] = [
  [
    'need',
    'power',
    'Потрібна зарядна станція для медичного концентратора',
    'Відключення по три години, станції вистачило б на одну зміну. Можемо забрати самі.',
    true,
    'station',
  ],
  [
    'need',
    'medicine',
    'Привезти ліки людині, яка не виходить з дому',
    'Рецепт є, аптека поруч працює. Потрібна лише доставка до дверей.',
    true,
    null,
  ],
  [
    'need',
    'food',
    'Продуктовий набір для родини з трьома дітьми',
    'Крупи, олія, дитяче харчування. Без поспіху, до кінця тижня.',
    false,
    'box',
  ],
  [
    'need',
    'transport',
    'Довезти до лікарні на планову процедуру',
    'Людина на кріслі колісному, потрібна машина з місцем у багажнику.',
    false,
    null,
  ],
  [
    'need',
    'repair',
    'Затягнути плівкою два вікна',
    'Плівку маємо, бракує того, хто допоможе з драбиною.',
    true,
    'window',
  ],
  [
    'need',
    'shelter',
    'Прихисток на дві ночі',
    'Мама з дитиною, далі їдуть до родичів.',
    true,
    null,
  ],
  [
    'need',
    'other',
    'Зарядити павербанки для бригади',
    'П’ять павербанків по 20 000 мА·год, заберемо ввечері.',
    false,
    'powerbank',
  ],
  [
    'need',
    'food',
    'Вода для під’їзду під час аварії',
    'Потрібно шість бутлів по 19 літрів, ліфт не працює.',
    true,
    'water',
  ],
  [
    'need',
    'repair',
    'Оглянути генератор перед зимою',
    'Запускається з третього разу, інструкція є.',
    false,
    'generator',
  ],
  ['need', 'transport', 'Перевезти ковдри зі складу', 'Обсяг близько половини буса.', false, 'box'],
  [
    'offer',
    'power',
    'Позичу зарядну станцію на добу',
    'Ємність 1 кВт·год, віддам зарядженою.',
    false,
    'station',
  ],
  [
    'offer',
    'transport',
    'Можу підвезти ввечері у межах міста',
    'Легкова, чотири місця, після 18:00.',
    false,
    null,
  ],
  [
    'offer',
    'food',
    'Готую гарячі обіди для літніх сусідів',
    'До десяти порцій щодня, можу занести.',
    false,
    'box',
  ],
  [
    'offer',
    'repair',
    'Електрик, допоможу під’єднати інвертор',
    'Вихідні, інструмент свій.',
    false,
    'generator',
  ],
  [
    'offer',
    'shelter',
    'Кімната для родини на тиждень',
    'Окремий вхід, є пічне опалення.',
    false,
    'window',
  ],
  [
    'offer',
    'medicine',
    'Виміряю тиск і цукор удома',
    'Медсестра, після зміни, без оплати.',
    false,
    null,
  ],
  [
    'offer',
    'other',
    'Роздаю свічки й ліхтарики',
    'Двадцять наборів, забирати самостійно.',
    false,
    'candle',
  ],
  [
    'offer',
    'food',
    'Питна вода зі свердловини',
    'Набирайте у свою тару, щодня з 8 до 20.',
    false,
    'water',
  ],
];

export type HelpSeed = {
  id: string;
  kind: HelpKind;
  category: HelpCategory;
  title: string;
  text: string;
  settlement: string;
  contact: string;
  urgent: boolean;
  photo: string | null;
  lat: number;
  lng: number;
  createdAt: string;
};

/**
 * Волонтери з іменем, усі вигадані. Окремо від спільного розіграшу, щоб наявні записи не змінили
 * місця й текстів. Ідентифікатор сталий: topUp дописує запис і в уже наповнену базу.
 */
const PEOPLE: Omit<HelpSeed, 'createdAt' | 'contact'>[] = [
  {
    id: 'help-37',
    kind: 'offer',
    category: 'power',
    title: 'Ірина: заряджу телефони, павербанки й медичні прилади',
    text: 'Волонтерка зі Сміли. Станція на 2 кВт·год, щодня з 9 до 21. Можу привезти заряджений павербанк, якщо людина не виходить з дому.',
    urgent: false,
    photo: '/demo/station.webp',
    settlement: 'Сміла',
    lat: 49.2318,
    lng: 31.8794,
  },
];

export function makeHelp(now: Date): HelpSeed[] {
  const r = prng(4242);
  const drawn = Array.from({ length: 36 }, (_, i) => {
    const h = HELP[i % HELP.length]!;
    const p = place(r);
    return {
      id: `help-${String(i + 1).padStart(2, '0')}`,
      kind: h[0],
      category: h[1],
      title: h[2],
      text: h[3],
      urgent: h[4] && i < HELP.length,
      photo: h[5] ? `/demo/${h[5]}.webp` : null,
      settlement: p.settlement,
      lat: p.lat,
      lng: p.lng,
      contact: `демо-контакт ${i + 1}`,
      createdAt: new Date(now.getTime() - i * 2_700_000 - 600_000).toISOString(),
    };
  });
  const named = PEOPLE.map((p, k) => ({
    ...p,
    contact: `демо-контакт ${drawn.length + k + 1}`,
    createdAt: new Date(now.getTime() - (k + 1) * 300_000).toISOString(),
  }));
  return [...drawn, ...named];
}
