import { useEffect, useRef, useState } from 'preact/hooks';
import { buildCandidates } from '../adaptive/candidates.ts';
import { MODE_LABEL, POLL_MS } from '../adaptive/config.ts';
import { degradationIndex } from '../adaptive/degradation.ts';
import { evaluate } from '../adaptive/evaluate.ts';
import { OPERATIONS, operationResources } from '../adaptive/manifest.ts';
import { argmin, objective, select, type Selection } from '../adaptive/optimize.ts';
import type { SuccessTable } from '../adaptive/success.ts';
import { known, type Candidate, type Evaluation, type Operation, type OperationId, type StateVector, type Weights } from '../adaptive/types.ts';
import { adaptWeights } from '../adaptive/weights.ts';
import { announce } from '../core/bus.ts';
import { getStats } from '../core/db.ts';
import { config, timeScale } from '../core/params.ts';
import { applyTest, runtime, setOperation, testX, trigger } from '../core/runtime.ts';
import { settings } from '../core/settings.ts';
import { useStore } from '../core/store.ts';
import { Icon } from '../ui/icons.tsx';
import { Gauge, n, PRESETS } from './Diagnostics.tsx';
import './show.css';

/** Умови кроків беруться з готових сценаріїв пісочниці: власних чисел показ не має. */
type Step = { title: string; about: string; v: (typeof PRESETS)[number][1]; C: boolean };
const preset = (i: number) => PRESETS[i]![1];
const STEPS: Step[] = [
  { title: 'Стабільна мережа', about: 'Сценарій «А» пісочниці.', v: preset(0), C: true },
  { title: 'Обмежена мережа', about: 'Сценарій «Б» пісочниці.', v: preset(1), C: true },
  { title: 'Деградована мережа', about: 'Сценарій «В» пісочниці.', v: preset(2), C: true },
  { title: 'Переривчаста мережа', about: 'Сценарій «Г» пісочниці.', v: preset(3), C: true },
  { title: 'Малий заряд', about: 'Сценарій «Д» пісочниці.', v: preset(4), C: true },
  { title: 'Офлайн', about: 'Показники попереднього кроку, але сервер недоступний.', v: preset(4), C: false },
  { title: 'Відновлення', about: 'Знову умови першого кроку, сервер відповідає.', v: preset(0), C: true },
];
const testFor = (s: Step): Partial<StateVector> => ({ ...testX(s.v), C: known(s.C) });

type Run = { G: number | null; w: Weights; evals: Evaluation[]; sel: Selection };

/** Вибір методу за умов кроку: ті самі функції й той самий холодний старт, що й у пісочниці. */
function run(op: Operation, x: StateVector, stats: SuccessTable, current: Candidate | null): Run {
  const { G } = degradationIndex(x);
  const w = adaptWeights(G, x.b.value);
  const evals = buildCandidates(op).map((c) => evaluate(c, { op, x, G, cached: {}, stats, weights: w, current }));
  return { G, w, evals, sel: select(evals, x.C.value, current) };
}

/** Кроки рахуються ланцюжком: «поточний» режим кроку є вибором попереднього. */
function runAll(op: Operation, base: StateVector, stats: SuccessTable): Run[] {
  const out: Run[] = [];
  for (const s of STEPS) out.push(run(op, { ...base, ...testFor(s) }, stats, out.at(-1)?.sel.chosen.candidate ?? null));
  return out;
}

const kb = (bytes: number) => `${n(bytes / 1024, 1)}\u00a0КБ`;
const name = (e: Evaluation) => `«${MODE_LABEL[e.candidate.mode]}»`;

/** Чим саме переможець кращий за найближчий інший режим, словами. */
const GAIN: Record<keyof Weights, (a: Evaluation, b: Evaluation) => string> = {
  T: (a, b) => `менший час (${n(a.timeMs / 1000, 2)} с замість ${n(b.timeMs / 1000, 2)} с)`,
  D: (a, b) => `менший обсяг (${kb(a.bytes)} замість ${kb(b.bytes)})`,
  E: (a, b) => `менша оцінка енергії (${n(a.energy, 2)} замість ${n(b.energy, 2)})`,
  R: (a, b) => `менший ризик невдачі (${n(a.risk)} замість ${n(b.risk)})`,
  F: (a, b) => `більша функціональність (${n(a.F, 2)} замість ${n(b.F, 2)})`,
  S: () => 'те, що перемикання не потрібне',
};
const ZERO: Weights = { T: 0, D: 0, E: 0, R: 0, F: 0, S: 0 };
/** Внесок однієї складової в J: та сама objective, у якій решту ваг занулено. */
const part = (e: Evaluation, w: Weights, k: keyof Weights) => objective(e.scores, { ...ZERO, [k]: w[k] });

