/**
 * Спільний контракт API. Клієнт імпортує звідси ЛИШЕ типи (`import type`),
 * тому в бандл нічого не потрапляє, а розбіжність дає помилку компіляції.
 */

export type LatLng = { lat: number; lng: number };

/** Службові поля, що супроводжують усі довідкові відповіді. */
export type Provenance = {
  demo: true;
  source: string;
  /** Коли джерело востаннє оновило дані, ISO 8601. */
  updatedAt: string;
};

export type OutageKind = 'outage' | 'possible';
/** Інтервал у хвилинах від початку доби, [from; to). */
export type OutageInterval = { from: number; to: number; kind: OutageKind };
export type OutageDay = { date: string; intervals: OutageInterval[] };
export type OutageIncident = {
  id: string;
  title: string;
  settlement: string;
  startedAt: string;
  /** Орієнтовний час відновлення; null означає «ще невідомо». */
  restoreEta: string | null;
};
export type OutageSchedule = Provenance & {
  queue: string;
  days: OutageDay[];
  incidents: OutageIncident[];
};

export type DemoAddress = LatLng & { id: string; label: string; settlement: string; queue: string };
export type AddressList = Provenance & { items: DemoAddress[] };

export type PointType =
  'shelter' | 'resilience' | 'aid' | 'water' | 'pharmacy' | 'hospital' | 'trauma';
export type PointService =
  'heat' | 'power' | 'internet' | 'water' | 'food' | 'generator' | 'clothes';
export type Point = LatLng & {
  id: string;
  type: PointType;
  name: string;
  settlement: string;
  address: string;
  hours: string;
  is24x7: boolean;
  phone: string | null;
  services: PointService[];
  note: string | null;
  /** Є, лише якщо в запиті передано near. Кілометри. */
  distanceKm?: number;
};
export type PointsPage = Provenance & {
  items: Partial<Point>[];
  total: number;
  limit: number;
  offset: number;
};

export type HelpKind = 'need' | 'offer';
export type HelpCategory =
  'transport' | 'food' | 'medicine' | 'power' | 'shelter' | 'repair' | 'other';
export type HelpRequest = {
  id: string;
  kind: HelpKind;
  category: HelpCategory;
  title: string;
  text: string;
  settlement: string;
  urgent: boolean;
  photo: string | null;
  createdAt: string;
  /** Скільки людей відгукнулося. Самих відгуків і контактів назовні немає. */
  responses: number;
  /** Після цього моменту запит зникає з переліку. null: демо-запит без строку. */
  expiresAt: string | null;
  /** Демо-запит: автора немає, домовленість імітується. */
  seeded: boolean;
} & Partial<LatLng>;
export type HelpPage = Provenance & {
  items: HelpRequest[];
  total: number;
  limit: number;
  offset: number;
};

export type AppealCategory =
  'power' | 'heating' | 'water' | 'roads' | 'social' | 'damage' | 'other';
export type AppealInput = {
  category: AppealCategory;
  description: string;
  address: string;
  contact: string;
  /** Чи буде довантажено вкладення окремим запитом. */
  attachmentExpected: boolean;
};
export type HelpInput = {
  kind: HelpKind;
  category: HelpCategory;
  title: string;
  text: string;
  settlement: string;
  contact: string;
  urgent: boolean;
};

export type AppealState = 'received' | 'in_review' | 'answered';
export type AppealReceipt = {
  id: string;
  number: string;
  acceptedAt: string;
  version: number;
  /** Разом із номером відкриває звернення на іншому пристрої. */
  code: string;
};
/** solved: null — заявник ще не сказав, чи вирішено. */
export type AppealAnswer = { text: string; at: string; solved: boolean | null };
export type AppealStatus = {
  id: string;
  number: string;
  state: AppealState;
  version: number;
  acceptedAt: string;
  updatedAt: string;
  category: AppealCategory;
  attachment: 'none' | 'expected' | 'received';
  supplement: string | null;
  /** До цього дня має бути відповідь: 30 днів від прийняття або від повернення на розгляд. */
  dueAt: string;
  /** Відповіді за порядком, остання чинна. Доки звернення на розгляді, чинної немає. */
  answers: AppealAnswer[];
};
export type AppealFeedback = { version: number; solved: boolean; comment: string };
export type AppealLookup = { number: string; code: string };
export type HelpReceipt = {
  id: string;
  number: string;
  acceptedAt: string;
  expiresAt: string;
  /** Знає лише пристрій автора: без нього запитом не керують і відгуків не бачать. */
  secret: string;
};
export type HelpState = 'open' | 'done' | 'withdrawn' | 'expired';
export type ResponseState = 'sent' | 'agreed' | 'declined';
export type ResponseInput = { message: string; contact: string };
export type ResponseReceipt = { id: string; number: string; acceptedAt: string; secret: string };
/** Відгук, як його бачить автор запиту. Після закриття контакт і текст порожні. */
export type HelpResponse = {
  id: string;
  number: string;
  message: string;
  contact: string;
  createdAt: string;
  state: ResponseState;
};
export type MyHelp = {
  id: string;
  number: string;
  state: HelpState;
  acceptedAt: string;
  expiresAt: string | null;
  responses: HelpResponse[];
};
/** Власний відгук, як його бачить той, хто відгукнувся. */
export type MyResponse = {
  id: string;
  number: string;
  acceptedAt: string;
  state: ResponseState;
  requestState: HelpState;
  seeded: boolean;
};
/** Квитанція дії автора. Відгуків у ній немає: сервер зберігає тіло відповіді для повторів, а контакти мають стиратися. */
export type HelpActionReceipt = {
  id: string;
  number: string;
  acceptedAt: string;
  state: HelpState;
};
export type HelpAction =
  | { secret: string; state: 'done' | 'withdrawn' }
  | { secret: string; response: string; decision: 'agreed' | 'declined' };
export type AttachmentReceipt = {
  appealId: string;
  attachmentId: string;
  bytes: number;
  acceptedAt: string;
};

export type Bootstrap = Provenance & {
  queues: string[];
  outage: OutageSchedule | null;
  points: Partial<Point>[];
  help: HelpRequest[];
};

export type ApiError = {
  error: string;
  message: string;
  fields?: Record<string, string>;
  current?: AppealStatus;
};
