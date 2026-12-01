import type { Net } from './net.ts';

export type ScenarioId = 'A' | 'B' | 'V' | 'G' | 'D' | 'E';
export type Scenario = {
  id: ScenarioId;
  /** Літера сценарію в роботі. */
  letter: string;
  title: string;
  net: Net;
  /** q: частка помилок API. */
  failRate: number;
  offlineStart: number;
  economy: boolean;
  alwaysOffline: boolean;
};
const s = (
  id: ScenarioId,
  letter: string,
  title: string,
  downMbps: number,
  latencyMs: number,
  failRate: number,
  o: Partial<Scenario> = {},
): Scenario => ({
  id,
  letter,
  title,
  net: { downMbps, latencyMs },
  failRate,
  offlineStart: 0,
  economy: false,
  alwaysOffline: false,
  ...o,
});

export const SCENARIOS: Scenario[] = [
  s('A', 'А', 'Стабільний', 8, 80, 0.004),
  s('B', 'Б', 'Обмежений', 1.2, 230, 0.02),
  s('V', 'В', 'Деградований', 0.4, 580, 0.055),
  s('G', 'Г', 'Переривчастий', 0.85, 400, 0.075, { offlineStart: 0.32 }),
  s('D', 'Д', 'Малий заряд', 0.65, 420, 0.05, { economy: true }),
  s('E', 'Е', 'Офлайн', 0, 0, 0, { alwaysOffline: true }),
];
export const CONFIGS = ['full', 'lite-cache', 'adaptive'] as const;
export type ConfigId = (typeof CONFIGS)[number];
/** Вікно спостереження від початку спроби. */
export const WINDOW_MS = 40_000;
export const TIMEOUT_MS = 25_000;
/** 10 хвилин спостереження графіка стискаються у 10 с. */
export const TIMESCALE = 60;