function whyChosen({ evals, sel, w }: Run): string {
  const won = sel.chosen;
  if (sel.kind === 'offline')
    return sel.reason === 'api-unavailable'
      ? `Сервер не відповідає (C = 0), тому онлайн-режими недопустимі й лишається ${name(won)}.`
      : `Жоден онлайн-режим не вклався в обмеження (U_доп = ∅), тому лишається ${name(won)}.`;
  // Кандидат із меншою J, який не пройшов обмежень, пояснює вибір краще за будь-якого суперника.
  const out = evals.filter((e) => !e.feasible && e.candidate.mode !== 'offline' && e.J < won.J).sort((a, b) => a.J - b.J)[0];
  const rejected = out ? `; ${out.candidate.mode === won.candidate.mode ? `варіант ${out.candidate.id}` : name(out)} відкинуто: ${out.reasons.join('; ')}` : '';
  const rival = argmin(evals.filter((e) => e.candidate.mode !== won.candidate.mode), null);
  if (!rival) return `${name(won)} єдиний вклався в обмеження${rejected}.`;
  const best = (Object.keys(GAIN) as (keyof Weights)[])
    .map((k) => ({ k, gain: part(rival, w, k) - part(won, w, k) }))
    .sort((a, b) => b.gain - a.gain)[0]!;
  const reason = best.gain > 0 ? `; найбільше важить ${GAIN[best.k](won, rival)}` : '';
  return `${name(won)} має найменшу J = ${n(won.J, 3)} проти ${n(rival.J, 3)} у режиму ${name(rival)}${reason}${rejected}.`;
}

/** Необов'язкові функції операції та модулі, з яких вони складаються: назви й розміри з маніфесту. */
function modules(op: Operation, v: Candidate['v']) {
  const optional = new Map(operationResources(op).filter((r) => !r.mandatory).map((r) => [r.id, r]));
  return op.functions
    .map((f) => ({ f, rs: f.needs.map((id) => optional.get(id)).filter((r) => r !== undefined) }))
    .filter(({ rs }) => rs.length)
    .map(({ f, rs }) => ({
      id: f.id,
      title: f.title,
      files: rs.map((r) => r.id).join(', '),
      bytes: rs.reduce((s, r) => s + r.sizeBytes, 0),
      on: rs.every((r) => v[r.id] === 1),
    }));
}

/** Показ тримає умови, тому спостереження повторюються: інакше Ĝ наздоганяв би їх кілька хвилин. */
const OBSERVE_MS = 2000;
const SETTLE_RUNS = 6;
let settling: ReturnType<typeof setInterval> | undefined;

function stopSettling() {
  clearInterval(settling);
  settling = undefined;
}
/** Скидає тестові умови й дає циклу кілька справжніх спостережень, щоб тестове Ĝ не лишилося в прогнозі. */
function release() {
  if (!runtime.get().test) return;
  stopSettling();
  applyTest(null);
  let left = SETTLE_RUNS;
  settling = setInterval(() => {
    trigger('показ завершено');
    if (--left === 0) stopSettling();
  }, OBSERVE_MS);
}

const poll = (ms: number | null) => (ms === null ? 'лише за запитом' : `раз на ${(ms / timeScale / 60_000).toLocaleString('uk')} хв`);

