import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { buildCandidates } from '../adaptive/candidates.ts';
import { CONFIG, MODE_LABEL } from '../adaptive/config.ts';
import { degradationIndex } from '../adaptive/degradation.ts';
import { evaluate } from '../adaptive/evaluate.ts';
import { OPERATIONS } from '../adaptive/manifest.ts';
import { select } from '../adaptive/optimize.ts';
import { adaptWeights, normalize } from '../adaptive/weights.ts';
import type { Evaluation, Measured, OperationId, StateVector, Weights } from '../adaptive/types.ts';
import { on } from '../core/bus.ts';
import { readCacheState } from '../core/cache-state.ts';
import { db, getStats, type JournalEntry } from '../core/db.ts';
import { download, toCsv } from '../core/export.ts';
import { config } from '../core/params.ts';
import { applyTest, runtime, setOperation, testX } from '../core/runtime.ts';
import { settings } from '../core/settings.ts';
import { useStore } from '../core/store.ts';
import { outbox } from '../core/sync-runtime.ts';
import { asOf } from '../core/time.ts';
import type { SuccessTable } from '../adaptive/success.ts';
import { Icon } from '../ui/icons.tsx';
import { Note, OpPill, useTick } from '../ui/parts.tsx';
import './diagnostics.css';

export const n = (v: number | null | undefined, d = 3) =>
  v === null || v === undefined ? '—' : v.toLocaleString('uk', { minimumFractionDigits: d, maximumFractionDigits: d });
const CONF = { none: 'немає вимірів', low: 'низька', medium: 'середня', high: 'висока' } as const;
const W_KEYS = ['T', 'D', 'E', 'R', 'F', 'S'] as const;
const W_TITLE: Record<(typeof W_KEYS)[number], ComponentChildren> = {
  T: <>w<sub>T</sub>, час</>,
  D: <>w<sub>D</sub>, трафік</>,
  E: <>w<sub>E</sub>, енергія</>,
  R: <>w<sub>R</sub>, ризик</>,
  F: <>w<sub>F</sub>, функціональність</>,
  S: <>w<sub>S</sub>, перемикання</>,
};

/** Довіра до виміру: слово й три поділки, щоб зміст не тримався на кольорі. */
const CONF_N = { none: 0, low: 1, medium: 2, high: 3 } as const;
const Conf = ({ c }: { c: keyof typeof CONF }) => (
  <span class="conf">
    <i aria-hidden="true">{[0, 1, 2].map((k) => <span key={k} class={k < CONF_N[c] ? 'on' : ''} />)}</i>
    {CONF[c]}
  </span>
);
const Bar = ({ v }: { v: number }) => <i class="bar-cell" aria-hidden="true"><span style={{ width: `${Math.max(1, Math.min(1, v) * 100)}%` }} /></i>;

/** Лінійний прилад індексу деградації: пороги методу на шкалі, позначка G(t) і штрих Ĝ(t+1). */
export function Gauge({ G, hat }: { G: number | null; hat?: number | null }) {
  const at = (v: number) => `${(Math.min(1, Math.max(0, v)) * 100).toFixed(1)}%`;
  return (
    <div class="gauge" aria-hidden="true">
      <div class="g-row">
        <i class="g-good" style={{ width: at(CONFIG.exitLite) }} />
        <i class="g-mid" style={{ width: at(CONFIG.enterLite - CONFIG.exitLite) }} />
        <i class="g-bad" />
        {hat !== null && hat !== undefined && <b class="g-hat" style={{ left: at(hat) }} />}
        {G !== null && (
          <b class="g-now" style={{ left: at(G) }}>
            <span class={G < 0.06 ? 'l' : G > 0.94 ? 'r' : ''}>{n(G, 2)}</span>
          </b>
        )}
      </div>
      <div class="g-axis">
        {[0, 0.25, 0.5, 0.75, 1].map((v) => <span key={v} style={{ left: at(v) }}>{v.toLocaleString('uk')}</span>)}
      </div>
    </div>
  );
}

