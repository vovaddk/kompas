import { CONFIG } from './config.ts';
import { buildCandidates } from './candidates.ts';
import { degradationIndex, forecast } from './degradation.ts';
import { evaluate } from './evaluate.ts';
import { decideSwitch } from './hysteresis.ts';
import { OPERATIONS } from './manifest.ts';
import { argmin, select } from './optimize.ts';
import type { SuccessTable } from './success.ts';
import { adaptWeights } from './weights.ts';
import type {
  Candidate,
  Evaluation,
  ModeChoice,
  OperationId,
  StateVector,
  UserProfile,
  Weights,
} from './types.ts';

/**
 * Один крок циклу керування як чиста функція:
 * стан → G → Ĝ → ваги → оцінки → u* → гістерезис → рішення.
 */
export type ControllerState = {
  Ghat: number | null;
  current: Candidate | null;
  /** Операція, для якої обрано current. */
  operation: OperationId | null;
  lastSwitchAt: number;
};

export type StepInput = {
  now: number;
  op: OperationId;
  x: StateVector;
  cached: Readonly<Record<string, number>>;
  stats: SuccessTable;
  profile: UserProfile;
  choice: ModeChoice;
  /** Заміщення ваг із пісочниці. */
  weightsOverride?: Weights;
  /** Якщо false, Ĝ лише читається: зміна сторінки не є новим спостереженням. */
  observe?: boolean;
};

export type StepResult = {
  state: ControllerState;
  G: number | null;
  Ghat: number | null;
  coverage: number;
  weights: Weights;
  evaluations: Evaluation[];
  optimum: Evaluation;
  applied: Evaluation;
  switched: boolean;
  why: string;
  /** Ручний вибір не застосовано, бо він порушив би критичні обмеження. */
  choiceRejected: string | null;
};

export const initialController = (): ControllerState => ({
  Ghat: null,
  current: null,
  operation: null,
  lastSwitchAt: 0,
});

export function step(prev: ControllerState, i: StepInput): StepResult {
  const op = OPERATIONS[i.op];
  const { G, coverage } = degradationIndex(i.x);
  const Ghat = i.observe === false ? prev.Ghat : forecast(G, prev.Ghat);
  const weights = i.weightsOverride ?? adaptWeights(Ghat, i.x.b.value, i.profile);

  const candidates = buildCandidates(op);
  // Після переходу на іншу сторінку «поточний» кандидат — той самий режим у складі нової операції.
  const current = prev.current
    ? (candidates.find((c) => c.id === prev.current!.id) ??
      candidates.find((c) => c.mode === prev.current!.mode) ??
      null)
    : null;
  const ctx = { op, x: i.x, G: Ghat, cached: i.cached, stats: i.stats, weights, current };
  const evaluations = candidates.map((c) => evaluate(c, ctx));

  let selection = select(evaluations, i.x.C.value, current);
  // Примусовий поріг: за прогнозу Ĝ ≥ порога входу повний режим не обирається, навіть якщо J у нього менший.
  // Якщо жоден легший режим не допустимий, лишається звичайний вибір: краще повний, ніж офлайн без потреби.
  let forced = false;
  if (i.choice === 'auto' && selection.kind === 'online' && selection.chosen.candidate.mode === 'full' && Ghat !== null && Ghat >= CONFIG.enterLite) {
    const lighter = argmin(evaluations.filter((e) => e.candidate.mode !== 'full'), current?.id ?? null);
    if (lighter) {
      selection = { kind: 'online', chosen: lighter };
      forced = true;
    }
  }
  let choiceRejected: string | null = null;
  let manual = false;

  // Ручний вибір має пріоритет, якщо не порушує критичних обмежень.
  if (i.choice !== 'auto' && selection.kind === 'online') {
    const of = evaluations.filter((e) => e.candidate.mode === i.choice);
    const ok = of.filter((e) => e.Fcrit === 1 && i.x.C.value !== false);
    // Людина обрала режим за описом («Повний: мапа, ілюстрації»), тож беремо його найповніший варіант,
    // а між рівними за функціональністю — дешевший за J.
    const topF = Math.max(...ok.map((e) => e.F));
    const best = argmin(
      ok.filter((e) => e.F >= topF - 1e-9).map((e) => ({ ...e, feasible: true })),
      current?.id ?? null,
    );
    const chosen = best && evaluations.find((e) => e.candidate.id === best.candidate.id);
    if (chosen) {
      selection = { kind: 'online', chosen };
      manual = true;
    } else choiceRejected = of[0]?.reasons.join('; ') ?? 'режим недоступний для цієї операції';
  } else if (i.choice !== 'auto') choiceRejected = 'немає зв’язку із сервером';

  const optimum = selection.chosen;
  const currentEval = current
    ? (evaluations.find((e) => e.candidate.id === current.id) ?? null)
    : null;
  // Поріг діє й тоді, коли легший режим уже кращий за J: вихід не чекає ні δ, ні τ_мін.
  const overThreshold = i.choice === 'auto' && Ghat !== null && Ghat >= CONFIG.enterLite;
  const leaveFull = (forced || overThreshold) && currentEval?.candidate.mode === 'full' && optimum.candidate.mode !== 'full' && optimum.candidate.mode !== 'offline';
  const d =
    manual && currentEval?.candidate.id !== optimum.candidate.id
      ? { switch: true, why: 'ручний вибір користувача' }
      : leaveFull
        ? { switch: true, why: `Ĝ=${Ghat!.toFixed(2)} ≥ ${CONFIG.enterLite}: примусовий вихід із повного режиму` }
        : decideSwitch({
          current: currentEval,
          target: optimum,
          currentFeasible: currentEval?.feasible ?? false,
          sinceSwitchMs: i.now - prev.lastSwitchAt,
          Ghat,
          coverage,
        });
  const applied = d.switch || !currentEval ? optimum : currentEval;
  const changed = prev.current?.id !== applied.candidate.id;
  return {
    state: {
      Ghat,
      current: applied.candidate,
      operation: i.op,
      lastSwitchAt: changed ? i.now : prev.lastSwitchAt,
    },
    G,
    Ghat,
    coverage,
    weights,
    evaluations,
    optimum,
    applied,
    switched: changed,
    why:
      selection.kind === 'offline' && changed
        ? selection.reason === 'api-unavailable'
          ? 'API недоступний: офлайн-сценарій'
          : 'U_доп = ∅: офлайн-сценарій'
        : d.why,
    choiceRejected,
  };
}