export default function Show() {
  const r = useStore(runtime);
  const s = useStore(settings);
  const [i, setI] = useState(-1);
  // Обробник клавіш читає крок звідси: швидкі натискання випереджають перемальовування.
  const at = useRef(-1);
  const [stats, setStats] = useState<SuccessTable>({});
  useEffect(() => {
    void getStats().then(setStats).catch(() => undefined);
    return release;
  }, []);

  const step = STEPS[i];
  const go = (to: number) => {
    const next = STEPS[to];
    at.current = next ? to : -1;
    setI(at.current);
    if (!next) {
      release();
      announce('Тестові умови вимкнено: діють справжні виміри.');
      return;
    }
    stopSettling();
    // Поза adaptive режим не змінюється, тож і справжніх вимірів не підміняємо: показ лише рахує.
    if (config === 'adaptive') applyTest({ x: testFor(next) });
    const t = runAll(OPERATIONS[runtime.get().op], runtime.get().x, stats)[to]!;
    announce(`Крок ${to + 1} з ${STEPS.length}, ${next.title}. Обрано ${MODE_LABEL[t.sel.chosen.candidate.mode]}.`);
  };

  useEffect(() => {
    if (i < 0 || config !== 'adaptive') return;
    const t = setInterval(() => trigger('показ: умови тримаються'), OBSERVE_MS);
    return () => clearInterval(t);
  }, [i]);

  // Стрілки, Page Up / Page Down (їх надсилає пульт доповідача) та Esc. Без клавіш-символів: WCAG 2.1.4.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if ((e.target as Element).closest?.('input, select, textarea, [contenteditable]')) return;
      const to =
        e.key === 'ArrowRight' || e.key === 'PageDown' ? at.current + 1
        : (e.key === 'ArrowLeft' || e.key === 'PageUp') && at.current > 0 ? at.current - 1
        : e.key === 'Escape' && (at.current >= 0 || runtime.get().test) ? -1
        : null;
      if (to === null) return;
      e.preventDefault();
      go(to);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  const op = OPERATIONS[r.op];
  const runs = runAll(op, r.x, stats);
  const here = step ? runs[i]! : null;
  const before = i > 0 ? runs[i - 1]!.sel.chosen : null;
  const x: StateVector = step ? { ...r.x, ...testFor(step) } : r.x;
  const chosen = here?.sel.chosen ?? r.last?.applied ?? null;
  const G = here ? here.G : (r.last?.G ?? null);
  const test = step ? testFor(step) : r.test?.x;
  const testing = test !== undefined || r.test !== null;
  const { coverage } = degradationIndex(x);

  const mods = chosen ? modules(op, chosen.candidate.v) : [];
  const was = before ? new Map(modules(op, before.candidate.v).map((m) => [m.id, m.on])) : null;
  const changed = was ? mods.filter((m) => was.get(m.id) !== m.on) : [];
  const diff = chosen && before ? chosen.bytes - before.bytes : 0;
  const list = (on: boolean) => changed.filter((m) => m.on === on).map((m) => m.title).join(', ');

  const input = (k: keyof StateVector, title: string, value: string | null) => (
    <div key={k}>
      <dt>
        <b>{k}</b> {title}
      </dt>
      <dd>{value ?? 'невідомо'}</dd>
      {testing && <dd class="src">{test && k in test ? 'задано' : value === null ? 'не виміряно' : 'виміряно'}</dd>}
    </div>
  );
  const of = <T,>(v: T | null, f: (v: T) => string) => (v === null ? null : f(v));

  return (
    <div class="show" data-testid="show" data-step={i + 1}>
      <div class="show-head">
        <h1 tabIndex={-1}>Показ методу</h1>
        <div class="field op-pick">
          <label for="show-op">Операція</label>
          <select id="show-op" class="input" value={r.op} onChange={(e) => setOperation(e.currentTarget.value as OperationId)}>
            {Object.values(OPERATIONS).map((o) => (
              <option key={o.id} value={o.id}>
                {o.title}
              </option>
            ))}
          </select>
        </div>
      </div>

      <ol class="show-steps" aria-label="Кроки показу">
        {STEPS.map((st, k) => (
          <li key={st.title}>
            <button type="button" aria-current={k === i ? 'step' : undefined} onClick={() => go(k)}>
              <span class="num">{k + 1}</span> {st.title}
            </button>
          </li>
        ))}
      </ol>

      <section class="show-stage bleed sky" aria-labelledby="show-t">
        <p class={`show-flag ${testing ? 'test' : ''}`} data-testid="show-flag">
          <Icon name={testing ? 'test' : 'check'} />
          <span>
            {testing ? <b>Тестові умови.</b> : <b>Справжні виміри.</b>}{' '}
            {testing
              ? step
                ? `${step.about} Це не вимір мережі й батареї цього пристрою.`
                : 'Застосовано пісочницею діагностики.'
              : 'Показ ще не впливає на застосунок.'}
          </span>
        </p>

        <dl class="show-in" aria-label="Вхідні показники">
          {input('B', 'швидкість', of(x.B.value, (v) => `${n(v, 2)} Мбіт/с`))}
          {input('L', 'затримка', of(x.L.value, (v) => `${Math.round(v)} мс`))}
          {input('P', 'частка збоїв', of(x.P.value, (v) => `${n(v * 100, 1)} %`))}
          {input('b', 'заряд', of(x.b.value, (v) => `${Math.round(v * 100)} %`))}
          {input('C', 'сервер', of(x.C.value, (v) => (v ? 'доступний' : 'недоступний')))}
          {input('D', 'обсяг, 2 хв', of(x.D.value, (v) => `${n(v, 0)} КБ`))}
          {input('N', 'запити, 2 хв', of(x.N.value, String))}
          {input('H', 'пристрій', of(x.H.value, (v) => n(v, 2)))}
        </dl>

        <div class="show-cols">
          <div class="show-verdict">
            <h2 id="show-t">{step ? `Крок ${i + 1} з ${STEPS.length}. ${step.title}` : 'Застосунок без показу'}</h2>
            <p class="show-mode" data-testid="show-mode">{chosen ? MODE_LABEL[chosen.candidate.mode] : 'ще невідомо'}</p>
            <p class="show-why" data-testid="show-why">
              {here ? whyChosen(here) : r.last ? `Рішення циклу керування: ${r.last.why}.` : 'Метод ще не зробив першого кроку.'}
            </p>
          </div>
          <div class="show-g">
            <p>
              G = <b class="num" data-testid="show-g">{G === null ? 'невідомо' : n(G)}</b>
              {G !== null && coverage < 0.999 && <small> за {Math.round(coverage * 100)} % ваги факторів, решту не виміряно</small>}
            </p>
            <Gauge G={G} />
            <h3>Що змінилося на екрані</h3>
            <p class="show-kb">
              <b class="num" data-testid="show-kb">{chosen ? kb(chosen.bytes) : '—'}</b>{' '}
              <span>
                {chosen?.bytes === 0 ? 'трафіку немає' : step ? 'трафік D, кеш порожній' : 'трафік D з урахуванням кешу'}
                {before && (diff === 0 ? ', без змін' : `, на ${kb(Math.abs(diff))} ${diff < 0 ? 'менше' : 'більше'}`)}
              </span>
            </p>
            <p data-testid="show-diff">
              {!step
                ? 'Нижче склад екрана, який діє зараз.'
                : !before
                  ? 'Перший крок: порівнювати ще ні з чим.'
                  : changed.length
                    ? [list(false) && `Вимкнено: ${list(false)}.`, list(true) && `Увімкнено: ${list(true)}.`].filter(Boolean).join(' ')
                    : 'Склад модулів не змінився.'}
              {chosen && ` Автооновлення: ${poll(POLL_MS[chosen.candidate.mode])}.`}
            </p>
          </div>
        </div>
      </section>

      <section class="show-change" aria-labelledby="show-c">
        <h2 id="show-c">Модулі режиму</h2>
        <ul class="show-mods" aria-label="Модулі">
          {mods.map((m) => (
            <li key={m.id} class={m.on ? 'on' : ''}>
              <Icon name={m.on ? 'check' : 'x'} />
              <span>
                <b>{m.title}</b> <span class="muted">{m.files}</span>
              </span>
              <span class="num">{kb(m.bytes)}</span>
              <span class="show-state">{m.on ? 'увімкнено' : 'вимкнено'}</span>
            </li>
          ))}
        </ul>
      </section>

      {(step || testing) && (
        <p class="show-live" data-testid="show-live">
          Сам застосунок зараз: <b>{MODE_LABEL[r.mode]}</b>
          {r.last && `, Ĝ = ${n(r.last.Ghat)}. Рішення циклу: ${r.last.why}`}.
          {chosen && r.mode !== chosen.candidate.mode && ' Від вибору вище відрізняється, бо цикл ураховує вже збережені файли, згладжений Ĝ, гістерезис і налаштування.'}
          {config !== 'adaptive' && ` Діє конфігурація «${config}»: застосунок режиму не змінює.`}
          {s.choice !== 'auto' && ` У налаштуваннях вручну обрано режим «${MODE_LABEL[s.choice]}».`}
          {s.profile !== 'auto' && ' У налаштуваннях задано профіль, який змінює ваги застосунку.'}
        </p>
      )}

      <div class="show-keys bleed" role="group" aria-label="Керування показом">
        <button class="btn" type="button" aria-disabled={i <= 0} onClick={() => i > 0 && go(i - 1)}>
          Назад
        </button>
        <button class="btn primary" type="button" data-testid="show-next" onClick={() => go(i + 1)}>
          {STEPS[i + 1] ? 'Далі' : 'Завершити показ'}
        </button>
        <button class="btn" type="button" aria-disabled={!testing} onClick={() => testing && go(-1)}>
          Повернути справжні виміри
        </button>
        <p class="small muted">Клавіші: стрілки ліворуч і праворуч або Page Up і Page Down, Esc повертає справжні виміри.</p>
      </div>
    </div>
  );
}
