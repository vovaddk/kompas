import type { ComponentType } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { OperationId } from '../adaptive/types.ts';
import { APP_NAME } from '../core/app-name.ts';
import { on } from '../core/bus.ts';
import { preloadFor, useExtra, type ExtraId } from '../core/extras.ts';
import { applyUpdate, checkUpdate } from '../core/pwa.ts';
import { route } from '../core/router.ts';
import { allows, runtime, setOperation } from '../core/runtime.ts';
import { useStore } from '../core/store.ts';
import { Masthead } from './Nav.tsx';
import { Note, Skeleton } from './parts.tsx';
import { StatusBar } from './StatusBar.tsx';

type PageModule = { default: ComponentType };
type RouteDef = { title: string; op: OperationId; load: () => Promise<PageModule>; extras: ExtraId[] };

const ROUTES: Record<string, RouteDef> = {
  '/': { title: 'Головна', op: 'home', load: () => import('../pages/Home.tsx'), extras: ['home-extras', 'map-js'] },
  '/svitlo': { title: 'Графік відключень', op: 'outage', load: () => import('../pages/Outage.tsx'), extras: ['day-scale'] },
  '/punkty': { title: 'Пункти допомоги', op: 'points', load: () => import('../pages/Points.tsx'), extras: ['map-js'] },
  '/karta': { title: 'Карта', op: 'points', load: () => import('../pages/Karta.tsx'), extras: ['map-js'] },
  '/medytsyna': { title: 'Медицина', op: 'medical', load: () => import('../pages/Medical.tsx'), extras: ['map-js'] },
  '/dopomoha': { title: 'Допомога й волонтери', op: 'help', load: () => import('../pages/Help.tsx'), extras: ['map-js'] },
  '/zvernennia/nove': { title: 'Нове звернення', op: 'appeal-submit', load: () => import('../pages/Appeal.tsx'), extras: ['form-extras'] },
  '/zvernennia': { title: 'Мої звернення', op: 'appeal-status', load: () => import('../pages/Appeals.tsx'), extras: [] },
  '/dovidka': { title: 'Довідка', op: 'reference', load: () => import('../pages/Reference.tsx'), extras: ['reference-extras'] },
  '/shche': { title: 'Ще', op: 'reference', load: () => import('../pages/More.tsx'), extras: [] },
  '/minimum': { title: 'Мінімум', op: 'reference', load: () => import('../pages/Minimum.tsx'), extras: [] },
  '/nalashtuvannia': { title: 'Налаштування', op: 'reference', load: () => import('../pages/Settings.tsx'), extras: [] },
  '/diagnostyka': { title: 'Діагностика методу', op: 'appeal-submit', load: () => import('../pages/Diagnostics.tsx'), extras: [] },
  '/pokaz': { title: 'Показ методу', op: 'appeal-submit', load: () => import('../pages/Show.tsx'), extras: [] },
  '/test': { title: 'Користувацьке тестування', op: 'reference', load: () => import('../pages/UxTest.tsx'), extras: [] },
};

const loaded = new Map<string, ComponentType>();

function Page({ path }: { path: string }) {
  const def = ROUTES[path];
  const [C, setC] = useState<ComponentType | null>(() => loaded.get(path) ?? null);
  const [failed, setFailed] = useState(false);
  const [outdated, setOutdated] = useState(false);
  const first = useRef(true);

  useEffect(() => {
    if (!def) return;
    let live = true;
    setFailed(false);
    const hit = loaded.get(path);
    setC(() => hit ?? null);
    const get = () =>
      Promise.all([def.load(), preloadFor(['full-css', ...def.extras])]).then(
        ([m]) => {
          loaded.set(path, m.default);
          if (live) setC(() => m.default);
        },
        () => {
          if (!live) return;
          setFailed(true);
          // Файл міг зникнути через випуск нової версії: тоді повтор не допоможе, а оновлення допоможе.
          void checkUpdate().then((yes) => live && setOutdated(yes));
        },
      );
    if (!hit) void get();
    document.title = `${def.title} · ${APP_NAME}`;
    setOperation(def.op);
    // Файл сторінки міг не завантажитися через обрив: пробуємо ще раз, щойно є зв'язок.
    const off = on('resync', () => {
      if (!loaded.has(path)) void get();
    });
    return () => {
      live = false;
      off();
    };
  }, [path]);

  useEffect(() => {
    // Фокус переходить на заголовок нової сторінки, але не під час першого завантаження.
    if (C && !first.current) document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
    if (C) first.current = false;
  }, [C]);

  if (!def)
    return (
      <section class="bleed sky blue ticket">
        <h1 tabIndex={-1}>Сторінку не знайдено</h1>
        <p class="lead">Адреса змінилася або містить помилку.</p>
        <p class="row">
          <a class="btn primary" href="/">На головну</a>
          <a class="btn" href="/punkty">Пункти допомоги</a>
        </p>
      </section>
    );
  if (failed)
    return (
      <div class="stack">
        <h1 tabIndex={-1}>{def.title}</h1>
        {outdated ? (
          <Note kind="wait" icon="sync" role="status">
            <span>Вийшла нова версія застосунку, файлів попередньої на сервері вже немає. Чернетки й черга збережуться.</span>
            <button class="btn primary" type="button" onClick={applyUpdate}>Оновити застосунок</button>
          </Note>
        ) : (
          <Note kind="err" role="status">
            <span>Ця сторінка ще не збережена на пристрої, а завантажити її не вдалося.</span>
            <button class="btn" type="button" onClick={() => location.reload()}>Завантажити ще раз</button>
          </Note>
        )}
      </div>
    );
  if (!C)
    return (
      <div class="stack" aria-busy="true">
        <h1 tabIndex={-1}>{def.title}</h1>
        <Skeleton lines={6} />
      </div>
    );
  return <C />;
}

function Announcer() {
  const [text, set] = useState('');
  useEffect(
    () =>
      on('announce', (t) => {
        set('');
        setTimeout(() => set(t), 50);
      }),
    [],
  );
  return (
    <div class="vh" aria-live="polite" id="announcer">
      {text}
    </div>
  );
}

export function App() {
  const path = useStore(route).replace(/(.)\/$/, '$1');
  const [update, setUpdate] = useState(false);
  const decor = useStore(runtime, (r) => allows(r, 'full-css'));
  useExtra('full-css');
  useEffect(() => on('sw-update', () => setUpdate(true)), []);
  useEffect(() => {
    document.documentElement.toggleAttribute('data-decor', decor);
  }, [decor]);
  return (
    <>
      <a class="skip" href="#main">До змісту</a>
      <div class="app">
        <StatusBar update={update} />
        <Masthead />
        <main class="main" id="main" tabIndex={-1}>
          <Page path={path} key={path} />
          <footer class="foot">
            Дослідний прототип із демо-даними. Екстрена допомога: <a href="tel:112">112</a>
          </footer>
        </main>
      </div>
      <Announcer />
      <TestBarSlot />
    </>
  );
}

/** Панель завдань UX-експерименту завантажується лише під час активної сесії. */
function TestBarSlot() {
  const [C, setC] = useState<ComponentType | null>(null);
  useEffect(() => {
    const check = () => {
      if (!localStorage.getItem('vp.ux.active')) return setC(null);
      void import('../ux/TestBar.tsx').then((m) => setC(() => m.TestBar));
    };
    check();
    addEventListener('vp-ux', check);
    return () => removeEventListener('vp-ux', check);
  }, []);
  return C ? <C /> : null;
}
