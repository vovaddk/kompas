import { useEffect, useState } from 'preact/hooks';
import type { OutageSchedule, PointsPage } from '../../../server/src/contract.ts';
import { apiGet } from '../core/api.ts';
import { download, toCsv } from '../core/export.ts';
import { powerNow } from '../core/outage.ts';
import { config, switchConfig } from '../core/params.ts';
import { navigate } from '../core/router.ts';
import { settings } from '../core/settings.ts';
import { useStore } from '../core/store.ts';
import { hhmm } from '../core/time.ts';
import { advance, CODE, newSession, OUTAGE_QUEUE, SUS_ITEMS, susScore, tasksFor, type Session, type SusResult, type TaskResult } from '../ux/model.ts';
import { archive, session } from '../ux/session.ts';
import { Icon } from '../ui/icons.tsx';
import { Note } from '../ui/parts.tsx';
import '../ux/test.css';

export default function UxTest() {
  const s = useStore(session);
  return (
    <div class="stack-l ux">
      <div class="page-head">
        <div>
          <h1 tabIndex={-1}>Користувацьке тестування</h1>
          {s && !s.done && <p class="lead">Учасник {s.participant}. Варіант {s.position + 1} із 3.</p>}
        </div>
      </div>
      {s && <Progress s={s} />}
      {!s ? <Start /> : s.done ? <Finish s={s} /> : s.order[s.position] !== config ? <SwitchStep s={s} /> : s.step === 3 ? <Sus s={s} /> : s.running ? <Answer s={s} /> : <Brief s={s} />}
    </div>
  );
}

const STAGES = ['Завдання 1', 'Завдання 2', 'Завдання 3', 'Оцінка'];
/** Хід експерименту: три варіанти по чотири кроки. */
function Progress({ s }: { s: Session }) {
  const total = s.done ? 12 : s.position * 4 + s.step;
  return (
    <div class="ux-track">
      <span class="vh">Пройдено {total} кроків із 12.</span>
      {[0, 1, 2].map((v) => (
        <div key={v} aria-hidden="true">
          <i>{STAGES.map((t, k) => <span key={t} class={v * 4 + k < total ? 'done' : v * 4 + k === total && !s.done ? 'now' : ''} />)}</i>
          <small>Варіант {v + 1}</small>
        </div>
      ))}
    </div>
  );
}

function Start() {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const saved = archive.all();
  const start = (e: Event) => {
    e.preventDefault();
    const c = code.trim().toUpperCase();
    if (!CODE.test(c)) return setError('Код складається з 1–3 літер і номера, наприклад P07. Імен не вводьте.');
    if (saved.some((x) => x.participant === c)) return setError('Учасник із таким кодом уже пройшов тестування на цьому пристрої.');
    session.set(newSession(c));
  };
  return (
    <>
      <section class="panel sky blue stack">
        <p class="ux-intro">
          Ви виконаєте по три короткі завдання у трьох варіантах сервісу й після кожного оціните його зручність. Це триває близько
          20 хвилин.
        </p>
        <p class="muted">Оцінюємо сервіс, а не вас; зупинитися можна будь-коли.</p>
      </section>
      <form class="panel form" onSubmit={start} noValidate>
        <div class="field">
          <label for="ux-code">Код учасника</label>
          <span class="hint" id="ux-h">
            Код видає дослідник. Прізвище, ім’я чи контакти не потрібні.
          </span>
          <input
            id="ux-code"
            class="input"
            style={{ maxWidth: '12rem' }}
            autocomplete="off"
            spellcheck={false}
            value={code}
            aria-invalid={error ? 'true' : 'false'}
            aria-describedby={error ? 'ux-h ux-e' : 'ux-h'}
            onInput={(e) => {
              setCode(e.currentTarget.value);
              setError(null);
            }}
          />
          {error && (
            <span class="field-error" id="ux-e" role="alert">
              {error}
            </span>
          )}
        </div>
        <p>
          <button class="btn primary" type="submit">
            Почати тестування
          </button>
        </p>
      </form>
      {saved.length > 0 && <Archive sessions={saved} />}
    </>
  );
}

