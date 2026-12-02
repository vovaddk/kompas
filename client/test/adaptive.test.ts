import { beforeAll, describe, expect, it } from 'vitest';
import { CONFIG } from '../src/adaptive/config.ts';
import { buildCandidates, violations } from '../src/adaptive/candidates.ts';
import { initialController, step, type StepInput } from '../src/adaptive/controller.ts';
import { degradationIndex, forecast } from '../src/adaptive/degradation.ts';
import { evaluate, functionality, traffic } from '../src/adaptive/evaluate.ts';
import { decideSwitch } from '../src/adaptive/hysteresis.ts';
import { OPERATIONS, operationResources, RESOURCES } from '../src/adaptive/manifest.ts';
import { argmin, objective, select } from '../src/adaptive/optimize.ts';
import { estimateSuccess, priorSuccess, record } from '../src/adaptive/success.ts';
import {
  bandwidthMbps,
  devicePower,
  Telemetry,
  type NetworkSample,
} from '../src/adaptive/telemetry.ts';
import { adaptWeights, normalize } from '../src/adaptive/weights.ts';
import {
  known,
  unknown,
  type Candidate,
  type Evaluation,
  type ModeId,
  type Scores,
  type StateVector,
} from '../src/adaptive/types.ts';

const cand = (mode: ModeId, id: string = mode): Candidate => ({
  id,
  mode,
  v: {},
  cache: 'swr',
  priority: 'standard',
  sync: 'immediate',
});
const ev = (mode: ModeId, J: number, feasible = true, id?: string): Evaluation => ({
  candidate: cand(mode, id),
  bytes: 0,
  criticalBytes: 0,
  timeMs: 0,
  energy: 0,
  risk: 0,
  F: 1,
  Fcrit: 1,
  scores: { T: 0, D: 0, E: 0, R: 0, F: 1, switchCost: 0 },
  J,
  feasible,
  reasons: [],
  assumed: false,
});
const state = (o: Partial<StateVector> = {}): StateVector => ({
  B: known(8),
  L: known(80),
  P: known(0.004),
  D: known(100),
  N: known(8),
  b: unknown(),
  H: known(0.7),
  C: known(true),
  ...o,
});
const input = (o: Partial<StepInput> = {}): StepInput => ({
  now: 100_000,
  op: 'appeal-submit',
  x: state(),
  cached: {},
  stats: {},
  profile: 'auto',
  choice: 'auto',
  ...o,
});

// Фіксовані розміри роблять тести незалежними від поточної збірки.
const SIZES: Record<string, number> = {
  'shell-html': 1500,
  'core-css': 8000,
  'core-js': 26_000,
  'full-css': 2000,
  font: 13_700,
  'form-extras': 6000,
  'home-extras': 5000,
  'day-scale': 3000,
  'map-js': 45_000,
  'map-css': 4000,
  photos: 150_000,
  'reference-extras': 6000,
};
beforeAll(() => {
  for (const id of Object.keys(RESOURCES)) RESOURCES[id]!.sizeBytes = SIZES[id] ?? 6000;
});

describe('п. 2.4.6: числовий приклад із роботи', () => {
  const w = { T: 0.2, D: 0.15, E: 0.35, R: 0.2, F: 0.05, S: 0.05 };
  const s = (T: number, D: number, E: number, R: number, F: number): Scores => ({
    T,
    D,
    E,
    R,
    F,
    switchCost: 0,
  });
  const full = s(0.85, 0.95, 0.9, 0.1, 1);
  const lite = s(0.5, 0.4, 0.45, 0.08, 0.9);
  const economy = s(0.6, 0.3, 0.2, 0.12, 0.8);

  it('J_повн = 0,6475; J_полегш = 0,3385; J_енерг = 0,2690', () => {
    expect(objective(full, w)).toBeCloseTo(0.6475, 10);
    expect(objective(lite, w)).toBeCloseTo(0.3385, 10);
    expect(objective(economy, w)).toBeCloseTo(0.269, 10);
  });

  it('u* = енергоощадний', () => {
    const evals = [
      ev('full', objective(full, w)),
      ev('lite', objective(lite, w)),
      ev('economy', objective(economy, w)),
    ];
    expect(argmin(evals, 'full')?.candidate.mode).toBe('economy');
  });
});

