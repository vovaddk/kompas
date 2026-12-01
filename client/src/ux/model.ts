import type { ConfigId } from '../core/params.ts';

/** Чиста модель UX-експерименту: контрбалансування, завдання, SUS. */
export const CONFIG_ORDER: readonly ConfigId[] = ['full', 'lite-cache', 'adaptive'];

/** Латинський квадрат 3×3: кожна конфігурація стоїть на кожній позиції рівно в одному рядку. */
export const LATIN: readonly (readonly ConfigId[])[] = [0, 1, 2].map((r) =>
  [0, 1, 2].map((c) => CONFIG_ORDER[(r + c) % 3]!),
);

/** Код учасника анонімний: літера й номер, наприклад P07. Номер визначає рядок квадрата. */
export const CODE = /^[A-Za-zА-ЯІЇЄҐа-яіїєґ]{1,3}\d{1,4}$/;
export function orderFor(code: string): readonly ConfigId[] {
  const n = Number(code.replace(/\D/g, ''));
  return LATIN[(Math.max(1, n) - 1) % 3]!;
}

export type TaskKind = 'appeal' | 'point' | 'outage';
export type Task = { kind: TaskKind; text: string; start: string };
/** Паралельні варіанти завдань: у кожній конфігурації інший зміст тієї самої складності. */
const VARIANTS: Record<TaskKind, [string, string, string]> = {
  appeal: [
    'Подайте звернення: у будинку на вул. Калиновій, 12 у Львові другу добу немає опалення. Контакт: p@demo.test.',
    'Подайте звернення: на вул. Вербовій, 5 у Стрию від учора немає води. Контакт: p@demo.test.',
    'Подайте звернення: на вул. Зоряній, 20 у Самборі після вітру обірвано дріт біля зупинки. Контакт: p@demo.test.',
  ],
  point: [
    'Оберіть адресу у Львові та знайдіть найближчий пункт незламності. Запам’ятайте його назву.',
    'Оберіть адресу у Дрогобичі та знайдіть найближчий пункт незламності. Запам’ятайте його назву.',
    'Оберіть адресу у Стрию та знайдіть найближчий пункт незламності. Запам’ятайте його назву.',
  ],
  outage: [
    'З’ясуйте, о котрій починається наступне відключення для черги 2.1.',
    'З’ясуйте, о котрій починається наступне відключення для черги 4.2.',
    'З’ясуйте, о котрій починається наступне відключення для черги 5.1.',
  ],
};
export const POINT_CITY = ['Львів', 'Дрогобич', 'Стрий'] as const;
export const OUTAGE_QUEUE = ['2.1', '4.2', '5.1'] as const;
const START: Record<TaskKind, string> = { appeal: '/', point: '/', outage: '/' };
export const TASK_ORDER: readonly TaskKind[] = ['appeal', 'point', 'outage'];
export const tasksFor = (position: number): Task[] =>
  TASK_ORDER.map((kind) => ({ kind, text: VARIANTS[kind][position % 3]!, start: START[kind] }));

export const SUS_ITEMS: readonly string[] = [
  'Думаю, що я хотів(-ла) б часто користуватися цим сервісом.',
  'Сервіс здався мені невиправдано складним.',
  'Сервісом було легко користуватися.',
  'Думаю, що мені знадобилася б допомога фахівця, щоб користуватися цим сервісом.',
  'Різні функції сервісу добре поєднані між собою.',
  'У сервісі забагато непослідовного.',
  'Гадаю, більшість людей дуже швидко навчиться користуватися цим сервісом.',
  'Користуватися сервісом було дуже незручно.',
  'Я впевнено почувався(-лася), користуючись сервісом.',
  'Мені довелося багато чого навчитися, перш ніж почати користуватися сервісом.',
];

/** SUS: непарні — (бал − 1), парні — (5 − бал), сума × 2,5. Результат 0…100. */
export function susScore(answers: readonly number[]): number {
  if (answers.length !== 10 || answers.some((a) => !Number.isInteger(a) || a < 1 || a > 5))
    throw new Error('SUS потребує десяти відповідей від 1 до 5');
  return answers.reduce((s, a, i) => s + (i % 2 === 0 ? a - 1 : 5 - a), 0) * 2.5;
}

export type TaskResult = {
  participant: string;
  position: number;
  config: ConfigId;
  task: TaskKind;
  durationMs: number;
  completed: boolean;
  validationErrors: number;
  answer: string;
  correct: boolean | null;
  /** Контрольне запитання «чи прийнято звернення сервером?» — лише для завдання appeal. */
  statusAnswer: string;
  statusTruth: string;
  statusCorrect: boolean | null;
  startedAt: string;
};
export type SusResult = { participant: string; position: number; config: ConfigId; score: number } & Record<`q${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10}`, number>;

export type Session = {
  participant: string;
  order: readonly ConfigId[];
  position: number;
  step: number; // 0..2 — завдання, 3 — SUS
  running: { startedAt: number; errors: number; accepted: boolean; saved: boolean } | null;
  tasks: TaskResult[];
  sus: SusResult[];
  done: boolean;
};
export const newSession = (participant: string): Session => ({
  participant,
  order: orderFor(participant),
  position: 0,
  step: 0,
  running: null,
  tasks: [],
  sus: [],
  done: false,
});

/** Перехід після завершення завдання або опитувальника. */
export function advance(s: Session): Session {
  if (s.step < 3) return { ...s, step: s.step + 1, running: null };
  const position = s.position + 1;
  return position >= s.order.length ? { ...s, done: true, running: null } : { ...s, position, step: 0, running: null };
}