function SwitchStep({ s }: { s: Session }) {
  return (
    <section class="panel stack">
      <h2>Варіант {s.position + 1} із 3</h2>
      <p>Далі відкриється інший варіант того самого сервісу. Натисніть, коли будете готові.</p>
      <p>
        <button class="btn primary" type="button" onClick={() => switchConfig(s.order[s.position]!, '/test')}>
          Відкрити варіант {s.position + 1}
        </button>
      </p>
    </section>
  );
}

function Brief({ s }: { s: Session }) {
  const t = tasksFor(s.position)[s.step]!;
  const start = () => {
    session.set({ ...s, running: { startedAt: Date.now(), errors: 0, accepted: false, saved: false } });
    navigate(t.start);
  };
  return (
    <section class="panel stack">
      <h2>
        Варіант {s.position + 1}, завдання {s.step + 1} із 3
      </h2>
      <p class="ux-task">{t.text}</p>
      <p class="muted">Час піде після натискання. Текст завдання лишатиметься внизу екрана.</p>
      <p>
        <button class="btn primary" type="button" onClick={start}>
          Почати завдання
        </button>
      </p>
    </section>
  );
}

/** Правильна відповідь обчислюється із тих самих даних, які бачив учасник. */
async function truth(s: Session): Promise<string | null> {
  const kind = tasksFor(s.position)[s.step]!.kind;
  try {
    if (kind === 'outage') {
      const r = await apiGet<OutageSchedule>(`/api/outages?queue=${OUTAGE_QUEUE[s.position]}`, { quiet: true });
      const p = powerNow(r.data);
      return p?.next ? hhmm(p.next.interval.from) : null;
    }
    if (kind === 'point') {
      const a = settings.get().address;
      if (!a) return null;
      const r = await apiGet<PointsPage>(`/api/points?type=resilience&near=${a.lat},${a.lng}&fields=name&limit=1`, { quiet: true });
      return r.data.items[0]?.name ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

const norm = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function Answer({ s }: { s: Session }) {
  const t = tasksFor(s.position)[s.step]!;
  const run = s.running!;
  const [endedAt] = useState(() => Date.now());
  const [answer, setAnswer] = useState('');
  const [status, setStatus] = useState<'' | 'yes' | 'no' | 'unsure'>('');
  const [expected, setExpected] = useState<string | null>(null);
  useEffect(() => void truth(s).then(setExpected), []);

  const finish = (completed: boolean) => {
    const isAppeal = t.kind === 'appeal';
    const correct = isAppeal ? null : expected === null ? null : norm(answer) !== '' && norm(expected) === norm(answer);
    const r: TaskResult = {
      participant: s.participant,
      position: s.position + 1,
      config: s.order[s.position]!,
      task: t.kind,
      durationMs: endedAt - run.startedAt,
      completed: completed && (!isAppeal || run.saved || run.accepted),
      validationErrors: run.errors,
      answer: isAppeal ? '' : answer.trim(),
      correct,
      statusAnswer: isAppeal ? status : '',
      statusTruth: isAppeal ? (run.accepted ? 'yes' : 'no') : '',
      statusCorrect: isAppeal && status ? status === (run.accepted ? 'yes' : 'no') : null,
      startedAt: new Date(run.startedAt).toISOString(),
    };
    session.set(advance({ ...s, tasks: [...s.tasks, r] }));
  };
  const ready = t.kind === 'appeal' ? status !== '' : answer.trim() !== '';
  return (
    <form
      class="panel form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) finish(true);
      }}
    >
      <h2>Відповідь на завдання {s.step + 1}</h2>
      {t.kind === 'appeal' ? (
        <fieldset class="opts">
          <legend>Чи прийнято звернення сервером?</legend>
          {(
            [
              ['yes', 'Так, прийнято'],
              ['no', 'Ні, ще не прийнято'],
              ['unsure', 'Не знаю'],
            ] as const
          ).map(([v, l]) => (
            <label key={v} class="opt">
              <input type="radio" name="status" checked={status === v} onChange={() => setStatus(v)} /> <span>{l}</span>
            </label>
          ))}
        </fieldset>
      ) : (
        <div class="field">
          <label for="ux-answer">
            {t.kind === 'point' ? 'Назва найближчого пункту незламності' : 'О котрій починається наступне відключення, наприклад 14:00'}
          </label>
          <input id="ux-answer" class="input" autocomplete="off" value={answer} onInput={(e) => setAnswer(e.currentTarget.value)} />
        </div>
      )}
      <p class="row">
        <button class="btn primary" type="submit" disabled={!ready}>
          Зафіксувати відповідь
        </button>
        <button class="btn" type="button" onClick={() => history.back()}>
          Повернутися до завдання
        </button>
        <button class="btn quiet" type="button" onClick={() => finish(false)}>
          Не вдалося виконати
        </button>
      </p>
    </form>
  );
}

function Sus({ s }: { s: Session }) {
  const [a, setA] = useState<number[]>(() => Array<number>(10).fill(0));
  const [error, setError] = useState(false);
  const submit = (e: Event) => {
    e.preventDefault();
    const first = a.indexOf(0);
    if (first >= 0) {
      setError(true);
      document.querySelector<HTMLInputElement>(`input[name="sus${first}"]`)?.focus();
      return;
    }
    const r = {
      participant: s.participant,
      position: s.position + 1,
      config: s.order[s.position]!,
      score: susScore(a),
      ...Object.fromEntries(a.map((v, i) => [`q${i + 1}`, v])),
    } as SusResult;
    const next = advance({ ...s, sus: [...s.sus, r] });
    if (next.done) archive.add(next);
    session.set(next);
  };
  return (
    <form class="form" onSubmit={submit} noValidate>
      <h2>Оцінка варіанта {s.position + 1}</h2>
      <p>Позначте, наскільки згодні з кожним твердженням: від 1 (зовсім не згоден(-на)) до 5 (цілком згоден(-на)).</p>
      {SUS_ITEMS.map((text, i) => (
        <fieldset key={text} class="panel sus">
          <legend class="vh">
            {i + 1}. {text}
          </legend>
          <p aria-hidden="true" class="sus-q">
            <span class="num">{i + 1}</span> {text}
          </p>
          <div class="likert">
            {[1, 2, 3, 4, 5].map((v) => (
              <label key={v} class="chip">
                <input type="radio" name={`sus${i}`} checked={a[i] === v} onChange={() => setA(a.map((x, k) => (k === i ? v : x)))} />
                {v}
                <span class="vh">{v === 1 ? ', зовсім не згоден' : v === 5 ? ', цілком згоден' : ''}</span>
              </label>
            ))}
          </div>
          <p class="likert-ends small muted" aria-hidden="true"><span>зовсім не згоден(-на)</span><span>цілком згоден(-на)</span></p>
        </fieldset>
      ))}
      {error && a.includes(0) && (
        <Note kind="err" role="alert">
          Без відповіді лишилося тверджень: {a.filter((x) => !x).length}.
        </Note>
      )}
      <p>
        <button class="btn primary" type="submit">
          Завершити оцінку
        </button>
      </p>
    </form>
  );
}

function exportAll(list: Session[]) {
  download('ux-tasks.csv', toCsv(list.flatMap((x) => x.tasks)), 'text/csv');
  download('ux-sus.csv', toCsv(list.flatMap((x) => x.sus)), 'text/csv');
}

function Finish({ s }: { s: Session }) {
  return (
    <section class="panel sky blue stack">
      <span class="glyph"><Icon name="check" /></span>
      <h2>Дякуємо, тестування завершено</h2>
      <p>Відповіді збережено на цьому пристрої під кодом {s.participant}. Покличте дослідника.</p>
      <p class="row">
        <button class="btn primary" type="button" onClick={() => exportAll([s])}>
          Експортувати CSV
        </button>
        <button
          class="btn"
          type="button"
          onClick={() => {
            session.set(null);
            switchConfig('adaptive', '/test');
          }}
        >
          Наступний учасник
        </button>
      </p>
    </section>
  );
}

function Archive({ sessions }: { sessions: Session[] }) {
  return (
    <section class="stack">
      <h2>Зібрані дані</h2>
      <p>
        Учасників на пристрої: <b>{sessions.length}</b>. Для експерименту заплановано щонайменше 24.
      </p>
      <p>
        <button class="btn" type="button" onClick={() => exportAll(sessions)}>
          Експортувати все, CSV
        </button>
      </p>
    </section>
  );
}
