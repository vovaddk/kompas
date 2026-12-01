import type { Factor, ModeId, SyncPolicy, Weights } from './types.ts';

/**
 * Усі числові параметри методу в одному місці.
 * Значення, яких робота не задає явно, позначені «припущення прототипу»
 * і винесені в docs/ASSUMPTIONS.md.
 */
export const CONFIG = {
  /** αᵢ, формула (7); Σα = 1. */
  alpha: { B: 0.3, L: 0.25, P: 0.25, D: 0.1, N: 0.1 } satisfies Record<Factor, number>,
  /** Межі нормування zᵢ: good → 0, bad → 1 (припущення прототипу). */
  norm: {
    B: { good: 5, bad: 0.3 },
    L: { good: 80, bad: 700 },
    P: { good: 0, bad: 0.2 },
    D: { good: 300, bad: 3000 },
    N: { good: 20, bad: 120 },
  } satisfies Record<Factor, { good: number; bad: number }>,

  /** λ, формула (8). */
  lambda: 0.4,

  /** Базові ваги a₀ до нормування, формули (20)–(22). */
  base: { T: 0.28, D: 0.07, E: 0.06, R: 0.16, F: 0.415, S: 0.015 } satisfies Weights,
  kappaE: 0.7,
  kappaD: 0.8,
  kappaR: 0.4,
  /** b_кр */
  criticalBattery: 0.15,
  /** Доважок до aE, якщо заряд невідомий, а користувач сам обрав економію. Заряд при цьому не вигадується. */
  economyProfileBoost: 0.5,

  /** δ, τ_мін і пороги входу/виходу полегшеного режиму, п. 2.4.5. */
  delta: 0.005,
  minDwellMs: 15_000,
  /** Найменше покриття факторів (Σα відомих), за якого дозволено підвищення до повного режиму. */
  minCoverage: 0.5,
  enterLite: 0.4,
  exitLite: 0.28,

  /** Експоненційне згладжування B і L. */
  ewma: 0.35,
  /** Ковзне вікно для P, D, N. */
  windowMs: 120_000,
  /** Мінімум звернень, щоб P перестало бути «невідомим». */
  minSamplesP: 3,
  /** Мінімальний обсяг, за яким оцінюється B. */
  minBandwidthBytes: 3000,
  /** Через скільки часу вимір вважається застарілим. */
  staleMs: 180_000,

  /**
   * Планові припущення, якщо B або L ще не виміряні. Використовуються лише в оцінці T(u),
   * у x(t) не потрапляють, а в діагностиці позначаються як «припущення».
   */
  planning: { B: 1, L: 300, H: 0.5, P: 0.1 },

  /** Час сервера T_сер, мс. */
  serverMs: 40,
  /** T_кл = clientBaseMs(m) / (0,5 + H) + обсяг JS × parseMsPerKb. */
  clientBaseMs: { full: 260, lite: 90, economy: 80, combined: 70, offline: 60 } satisfies Record<
    ModeId,
    number
  >,
  parseMsPerKb: 0.9,

  /** E₀(m) та вартість одного API-запиту у відносних одиницях (проксі, не джоулі). */
  energyBase: { full: 1, lite: 0.6, economy: 0.25, combined: 0.22, offline: 0.15 } satisfies Record<
    ModeId,
    number
  >,
  energyPerRequest: 0.06,
  /** Фонові оновлення за 10 хвилин у кожному режимі. */
  pollsPer10Min: { full: 10, lite: 4, economy: 2, combined: 1, offline: 0 } satisfies Record<
    ModeId,
    number
  >,

  /** Консервативна оцінка успіху за малої вибірки (п. 2.4.3). */
  success: { priorStrength: 8, z: 1, minSamples: 10 },
  /** Скільки спроб дає операції політика синхронізації s. */
  attempts: { immediate: 2, batched: 3, deferred: 4, none: 1 } satisfies Record<SyncPolicy, number>,

  /** Кандидат на перемикання: 1 — інший режим, 0,5 — інший склад ресурсів того ж режиму. */
  switchCost: { mode: 1, variant: 0.5 },

  /** Цикл керування: найрідше раз на intervalMs, не частіше ніж раз на minGapMs. */
  loop: { intervalMs: 60_000, minGapMs: 1_500, pingAfterUncertainMs: 90_000 },
} as const;

/** Iᵢ(u) для функції «оперативність»: частота оновлень і негайність передавання. */
export const TIMELINESS: Record<ModeId, number> = {
  full: 1,
  lite: 0.8,
  economy: 0.5,
  combined: 0.3,
  offline: 0,
};

/** Період опитування за режимами, мс. null — лише за запитом. */
export const POLL_MS: Record<ModeId, number | null> = {
  full: 60_000,
  lite: 150_000,
  economy: 300_000,
  combined: 600_000,
  offline: null,
};

/** TTL довідкових даних, формула (24). */
export const TTL_MS = {
  outages: 15 * 60_000,
  bootstrap: 15 * 60_000,
  help: 30 * 60_000,
  points: 24 * 3_600_000,
  addresses: 24 * 3_600_000,
} as const;

export const MODE_LABEL: Record<ModeId, string> = {
  full: 'Повний',
  lite: 'Полегшений',
  economy: 'Енергоощадний',
  combined: 'Комбінований',
  offline: 'Офлайн',
};