function StateTable({ x }: { x: StateVector }) {
  const { z } = degradationIndex(x);
  const row = (k: string, title: string, m: Measured<number> | Measured<boolean>, show: (v: number) => string) => (
    <tr key={k}>
      <th scope="row">{k}</th>
      <td>{title}</td>
      <td class="n">
        {m.value === null ? <i>невідомо</i> : typeof m.value === 'boolean' ? (m.value ? 'доступна' : 'недоступна') : show(m.value)}
      </td>
      <td class="z">
        {k in z ? (
          <>
            <Bar v={z[k as keyof typeof z]!} /> <span class="num">{n(z[k as keyof typeof z], 2)}</span>
          </>
        ) : (
          <span class="muted">—</span>
        )}
      </td>
      <td><Conf c={m.confidence} /></td>
    </tr>
  );
  return (
    <div class="scroll sheet" tabIndex={0} role="region" aria-label="Вектор стану">
      <table class="t">
        <thead>
          <tr>
            <th scope="col">x(t)</th>
            <th scope="col">Показник</th>
            <th scope="col" class="n">
              Значення
            </th>
            <th scope="col">Вплив zᵢ</th>
            <th scope="col">Довіра</th>
          </tr>
        </thead>
        <tbody>
          {row('B', 'Пропускна здатність', x.B, (v) => `${n(v, 2)} Мбіт/с`)}
          {row('L', 'Затримка', x.L, (v) => `${Math.round(v)} мс`)}
          {row('P', 'Частка невдалих API-звернень', x.P, (v) => `${n(v * 100, 1)} %`)}
          {row('D', 'Обсяг за 2 хв', x.D, (v) => `${n(v, 1)} КБ`)}
          {row('N', 'Запитів за 2 хв', x.N, (v) => String(v))}
          {row('b', 'Заряд', x.b, (v) => `${Math.round(v * 100)} %`)}
          {row('H', 'Потужність пристрою', x.H, (v) => n(v, 2))}
          {row('C', 'Серверна функція', x.C, String)}
        </tbody>
      </table>
    </div>
  );
}