describe('формули (7), (8): деградація і прогноз', () => {
  it('Σα = 1', () => {
    expect(Object.values(CONFIG.alpha).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
  });
  it('G зростає, коли мережа гіршає, і лежить у [0; 1]', () => {
    const good = degradationIndex(state()).G!;
    const bad = degradationIndex(
      state({ B: known(0.1), L: known(2000), P: known(0.9), D: known(1e6), N: known(999) }),
    ).G!;
    expect(good).toBeLessThan(0.05);
    expect(bad).toBe(1);
  });
  it('невідомі фактори не підставляються, а ваги відомих перенормовуються', () => {
    const r = degradationIndex({
      B: unknown(),
      L: known(700),
      P: unknown(),
      D: unknown(),
      N: unknown(),
    });
    expect(r.G).toBe(1);
    expect(r.coverage).toBeCloseTo(CONFIG.alpha.L);
    expect(
      degradationIndex({ B: unknown(), L: unknown(), P: unknown(), D: unknown(), N: unknown() }).G,
    ).toBeNull();
  });
  it('прогноз — експоненційне згладжування', () => {
    expect(forecast(1, 0, 0.4)).toBeCloseTo(0.4);
    expect(forecast(0.5, null)).toBe(0.5);
    expect(forecast(null, 0.3)).toBe(0.3);
  });
});

describe('формули (9)–(11): кандидати', () => {
  it('усі кандидати всіх операцій задовольняють vᵢ ≥ mᵢ та vᵢ ≤ vₕ', () => {
    for (const op of Object.values(OPERATIONS)) {
      const rs = operationResources(op);
      const cs = buildCandidates(op);
      expect(new Set(cs.map((c) => c.mode)).size).toBe(5);
      for (const c of cs) expect(violations(c.v, rs)).toEqual([]);
    }
  });
  it('порушення залежності виявляється', () => {
    const rs = [
      RESOURCES['full-css']!,
      RESOURCES['font']!,
      RESOURCES['core-css']!,
      RESOURCES['shell-html']!,
    ];
    expect(violations({ 'shell-html': 1, 'core-css': 1, font: 1, 'full-css': 0 }, rs)).toHaveLength(
      1,
    );
    expect(violations({ 'shell-html': 1, 'core-css': 0 }, rs)).not.toHaveLength(0);
  });
  it('полегшені режими не містять жодного необов’язкового ресурсу', () => {
    for (const op of Object.values(OPERATIONS))
      for (const c of buildCandidates(op).filter((x) =>
        ['lite', 'economy', 'combined', 'offline'].includes(x.id),
      ))
        for (const r of operationResources(op)) if (!r.mandatory) expect(c.v[r.id]).toBe(0);
  });
});

describe('формули (5), (12)–(15): оцінювання', () => {
  const op = OPERATIONS['appeal-submit'];
  const resources = operationResources(op).map((r) => ({ ...r, sizeBytes: 10_000 }));
  const ctx = (o: object = {}) => ({
    op,
    x: state(),
    G: 0,
    cached: {},
    stats: {},
    weights: adaptWeights(0, null),
    current: null,
    resources,
    ...o,
  });
  const [full, lite] = ['full', 'lite'].map((id) => buildCandidates(op).find((c) => c.id === id)!);

  it('кешовані ресурси не входять до D', () => {
    const cold = traffic(lite!, ctx(), resources);
    const warm = traffic(
      lite!,
      ctx({ cached: Object.fromEntries(resources.map((r) => [r.id, 1])) }),
      resources,
    );
    expect(cold).toBeGreaterThan(40_000);
    expect(warm).toBeLessThan(1000);
  });
  it('повний режим має F = 1, полегшений менше, F_крит однаково 1', () => {
    expect(functionality(full!, ctx())).toMatchObject({ F: 1, Fcrit: 1 });
    expect(functionality(lite!, ctx()).F).toBeLessThan(1);
    expect(functionality(lite!, ctx()).Fcrit).toBe(1);
  });
  it('повільніший канал збільшує T, повний режим чутливіший за полегшений', () => {
    const slow = { x: state({ B: known(0.4), L: known(580) }) };
    const tf = evaluate(full!, ctx(slow)).timeMs;
    const tl = evaluate(lite!, ctx(slow)).timeMs;
    expect(tl).toBeGreaterThan(evaluate(lite!, ctx()).timeMs);
    expect(tf).toBeGreaterThan(tl);
  });
  it('перевищення бюджету операції робить кандидата недопустимим із поясненням', () => {
    const tight = { op: { ...op, budgetBytes: 1000 } };
    const e = evaluate(full!, ctx(tight));
    expect(e.feasible).toBe(false);
    expect(e.reasons.join()).toContain('КБ >');
  });
  it('невідомі B або L: оцінка позначена як припущення', () => {
    expect(evaluate(lite!, ctx({ x: state({ B: unknown() }) })).assumed).toBe(true);
    expect(evaluate(lite!, ctx()).assumed).toBe(false);
  });
});

describe('P̂_усп: консервативна оцінка', () => {
  it('без даних дорівнює апріорній', () => {
    expect(estimateSuccess(undefined, 0.8)).toBeCloseTo(0.8);
  });
  it('за малої вибірки нижча за частоту, за великої наближається до неї', () => {
    expect(estimateSuccess({ ok: 4, fail: 1 }, 0.8)).toBeLessThan(0.8);
    expect(estimateSuccess({ ok: 180, fail: 20 }, 0.5)).toBeGreaterThan(0.87);
  });
  it('більше запитів — менша ймовірність успіху', () => {
    expect(priorSuccess(0.2, 4)).toBeLessThan(priorSuccess(0.2, 1));
  });
  it('лічильники загасають', () => {
    let t = {};
    for (let i = 0; i < 400; i++) t = record(t, 'k', true);
    expect((t as Record<string, { ok: number }>).k!.ok).toBeLessThanOrEqual(200);
  });
});

describe('формули (20)–(22): адаптація ваг', () => {
  it('ваги нормовані', () => {
    for (const [g, b] of [
      [0, 1],
      [1, 0.02],
      [0.5, null],
    ] as const)
      expect(Object.values(adaptWeights(g, b)).reduce((a, x) => a + x, 0)).toBeCloseTo(1, 12);
  });
  it('низький заряд підвищує wE, деградація — wD і wR', () => {
    const base = adaptWeights(0, 1);
    expect(adaptWeights(0, 0.05).E).toBeGreaterThan(base.E);
    expect(adaptWeights(1, 1).D).toBeGreaterThan(base.D);
    expect(adaptWeights(1, 1).R).toBeGreaterThan(base.R);
  });
  it('невідомий заряд не змінює ваг, на відміну від явного профілю', () => {
    expect(adaptWeights(0.3, null)).toEqual(adaptWeights(0.3, 1));
    expect(adaptWeights(0.3, null, 'economy').E).toBeGreaterThan(adaptWeights(0.3, null).E);
  });
  it('нульова сума ваг — помилка', () => {
    expect(() => normalize({ T: 0, D: 0, E: 0, R: 0, F: 0, S: 0 })).toThrow();
  });
});

describe('формула (19): вибір', () => {
  it('за рівних J лишається поточний режим', () => {
    const evals = [ev('full', 0.3), ev('lite', 0.3)];
    expect(argmin(evals, 'lite')?.candidate.mode).toBe('lite');
    expect(argmin(evals, 'full')?.candidate.mode).toBe('full');
  });
  it('порожня U_доп веде в офлайн, а не до найкращого недопустимого', () => {
    const s = select(
      [ev('full', 0.1, false), ev('lite', 0.05, false), ev('offline', 0.9)],
      true,
      null,
    );
    expect(s).toMatchObject({ kind: 'offline', reason: 'empty-feasible-set' });
  });
  it('недоступний API веде в офлайн, навіть якщо є допустимі', () => {
    const s = select([ev('full', 0.1), ev('offline', 0.9)], false, null);
    expect(s).toMatchObject({ kind: 'offline', reason: 'api-unavailable' });
  });
  it('офлайн ніколи не перемагає через argmin', () => {
    expect(argmin([ev('offline', 0), ev('lite', 0.9)], null)?.candidate.mode).toBe('lite');
  });
});

describe('гістерезис, п. 2.4.5', () => {
  const base = {
    current: ev('full', 0.5),
    target: ev('lite', 0.4),
    currentFeasible: true,
    sinceSwitchMs: 60_000,
    Ghat: 0.6,
  };
  it('перемикає, коли виграш перевищує δ і минув τ_мін', () => {
    expect(decideSwitch(base).switch).toBe(true);
  });
  it('не перемикає за малого виграшу', () => {
    expect(decideSwitch({ ...base, target: ev('lite', 0.4999 - CONFIG.delta / 2) }).switch).toBe(
      false,
    );
  });
  it('не перемикає раніше τ_мін', () => {
    expect(decideSwitch({ ...base, sinceSwitchMs: 1000 }).switch).toBe(false);
  });
  it('захисне перемикання не чекає ні δ, ні τ_мін', () => {
    expect(
      decideSwitch({ ...base, target: ev('lite', 0.6), sinceSwitchMs: 0, currentFeasible: false })
        .switch,
    ).toBe(true);
  });
  it('окремі пороги входу й виходу: між ними режим утримується', () => {
    const g = (CONFIG.enterLite + CONFIG.exitLite) / 2;
    expect(decideSwitch({ ...base, Ghat: g }).switch).toBe(false);
    expect(
      decideSwitch({ ...base, current: ev('lite', 0.5), target: ev('full', 0.3), Ghat: g }).switch,
    ).toBe(false);
  });
});

describe('цикл керування', () => {
  it('стабільна мережа → повний; деградована → не повний', () => {
    expect(step(initialController(), input()).applied.candidate.mode).toBe('full');
    const bad = step(
      initialController(),
      input({ x: state({ B: known(0.4), L: known(580), P: known(0.055) }) }),
    );
    expect(bad.applied.candidate.mode).not.toBe('full');
    expect(bad.applied.Fcrit).toBe(1);
  });
  it('малий заряд → енергоощадний або комбінований', () => {
    const r = step(initialController(), input({ x: state({ b: known(0.04) }) }));
    expect(['economy', 'combined']).toContain(r.applied.candidate.mode);
  });
  it('профіль «економія» за невідомого заряду теж веде до економії, заряд лишається невідомим', () => {
    const r = step(
      initialController(),
      input({ profile: 'economy', x: state({ B: known(0.65), L: known(420), P: known(0.05) }) }),
    );
    expect(['economy', 'combined']).toContain(r.applied.candidate.mode);
  });
  it('невідомий заряд: рішення є, і воно збігається з повною батареєю', () => {
    const a = step(initialController(), input({ x: state({ b: unknown() }) }));
    const b = step(initialController(), input({ x: state({ b: known(1) }) }));
    expect(a.applied.candidate.id).toBe(b.applied.candidate.id);
  });
  it('API недоступний → офлайн негайно; API повернувся → вихід негайно', () => {
    const on = step(initialController(), input());
    const off = step(on.state, input({ now: 100_100, x: state({ C: known(false) }) }));
    expect(off.applied.candidate.mode).toBe('offline');
    const back = step(off.state, input({ now: 100_200 }));
    expect(back.applied.candidate.mode).not.toBe('offline');
  });
  it('ручний «Повний» бере найповніший варіант, навіть коли важке дорожче', () => {
    const r = step(initialController(), input({ op: 'home', choice: 'full', x: state({ B: known(0.5), L: known(500) }) }));
    expect(r.applied.candidate.id).toBe('full');
  });
  it('ручний вибір має пріоритет, але не тоді, коли API недоступний', () => {
    expect(step(initialController(), input({ choice: 'economy' })).applied.candidate.mode).toBe(
      'economy',
    );
    const off = step(initialController(), input({ choice: 'full', x: state({ C: known(false) }) }));
    expect(off.applied.candidate.mode).toBe('offline');
    expect(off.choiceRejected).not.toBeNull();
  });
  it('коливання мережі біля порога не спричиняє «тремтіння» режиму', () => {
    let s = initialController();
    let switches = 0;
    for (let i = 0; i < 40; i++) {
      const r = step(
        s,
        input({
          now: 100_000 + i * 5000,
          x: state({ L: known(i % 2 ? 260 : 330), B: known(i % 2 ? 2.2 : 1.6) }),
        }),
      );
      if (i > 0 && r.switched) switches++;
      s = r.state;
    }
    expect(switches).toBeLessThanOrEqual(1);
  });
  it('невідомий стан мережі не ламає вибору', () => {
    const r = step(
      initialController(),
      input({
        x: state({
          B: unknown(),
          L: unknown(),
          P: unknown(),
          D: unknown(),
          N: unknown(),
          C: unknown(),
        }),
      }),
    );
    expect(r.G).toBeNull();
    expect(r.applied.Fcrit).toBe(1);
  });
});

describe('примусовий поріг Ĝ', () => {
  const full = () => buildCandidates(OPERATIONS['appeal-submit']).find((c) => c.id === 'full')!;
  const from = (Ghat: number) => ({ ...initialController(), Ghat, current: full(), lastSwitchAt: 99_000 });
  // Стабільна мережа, тож за J повний перемагає: вийти з нього змушує лише поріг.
  const good = { x: state(), observe: false, now: 100_000 };
  it('Ĝ ≥ порога входу: повний залишаємо одразу, не чекаючи τ_мін', () => {
    const r = step(from(CONFIG.enterLite + 0.01), input(good));
    expect(r.applied.candidate.mode).not.toBe('full');
    expect(r.why).toMatch(/примусовий вихід/);
  });
  it('легший уже кращий за J, але виграш менший за δ: за порогом однаково виходимо', () => {
    const r = step(from(0.6), input({ ...good, x: state({ B: known(0.85), L: known(400), P: known(0.075) }), op: 'appeal-status' }));
    expect(r.applied.candidate.mode).not.toBe('full');
  });
  it('між порогами повний режим утримується', () => {
    const r = step(from((CONFIG.enterLite + CONFIG.exitLite) / 2), input(good));
    expect(r.applied.candidate.mode).toBe('full');
  });
  it('за порогом повний не обирається й на старті', () => {
    const r = step({ ...initialController(), Ghat: 0.9 }, input(good));
    expect(r.applied.candidate.mode).not.toBe('full');
  });
  it('ручний вибір «Повний» має пріоритет над порогом', () => {
    const r = step(from(0.9), input({ ...good, choice: 'full' }));
    expect(r.applied.candidate.mode).toBe('full');
  });
});

describe('телеметрія, формула (6)', () => {
  const s = (o: Partial<NetworkSample>): NetworkSample => ({
    at: 1000,
    bytes: 10_000,
    requestStart: 0,
    responseStart: 100,
    responseEnd: 200,
    latency: true,
    ...o,
  });
  it('паралельні завантаження не занижують B', () => {
    expect(bandwidthMbps([s({})])).toBeCloseTo(0.8);
    expect(bandwidthMbps([s({}), s({})])).toBeCloseTo(1.6);
  });
  it('замалий обсяг не дає оцінки', () => {
    expect(bandwidthMbps([s({ bytes: 300 })])).toBeNull();
  });
  it('на старті все невідоме; H залежить від наявних показників', () => {
    const x = new Telemetry().state(0);
    for (const k of ['B', 'L', 'P', 'D', 'N', 'b', 'H', 'C'] as const)
      expect(x[k].value).toBeNull();
    expect(devicePower({}).value).toBeNull();
    expect(devicePower({ cores: 4 })).toMatchObject({ value: 0.5, confidence: 'low' });
  });
  it('P рахується у ковзному вікні й невідоме за малої вибірки', () => {
    const t = new Telemetry();
    t.addOutcome({ at: 1000, ok: true }, true);
    t.addOutcome({ at: 1001, ok: false }, true);
    expect(t.state(1002).P.value).toBeNull();
    t.addOutcome({ at: 1003, ok: false }, true);
    expect(t.state(1004).P.value).toBeCloseTo(2 / 3);
    expect(t.state(1004 + CONFIG.windowMs + 10).P.value).toBeNull();
  });
  it('C: мережева помилка — недоступно одразу; один 503 — ще доступно', () => {
    const t = new Telemetry();
    t.addOutcome({ at: 1, ok: false }, true);
    expect(t.state(2).C.value).toBe(true);
    t.addOutcome({ at: 3, ok: false }, true);
    expect(t.state(4).C.value).toBe(false);
    t.addOutcome({ at: 5, ok: true }, true);
    expect(t.state(6).C.value).toBe(true);
    t.addOutcome({ at: 7, ok: false }, false);
    expect(t.state(8).C.value).toBe(false);
  });
  it('серверний час віднімається від TTFB', () => {
    const t = new Telemetry();
    t.addSamples([s({ bytes: 0, serverMs: 40 })]);
    expect(t.state(1000).L.value).toBe(60);
  });
  it('підказка браузера використовується лише до власних вимірів', () => {
    const t = new Telemetry();
    t.setHint(10, 50);
    expect(t.state(0).B).toEqual({ value: 10, confidence: 'low' });
    t.addSamples([s({})]);
    expect(t.state(1000).B.value).toBeCloseTo(0.8);
  });
});
