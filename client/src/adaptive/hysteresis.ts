import { CONFIG } from './config.ts';
import type { Evaluation, ModeId } from './types.ts';

export type SwitchDecision = { switch: boolean; why: string };

const LIGHT: readonly ModeId[] = ['lite', 'combined'];

/**
 * Стабілізація перемикань, п. 2.4.5.
 * Перемикаємося, лише якщо J(u_поп) − J(u*) > δ і t − t_пер ≥ τ_мін.
 * Захисне перемикання (поточний режим став недопустимим) виконується негайно.
 */
export function decideSwitch(a: {
  current: Evaluation | null;
  target: Evaluation;
  /** Чи є поточний режим допустимим саме зараз. */
  currentFeasible: boolean;
  sinceSwitchMs: number;
  Ghat: number | null;
  /** Σα відомих факторів; за малого покриття Ĝ надто непевний для підвищення режиму. */
  coverage?: number;
  delta?: number;
  minDwellMs?: number;
}): SwitchDecision {
  const { current, target, Ghat } = a;
  if (!current) return { switch: true, why: 'початковий вибір' };
  if (current.candidate.id === target.candidate.id)
    return { switch: false, why: 'режим не змінився' };
  if (!a.currentFeasible || target.candidate.mode === 'offline')
    return { switch: true, why: 'захисне перемикання: поточний режим став недопустимим' };

  const from = current.candidate.mode;
  const to = target.candidate.mode;
  if (from === 'full' && LIGHT.includes(to) && Ghat !== null && Ghat < CONFIG.enterLite)
    return {
      switch: false,
      why: `Ĝ=${Ghat.toFixed(2)} нижче порога входу в полегшений (${CONFIG.enterLite})`,
    };
  if (LIGHT.includes(from) && to === 'full' && Ghat !== null && Ghat > CONFIG.exitLite)
    return {
      switch: false,
      why: `Ĝ=${Ghat.toFixed(2)} вище порога виходу з полегшеного (${CONFIG.exitLite})`,
    };

  // Підвищувати режим наосліп не можна: спершу потрібне хоча б одне вимірювання мережі.
  if (
    LIGHT.includes(from) &&
    to === 'full' &&
    (Ghat === null || (a.coverage ?? 1) < CONFIG.minCoverage)
  )
    return { switch: false, why: 'стан мережі ще недостатньо відомий' };

  const gain = current.J - target.J;
  const delta = a.delta ?? CONFIG.delta;
  if (!(gain > delta))
    return { switch: false, why: `виграш ΔJ=${gain.toFixed(3)} не перевищує δ=${delta}` };
  const dwell = a.minDwellMs ?? CONFIG.minDwellMs;
  // Вихід з офлайну — відновлення функції, тому не чекає τ_мін.
  if (from !== 'offline' && a.sinceSwitchMs < dwell)
    return {
      switch: false,
      why: `минуло ${Math.round(a.sinceSwitchMs / 1000)} с із τ_мін=${dwell / 1000} с`,
    };
  return { switch: true, why: `ΔJ=${gain.toFixed(3)} > δ` };
}