function EvalTable({ evals, best, current, label }: { label: string; evals: Evaluation[]; best: string | null; current?: string }) {
  const top = Math.max(...evals.map((e) => e.J).filter(Number.isFinite), 1e-9);
  return (
    <div class="stack-s">
    <div class="scroll sheet" tabIndex={0} role="region" aria-label={label}>
      <table class="t" data-testid="candidates">
        <thead>
          <tr>
            <th scope="col">u</th>
            <th scope="col" class="n">D, КБ</th>
            <th scope="col" class="n">T, с</th>
            <th scope="col" class="n">Ê</th>
            <th scope="col" class="n">R</th>
            <th scope="col" class="n">F</th>
            <th scope="col" class="n">C<sub>пер</sub></th>
            <th scope="col" class="n">J</th>
            <th scope="col">Допустимий</th>
          </tr>
        </thead>
        <tbody>
          {evals.map((e) => {
            const id = e.candidate.id;
            return (
              <tr key={id} class={id === best ? 'best' : e.feasible ? '' : 'bad'} data-best={id === best}>
                <th scope="row">
                  {MODE_LABEL[e.candidate.mode]}
                  {id.includes('/') ? ` (${id.split('/')[1]})` : ''}
                  {id === best ? <span class="mark">u*</span> : ''}
                  {id === current ? <span class="mark live">діє</span> : ''}
                </th>
                <td class="n">{n(e.bytes / 1024, 1)}</td>
                <td class="n">
                  {n(e.timeMs / 1000, 2)}
                  {e.assumed ? '*' : ''}
                </td>
                <td class="n">{n(e.energy, 2)}</td>
                <td class="n">{n(e.risk)}</td>
                <td class="n">{n(e.F)}</td>
                <td class="n">{n(e.scores.switchCost, 1)}</td>
                <td class="n j">
                  <b>{n(e.J, 4)}</b> <Bar v={e.J / top} />
                </td>
                <td class="why">
                  <span><Icon name={e.feasible ? 'check' : 'x'} /> {e.feasible ? 'так' : `ні: ${e.reasons.join('; ')}`}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
      {evals.some((e) => e.assumed) && (
        <p class="small muted">
          * B або L ще не виміряно. Час оцінено за плановими припущеннями з config.ts, у x(t) вони не потрапляють.
        </p>
      )}
    </div>
  );
}

const WeightsRow = ({ w }: { w: Weights }) => (
  <dl class="weights">
    {W_KEYS.map((k) => (
      <div key={k}>
        <dt>{W_TITLE[k]}</dt>
        <dd><Bar v={w[k] / 0.6} /> <b class="num">{n(w[k])}</b></dd>
      </div>
    ))}
  </dl>
);

function Slider(p: { label: ComponentChildren; value: number; min: number; max: number; step: number; show: string; onInput: (v: number) => void }) {
  return (
    <label class="field knob">
      <span class="row between">
        <span>{p.label}</span>
        <b class="num">{p.show}</b>
      </span>
      <input
        type="range"
        min={p.min}
        max={p.max}
        step={p.step}
        value={p.value}
        aria-valuetext={p.show}
        style={{ '--p': `${((p.value - p.min) / (p.max - p.min)) * 100}%` } as never}
        onInput={(e) => p.onInput(Number(e.currentTarget.value))}
      />
    </label>
  );
}

function Sandbox({ op, cached, stats }: { op: OperationId; cached: Record<string, number>; stats: SuccessTable }) {
  const applied = useStore(runtime, (r) => r.test);
  const candidate = useStore(runtime, (r) => r.candidate);
  const [net, setNet] = useState({ B: 2, L: 200, P: 0.02, b: 0.8 });
  const [manual, setManual] = useState(false);
  const [raw, setRaw] = useState<Weights>({ ...CONFIG.base });
  const [cold, setCold] = useState(true);

  const base = runtime.get().x;
  const x: StateVector = { ...base, ...testX(net), C: { value: true, confidence: 'high' } };
  const G = degradationIndex(x).G;
  const sum = W_KEYS.reduce((s, k) => s + raw[k], 0);
  const w = manual && sum > 0 ? normalize(raw) : adaptWeights(G, net.b);
  const evals = useMemo(
    () =>
      buildCandidates(OPERATIONS[op]).map((c) =>
        evaluate(c, { op: OPERATIONS[op], x, G, cached: cold ? {} : cached, stats, weights: w, current: candidate }),
      ),
    [op, net, raw, manual, cold, cached, stats, candidate],
  );
  const sel = select(evals, true, candidate);
  return (
    <section class="stack" aria-labelledby="sandbox" data-testid="sandbox">
    <div class="panel sky bench stack">
      <h2 id="sandbox">Пісочниця</h2>
      <p class="muted">Перерахунок J для всіх кандидатів миттєвий і не впливає на застосунок, доки не натиснуто «Застосувати для тесту».</p>
      <div class="chips" role="group" aria-label="Готові сценарії">
        {PRESETS.map(([title, v]) => (
          <button key={title} class="chip" type="button" aria-pressed={v === net} onClick={() => setNet(v)}>
            {title}
          </button>
        ))}
      </div>
      <div class="cols">
        <div class="stack-s">
          <h3>Стан</h3>
          <Slider label="B, пропускна здатність" value={Math.log10(net.B)} min={-1.3} max={1.3} step={0.02} show={`${n(net.B, 2)} Мбіт/с`} onInput={(v) => setNet({ ...net, B: 10 ** v })} />
          <Slider label="L, затримка" value={net.L} min={20} max={2000} step={10} show={`${net.L} мс`} onInput={(L) => setNet({ ...net, L })} />
          <Slider label="P, невдалі звернення" value={net.P} min={0} max={0.6} step={0.005} show={`${n(net.P * 100, 1)} %`} onInput={(P) => setNet({ ...net, P })} />
          <Slider label="b, заряд" value={net.b} min={0.01} max={1} step={0.01} show={`${Math.round(net.b * 100)} %`} onInput={(b) => setNet({ ...net, b })} />
          <label class="check">
            <input type="checkbox" checked={cold} onChange={(e) => setCold(e.currentTarget.checked)} /> Холодний старт (кеш порожній)
          </label>
        </div>
        <div class="stack-s">
          <h3>Ваги</h3>
          <label class="check">
            <input type="checkbox" checked={manual} onChange={(e) => setManual(e.currentTarget.checked)} /> Задати вручну замість формул (20)–(22)
          </label>
          {manual ? (
            W_KEYS.map((k) => (
              <Slider key={k} label={W_TITLE[k]} value={raw[k]} min={0} max={1} step={0.01} show={`${n(raw[k], 2)} → ${n(w[k])}`} onInput={(v) => setRaw({ ...raw, [k]: v })} />
            ))
          ) : (
            <WeightsRow w={w} />
          )}
        </div>
      </div>
      <div class="verdict">
        <Gauge G={G} />
        <p aria-live="polite">
          <span class="muted">G = <b class="num">{n(G)}</b>. Обрано:</span>{' '}
          <b class="big-read" data-testid="sandbox-best">
            {MODE_LABEL[sel.chosen.candidate.mode]} <small>{sel.kind === 'offline' ? '(U_доп = ∅)' : `(${sel.chosen.candidate.id})`}</small>
          </b>
        </p>
        <p class="row verdict-act">
          <button class="btn primary" type="button" disabled={config !== 'adaptive'} onClick={() => applyTest({ x: testX(net), weights: manual ? w : undefined })}>
            Застосувати для тесту
          </button>
          {applied && (
            <button class="btn" type="button" onClick={() => applyTest(null)}>
              Повернути справжні виміри
            </button>
          )}
        </p>
        {config !== 'adaptive' && <p class="muted small verdict-act">Застосування доступне лише в конфігурації adaptive.</p>}
      </div>
    </div>
      <EvalTable label="Кандидати пісочниці" evals={evals} best={sel.chosen.candidate.id} />
      {applied && <Note kind="wait">Режим застосунку зараз обчислюється за значеннями пісочниці.</Note>}
    </section>
  );
}

export const PRESETS: [string, { B: number; L: number; P: number; b: number }][] = [
  ['А. Стабільний', { B: 8, L: 80, P: 0.004, b: 0.9 }],
  ['Б. Обмежений', { B: 1.2, L: 230, P: 0.02, b: 0.9 }],
  ['В. Деградований', { B: 0.4, L: 580, P: 0.055, b: 0.9 }],
  ['Г. Переривчастий', { B: 0.85, L: 400, P: 0.075, b: 0.9 }],
  ['Д. Малий заряд', { B: 0.65, L: 420, P: 0.05, b: 0.08 }],
];

function Complexity() {
  useTick(2000);
  const r = useStore(runtime);
  const scripts = performance.getEntriesByType('resource').filter((e) => /\.m?js$/.test(new URL(e.name).pathname)).length;
  const nodes = document.querySelectorAll('*').length;
  // Відкрити форму, чотири обов'язкові поля, подати. Вкладення додає запитання про стиснення лише поза повним режимом.
  const steps = 6;
  return (
    <dl class="reads">
      <div><dt>Режим</dt><dd>{MODE_LABEL[r.mode]}</dd></div>
      <div><dt>Вузлів DOM на цій сторінці</dt><dd>{nodes}</dd></div>
      <div><dt>JS-модулів завантажено</dt><dd>{scripts}</dd></div>
      <div><dt>Кроків сценарію А{r.mode === 'full' ? '' : ' (+1, якщо додано велике фото)'}</dt><dd>{steps}</dd></div>
    </dl>
  );
}

export default function Diagnostics() {
  const r = useStore(runtime);
  const ops = useStore(outbox);
  useStore(settings);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [cached, setCached] = useState<Record<string, number>>({});
  const [stats, setStats] = useState<SuccessTable>({});
  useTick(1000);

  const load = async () => {
    setJournal((await (await db()).getAll('journal')).reverse());
    setCached(await readCacheState());
    setStats(await getStats());
  };
  useEffect(() => {
    void load().catch(() => undefined);
    const off = [on('api', () => void load().catch(() => undefined)), on('outbox-changed', () => void load().catch(() => undefined))];
    return () => off.forEach((f) => f());
  }, []);
  useEffect(() => void load().catch(() => undefined), [r.switches]);

  const snapshot = () => ({
    exportedAt: new Date().toISOString(),
    config,
    operation: r.op,
    mode: r.mode,
    x: r.x,
    G: r.last?.G ?? null,
    Ghat: r.last?.Ghat ?? null,
    weights: r.last?.weights ?? null,
    evaluations: r.last?.evaluations ?? [],
    journal,
    queue: ops.map(({ id, kind, status, attempts, createdAt }) => ({ id, kind, status, attempts, createdAt })),
    stats,
  });

  return (
    <div class="stack-l">
      <div class="stack">
        <div class="page-head">
          <div>
            <h1 tabIndex={-1}>Діагностика методу</h1>
            <p class="lead">Що метод бачить, як оцінює кандидатів і чому обрав саме цей режим.</p>
            <p><a class="btn" href="/pokaz">Показ методу за сім кроків</a></p>
          </div>
          <div class="field op-pick">
            <label for="diag-op">Операція</label>
            <select id="diag-op" class="input" value={r.op} onChange={(e) => setOperation(e.currentTarget.value as OperationId)}>
              {Object.values(OPERATIONS).map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title}
                </option>
              ))}
            </select>
          </div>
        </div>
        {config !== 'adaptive' && <Note kind="info">Діє конфігурація «{config}»: метод вимірює стан, але режиму не змінює.</Note>}
      </div>

      <section class="stack">
        <h2>Стан і прогноз</h2>
        <div class="panel sky bench cluster">
          <Gauge G={r.last?.G ?? null} hat={r.last?.Ghat} />
          <dl class="reads">
            <div><dt>G(t)</dt><dd data-testid="G">{r.last?.G === null || !r.last ? 'невідомо' : n(r.last.G)}</dd></div>
            <div><dt>Ĝ(t+1), тонка позначка</dt><dd>{r.last?.Ghat === null || !r.last ? 'невідомо' : n(r.last.Ghat)}</dd></div>
            <div><dt>Покриття факторів</dt><dd>{r.last ? `${Math.round(r.last.coverage * 100)} %` : '—'}</dd></div>
            <div><dt>Перемикань режиму</dt><dd>{r.switches}</dd></div>
          </dl>
          <p class="small muted g-key">
            Поріг виходу з полегшеного {n(CONFIG.exitLite, 2)}, поріг входу {n(CONFIG.enterLite, 2)}.
          </p>
        </div>
        <StateTable x={r.x} />
        <Complexity />
      </section>

      {r.last && (
        <section class="stack">
          <div class="head-row">
            <h2>Кандидати</h2>
            <p class="muted">Рішення: <b>{r.last.why}</b>.</p>
          </div>
          <div class="stack-s"><WeightsRow w={r.last.weights} /></div>
          <EvalTable label="Кандидати зараз" evals={r.last.evaluations} best={r.last.optimum.candidate.id} current={r.candidate.id} />
        </section>
      )}

      <Sandbox op={r.op} cached={cached} stats={stats} />

      <section class="stack">
        <div class="row between">
          <h2>Журнал перемикань</h2>
          <span class="row">
            <button class="btn" type="button" onClick={() => download('zhurnal.json', JSON.stringify(snapshot(), null, 2), 'application/json')}>
              Експортувати журнал, JSON
            </button>
            <button class="btn" type="button" onClick={() => download('zhurnal.csv', toCsv(journal.map((j) => ({ ...j, at: new Date(j.at).toISOString() }))), 'text/csv')}>
              CSV
            </button>
          </span>
        </div>
        {journal.length ? (
          <div class="scroll sheet" tabIndex={0} role="region" aria-label="Журнал перемикань">
            <table class="t">
              <thead>
                <tr>
                  <th scope="col">Час</th>
                  <th scope="col">Операція</th>
                  <th scope="col">Було</th>
                  <th scope="col">Стало</th>
                  <th scope="col" class="n">Ĝ</th>
                  <th scope="col" class="n">J</th>
                  <th scope="col">Причина</th>
                </tr>
              </thead>
              <tbody>
                {journal.slice(0, 40).map((j) => (
                  <tr key={`${j.at}${j.to}`}>
                    <td>{asOf(j.at)}</td>
                    <td>{j.op}</td>
                    <td>{j.from}</td>
                    <td>{j.to}</td>
                    <td class="n">{n(j.Ghat)}</td>
                    <td class="n">{n(j.J)}</td>
                    <td>{j.why}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div class="empty"><b>Перемикань ще не було.</b><p>Журнал наповниться, щойно зміниться зв’язок, заряд або операція.</p></div>
        )}
      </section>

      <section class="stack">
        <h2>Черга синхронізації</h2>
        {ops.length ? (
          <div class="scroll sheet" tabIndex={0} role="region" aria-label="Черга синхронізації">
            <table class="t">
              <thead>
                <tr>
                  <th scope="col">Операція</th>
                  <th scope="col">Стан</th>
                  <th scope="col" class="n">Спроб</th>
                  <th scope="col">Наступна спроба</th>
                  <th scope="col">Idempotency-Key</th>
                </tr>
              </thead>
              <tbody>
                {ops.map((o) => (
                  <tr key={o.id}>
                    <td>{o.kind}</td>
                    <td>
                      <OpPill status={o.status} number={o.receipt?.number} />
                    </td>
                    <td class="n">{o.attempts}</td>
                    <td>{o.status === 'queued' && o.nextAttemptAt > Date.now() ? `через ${Math.ceil((o.nextAttemptAt - Date.now()) / 1000)} с` : '—'}</td>
                    <td class="small">{o.id.slice(0, 13)}…</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div class="empty"><b>Черга порожня.</b><p>Усі операції передано, або їх ще не створювали.</p></div>
        )}
      </section>
    </div>
  );
}
