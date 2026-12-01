import { useEffect, useState } from 'preact/hooks';
import { on } from '../core/bus.ts';
import { navigate, route } from '../core/router.ts';
import { useStore } from '../core/store.ts';
import { tasksFor, type Session } from './model.ts';
import { session } from './session.ts';
import './test-bar.css';

/** Панель завдання поверх застосунку: рахує час і помилки, поки учасник працює. */
export function TestBar() {
  const s = useStore(session);
  const path = useStore(route);
  const [, tick] = useState(0);
  useEffect(() => {
    type Run = NonNullable<Session['running']>;
    const patch = (f: (r: Run) => Run) =>
      session.set((x) => (x?.running ? { ...x, running: f(x.running) } : x));
    const off = [
      on('validation-error', ({ count }) => patch((r) => ({ ...r, errors: r.errors + count }))),
      on('appeal-saved', () => patch((r) => ({ ...r, saved: true }))),
      on('appeal-accepted', () => patch((r) => ({ ...r, accepted: true }))),
    ];
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => {
      off.forEach((f) => f());
      clearInterval(t);
    };
  }, []);
  if (!s?.running || s.done || s.step > 2 || path === '/test') return null;
  const task = tasksFor(s.position)[s.step]!;
  return (
    <div class="test-bar" role="region" aria-label="Завдання тестування">
      <p>
        <b>
          Завдання {s.step + 1} із 3.
        </b>{' '}
        {task.text}
      </p>
      <button class="btn primary" type="button" onClick={() => navigate('/test')}>
        Готово, відповісти
      </button>
    </div>
  );
}
