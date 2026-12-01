import type { LatLng } from '../../../server/src/contract.ts';

/** Міста, відкриті на «Карті»: справжні вулиці й демо-пункти. */
export type OpenCity = LatLng & { id: string; name: string; /** Місцевий відмінок. */ at: string; oblast: string; iso: string };
export const OPEN_CITIES: readonly OpenCity[] = [
  { id: 'lviv', name: 'Львів', at: 'у Львові', oblast: 'Львівська область', iso: 'UA-46', lat: 49.8397, lng: 24.0297 },
  { id: 'khmelnytskyi', name: 'Хмельницький', at: 'у Хмельницькому', oblast: 'Хмельницька область', iso: 'UA-68', lat: 49.4196, lng: 26.9871 },
  { id: 'smila', name: 'Сміла', at: 'у Смілі', oblast: 'Черкаська область', iso: 'UA-71', lat: 49.234, lng: 31.874 },
];

/** Решта обласних центрів, Київ, Сімферополь і Севастополь: їх видно, але вони ще не відкриті. */
export const CLOSED_CITIES: readonly (LatLng & { name: string })[] = [
  { name: 'Вінниця', lat: 49.2331, lng: 28.4682 }, { name: 'Дніпро', lat: 48.4647, lng: 35.0462 },
  { name: 'Донецьк', lat: 48.0159, lng: 37.8028 }, { name: 'Житомир', lat: 50.2547, lng: 28.6587 },
  { name: 'Запоріжжя', lat: 47.8388, lng: 35.1396 }, { name: 'Івано-Франківськ', lat: 48.9226, lng: 24.7111 },
  { name: 'Київ', lat: 50.4501, lng: 30.5234 }, { name: 'Кропивницький', lat: 48.5079, lng: 32.2623 },
  { name: 'Луганськ', lat: 48.574, lng: 39.3078 }, { name: 'Луцьк', lat: 50.7472, lng: 25.3254 },
  { name: 'Миколаїв', lat: 46.975, lng: 31.9946 }, { name: 'Одеса', lat: 46.4825, lng: 30.7233 },
  { name: 'Полтава', lat: 49.5883, lng: 34.5514 }, { name: 'Рівне', lat: 50.6199, lng: 26.2516 },
  { name: 'Севастополь', lat: 44.6166, lng: 33.5254 }, { name: 'Сімферополь', lat: 44.9521, lng: 34.1024 },
  { name: 'Суми', lat: 50.9077, lng: 34.7981 }, { name: 'Тернопіль', lat: 49.5535, lng: 25.5948 },
  { name: 'Ужгород', lat: 48.6208, lng: 22.2879 }, { name: 'Харків', lat: 49.9935, lng: 36.2304 },
  { name: 'Херсон', lat: 46.6354, lng: 32.6169 }, { name: 'Черкаси', lat: 49.4444, lng: 32.0598 },
  { name: 'Чернівці', lat: 48.2915, lng: 25.9403 }, { name: 'Чернігів', lat: 51.4982, lng: 31.2893 },
];
