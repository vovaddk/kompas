/** Типи адаптивного методу. Файл не має залежностей від DOM. */

export type Confidence = 'none' | 'low' | 'medium' | 'high';
/** Вимірювання: `value === null` означає «невідомо», а не нуль. */
export type Measured<T> = { value: T | null; confidence: Confidence };

export const unknown = <T>(): Measured<T> => ({ value: null, confidence: 'none' });
export const known = <T>(value: T, confidence: Confidence = 'high'): Measured<T> => ({
  value,
  confidence,
});

/** Вектор стану x(t) = [B, L, P, D, N, b, H, C], формула (6). */
export type StateVector = {
  /** B — пропускна здатність, Мбіт/с. */
  B: Measured<number>;
  /** L — затримка, мс. */
  L: Measured<number>;
  /** P — частка невдалих API-звернень у ковзному вікні, 0…1. */
  P: Measured<number>;
  /** D — обсяг отриманих даних за ковзне вікно, КБ. */
  D: Measured<number>;
  /** N — кількість мережевих запитів за ковзне вікно. */
  N: Measured<number>;
  /** b — заряд батареї, 0…1. */
  b: Measured<number>;
  /** H — відносна потужність пристрою, 0…1 (1 — потужний). */
  H: Measured<number>;
  /** C — доступність серверної функції за результатом реального запиту. */
  C: Measured<boolean>;
};

export type Factor = 'B' | 'L' | 'P' | 'D' | 'N';

export type ResourceType = 'html' | 'css' | 'js' | 'img' | 'font' | 'data';

/** rᵢ = (dᵢ, τᵢ, pᵢ, mᵢ, cᵢ(t)), п. 2.3. cᵢ(t) надходить окремо, бо змінюється в часі. */
export type Resource = {
  id: string;
  sizeBytes: number;
  type: ResourceType;
  priority: number;
  mandatory: boolean;
  dependsOn?: string[];
  energyCost?: number;
  /** Шлях у збірці або API: за ним перевіряється наявність у Cache API. */
  url?: string;
};

export type OperationFunction = {
  id: string;
  title: string;
  /** ρᵢ */
  weight: number;
  critical: boolean;
  needs: string[];
  /** Функція неможлива без відповіді сервера. */
  online?: boolean;
  /** Якщо функція залежить від режиму m, а не від ресурсів: ступінь її збереження Iᵢ(u) ∈ [0; 1]. */
  byMode?: Record<ModeId, number>;
};

/** oⱼ = (ℛⱼ, 𝒬ⱼ, ℱⱼ, Tⱼ,max, aⱼ) разом із бюджетами саме цієї операції (формула 16). */
export type Operation = {
  id: OperationId;
  title: string;
  resources: string[];
  /** 𝒬ⱼ: запити до API в критичному шляху. */
  apiRequests: {
    id: string;
    fullBytes: number;
    liteBytes: number;
    mandatory: boolean;
    polled?: boolean;
  }[];
  functions: OperationFunction[];
  tMaxMs: number;
  /** aⱼ: чи потрібне серверне підтвердження. */
  needsServerConfirmation: boolean;
  budgetBytes: number;
  budgetEnergy: number;
  minSuccess: number;
};

export type OperationId =
  | 'home'
  | 'outage'
  | 'points'
  | 'medical'
  | 'help'
  | 'appeal-submit'
  | 'appeal-status'
  | 'reference';

export type ModeId = 'full' | 'lite' | 'economy' | 'combined' | 'offline';
export type CachePolicy = 'network-first' | 'swr' | 'cache-first';
export type SyncPolicy = 'immediate' | 'batched' | 'deferred' | 'none';
export type PriorityPolicy = 'standard' | 'critical-first';

/** u = [m, v, k, π, s], формули (9)–(11). */
export type Candidate = {
  id: string;
  mode: ModeId;
  /** v: 1 для ввімкнених ресурсів операції. */
  v: Record<string, 0 | 1>;
  cache: CachePolicy;
  priority: PriorityPolicy;
  sync: SyncPolicy;
};

export type Weights = { T: number; D: number; E: number; R: number; F: number; S: number };

export type Scores = {
  /** Нормовані T̃, D̃, Ẽ та ризик R, функціональність F, вартість перемикання. */
  T: number;
  D: number;
  E: number;
  R: number;
  F: number;
  switchCost: number;
};

export type Evaluation = {
  candidate: Candidate;
  bytes: number;
  criticalBytes: number;
  timeMs: number;
  energy: number;
  risk: number;
  F: number;
  Fcrit: number;
  scores: Scores;
  J: number;
  feasible: boolean;
  /** Порушені обмеження зрозумілою мовою. */
  reasons: string[];
  /** Чи використано планові припущення замість вимірів B або L. */
  assumed: boolean;
};

export type UserProfile = 'auto' | 'economy' | 'performance';
export type ModeChoice = 'auto' | Exclude<ModeId, 'combined' | 'offline'>;
