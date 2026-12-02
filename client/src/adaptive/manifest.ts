import { TIMELINESS } from './config.ts';
import { SIZES } from './sizes.generated.ts';
import type { ModeId, Operation, OperationId, Resource, ResourceType } from './types.ts';

/** Маніфест ресурсів. `sizeBytes` заповнює `npm run manifest:sizes` за реальною збіркою (brotli). */
const R = (
  id: string,
  type: ResourceType,
  priority: number,
  o: { mandatory?: boolean; dependsOn?: string[]; energyCost?: number } = {},
): Resource => ({
  id,
  type,
  priority,
  sizeBytes: SIZES[id]?.bytes ?? 0,
  url: SIZES[id]?.url,
  mandatory: o.mandatory ?? false,
  dependsOn: o.dependsOn,
  energyCost: o.energyCost ?? 0,
});

const page = (id: string) => R(id, 'js', 2, { mandatory: true, dependsOn: ['core-js'] });

export const RESOURCES: Record<string, Resource> = Object.fromEntries(
  [
    R('shell-html', 'html', 0, { mandatory: true }),
    R('core-css', 'css', 1, { mandatory: true, dependsOn: ['shell-html'] }),
    R('core-js', 'js', 1, { mandatory: true, dependsOn: ['shell-html'], energyCost: 0.05 }),
    page('page-home'),
    page('page-outage'),
    page('page-points'),
    page('page-medical'),
    page('page-help'),
    page('page-appeal'),
    page('page-status'),
    page('page-reference'),
    // Другорядні ресурси: у полегшених режимах не завантажуються взагалі.
    R('full-css', 'css', 5, { dependsOn: ['core-css'], energyCost: 0.12 }),
    R('font', 'font', 7, { dependsOn: ['full-css'], energyCost: 0.04 }),
    R('home-extras', 'js', 6, { dependsOn: ['core-js'], energyCost: 0.15 }),
    R('day-scale', 'js', 5, { dependsOn: ['core-js'], energyCost: 0.2 }),
    R('form-extras', 'js', 6, { dependsOn: ['core-js'], energyCost: 0.12 }),
    R('reference-extras', 'js', 6, { dependsOn: ['core-js'], energyCost: 0.1 }),
    R('map-js', 'js', 8, { dependsOn: ['core-js'], energyCost: 0.4 }),
    R('map-css', 'css', 8, { dependsOn: ['core-css'], energyCost: 0.02 }),
    R('photos', 'img', 9, { dependsOn: ['core-js'], energyCost: 0.25 }),
  ].map((r) => [r.id, r]),
);

const SHELL = ['shell-html', 'core-css', 'core-js'];
const DECOR = ['full-css', 'font'];

/** До кожної операції додається спільна функція «оперативність», що залежить лише від режиму. */
const op = (o: Operation): Operation => ({
  ...o,
  functions: [
    ...o.functions,
    {
      id: 'timely',
      title: 'Оперативність оновлень',
      weight: 2.5,
      critical: false,
      needs: [],
      byMode: TIMELINESS,
    },
  ],
});
const KB = 1024;

export const OPERATIONS: Record<OperationId, Operation> = {
  'appeal-submit': op({
    id: 'appeal-submit',
    title: 'Подання звернення (сценарій А)',
    resources: [...SHELL, 'page-appeal', ...DECOR, 'form-extras'],
    apiRequests: [{ id: 'submit', fullBytes: 900, liteBytes: 900, mandatory: true }],
    functions: [
      { id: 'form', title: 'Заповнення форми', weight: 4, critical: true, needs: ['page-appeal'] },
      {
        id: 'blocks',
        title: '7 обов’язкових блоків',
        weight: 4,
        critical: true,
        needs: ['page-appeal'],
      },
      {
        id: 'local',
        title: 'Локальна чернетка',
        weight: 2,
        critical: true,
        needs: ['page-appeal'],
      },
      {
        id: 'confirm',
        title: 'Підтвердження сервера',
        weight: 4,
        critical: true,
        needs: ['page-appeal'],
        online: true,
      },
      {
        id: 'hints',
        title: 'Ілюстровані підказки',
        weight: 2.2,
        critical: false,
        needs: ['form-extras'],
      },
      {
        id: 'decor',
        title: 'Повне оформлення',
        weight: 0.8,
        critical: false,
        needs: ['full-css', 'font'],
      },
    ],
    tMaxMs: 6000,
    needsServerConfirmation: true,
    budgetBytes: 240 * KB,
    budgetEnergy: 2.2,
    minSuccess: 0.35,
  }),
  'appeal-status': op({
    id: 'appeal-status',
    title: 'Перевірка стану звернення (сценарій Б)',
    resources: [...SHELL, 'page-status', ...DECOR],
    apiRequests: [{ id: 'status', fullBytes: 700, liteBytes: 700, mandatory: true, polled: true }],
    functions: [
      {
        id: 'last',
        title: 'Останній підтверджений статус',
        weight: 4,
        critical: true,
        needs: ['page-status'],
      },
      {
        id: 'fresh',
        title: 'Оновлення статусу',
        weight: 3,
        critical: true,
        needs: ['page-status'],
        online: true,
      },
      {
        id: 'decor',
        title: 'Повне оформлення',
        weight: 1,
        critical: false,
        needs: ['full-css', 'font'],
      },
    ],
    tMaxMs: 6000,
    needsServerConfirmation: false,
    budgetBytes: 220 * KB,
    budgetEnergy: 2.2,
    minSuccess: 0.35,
  }),
  reference: op({
    id: 'reference',
    title: 'Довідка (сценарій В)',
    resources: [...SHELL, 'page-reference', ...DECOR, 'reference-extras'],
    apiRequests: [],
    functions: [
      {
        id: 'text',
        title: 'Інструкції та контакти',
        weight: 5,
        critical: true,
        needs: ['page-reference'],
      },
      { id: 'art', title: 'Ілюстрації', weight: 1.5, critical: false, needs: ['reference-extras'] },
      {
        id: 'decor',
        title: 'Повне оформлення',
        weight: 0.8,
        critical: false,
        needs: ['full-css', 'font'],
      },
    ],
    tMaxMs: 6000,
    needsServerConfirmation: false,
    budgetBytes: 240 * KB,
    budgetEnergy: 2.2,
    minSuccess: 0.2,
  }),
  outage: op({
    id: 'outage',
    title: 'Графік відключень за адресою',
    resources: [...SHELL, 'page-outage', ...DECOR, 'day-scale'],
    apiRequests: [
      { id: 'outages', fullBytes: 1100, liteBytes: 700, mandatory: true, polled: true },
    ],
    functions: [
      {
        id: 'list',
        title: 'Інтервали відключень',
        weight: 5,
        critical: true,
        needs: ['page-outage'],
      },
      {
        id: 'next',
        title: 'Наступне відключення',
        weight: 3,
        critical: true,
        needs: ['page-outage'],
      },
      { id: 'scale', title: 'Шкала доби', weight: 2, critical: false, needs: ['day-scale'] },
      {
        id: 'decor',
        title: 'Повне оформлення',
        weight: 0.8,
        critical: false,
        needs: ['full-css', 'font'],
      },
    ],
    tMaxMs: 6000,
    needsServerConfirmation: false,
    budgetBytes: 240 * KB,
    budgetEnergy: 2.6,
    minSuccess: 0.35,
  }),
  home: op({
    id: 'home',
    title: 'Зведення на головній',
    resources: [...SHELL, 'page-home', ...DECOR, 'home-extras', 'map-js', 'map-css'],
    apiRequests: [
      { id: 'bootstrap', fullBytes: 1300, liteBytes: 1300, mandatory: true, polled: true },
      // Довідник один для всіх режимів: перший раз цілком, далі 304.
      { id: 'directory', fullBytes: 5600, liteBytes: 5600, mandatory: false },
    ],
    functions: [
      {
        id: 'summary',
        title: 'Світло, пункти, запити',
        weight: 5,
        critical: true,
        needs: ['page-home'],
      },
      {
        id: 'art',
        title: 'Смуга доби',
        weight: 1,
        critical: false,
        needs: ['home-extras'],
      },
      { id: 'map', title: 'Мапа пунктів поруч', weight: 1.5, critical: false, needs: ['map-js', 'map-css'] },
      {
        id: 'decor',
        title: 'Повне оформлення',
        weight: 0.8,
        critical: false,
        needs: ['full-css', 'font'],
      },
    ],
    tMaxMs: 8000,
    needsServerConfirmation: false,
    budgetBytes: 300 * KB,
    budgetEnergy: 3,
    minSuccess: 0.3,
  }),
  points: op({
    id: 'points',
    title: 'Пошук пунктів',
    resources: [...SHELL, 'page-points', ...DECOR, 'map-js', 'map-css'],
    apiRequests: [{ id: 'points', fullBytes: 5600, liteBytes: 5600, mandatory: true }],
    functions: [
      {
        id: 'list',
        title: 'Список за відстанню',
        weight: 5,
        critical: true,
        needs: ['page-points'],
      },
      { id: 'map', title: 'Мапа', weight: 2.5, critical: false, needs: ['map-js', 'map-css'] },
      {
        id: 'decor',
        title: 'Повне оформлення',
        weight: 0.8,
        critical: false,
        needs: ['full-css', 'font'],
      },
    ],
    tMaxMs: 8000,
    needsServerConfirmation: false,
    budgetBytes: 300 * KB,
    budgetEnergy: 3,
    minSuccess: 0.3,
  }),
  medical: op({
    id: 'medical',
    title: 'Медичні точки',
    resources: [...SHELL, 'page-medical', ...DECOR, 'map-js', 'map-css'],
    apiRequests: [{ id: 'points', fullBytes: 3800, liteBytes: 3800, mandatory: true }],
    functions: [
      { id: 'list', title: 'Список і телефони', weight: 5, critical: true, needs: ['page-medical'] },
      { id: 'map', title: 'Мапа', weight: 2, critical: false, needs: ['map-js', 'map-css'] },
      {
        id: 'decor',
        title: 'Повне оформлення',
        weight: 0.8,
        critical: false,
        needs: ['full-css', 'font'],
      },
    ],
    tMaxMs: 8000,
    needsServerConfirmation: false,
    budgetBytes: 300 * KB,
    budgetEnergy: 3,
    minSuccess: 0.3,
  }),
  help: op({
    id: 'help',
    title: 'Запити на допомогу',
    resources: [...SHELL, 'page-help', ...DECOR, 'photos', 'map-js', 'map-css'],
    apiRequests: [{ id: 'help', fullBytes: 3000, liteBytes: 3000, mandatory: true }],
    functions: [
      { id: 'list', title: 'Перелік запитів', weight: 5, critical: true, needs: ['page-help'] },
      { id: 'create', title: 'Створення запиту й відгук', weight: 3, critical: true, needs: ['page-help'] },
      { id: 'photos', title: 'Фото', weight: 1.5, critical: false, needs: ['photos'] },
      { id: 'map', title: 'Мапа', weight: 1, critical: false, needs: ['map-js', 'map-css'] },
      {
        id: 'decor',
        title: 'Повне оформлення',
        weight: 0.8,
        critical: false,
        needs: ['full-css', 'font'],
      },
    ],
    tMaxMs: 8000,
    needsServerConfirmation: true,
    budgetBytes: 480 * KB,
    budgetEnergy: 2.6,
    minSuccess: 0.3,
  }),
};

export const operationResources = (op: Operation): Resource[] =>
  op.resources.map((id) => {
    const r = RESOURCES[id];
    if (!r) throw new Error(`Невідомий ресурс ${id}`);
    return r;
  });

/** Чи отримує режим скорочену версію API-відповіді. */
export const usesLiteApi = (mode: ModeId) => mode !== 'full';
