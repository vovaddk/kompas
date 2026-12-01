import type { OutageSchedule } from '../../../server/src/contract.ts';
import type { CachePolicy } from '../adaptive/types.ts';
import { apiGet, type Fetched } from './api.ts';
import { on } from './bus.ts';
import { dataStamp } from './data-stamp.ts';
import { eventKey, eventSpan, nextReminder, outageEvents, type OutageEvent } from './ics.ts';
import { caps } from './params.ts';
import { runtime } from './runtime.ts';
import { settings } from './settings.ts';
import { createStore } from './store.ts';
import { asOf, duration, hhmm, kyivNow } from './time.ts';
import { activePaths } from './use-data.ts';

/**
 * Сповіщення про відключення, доки застосунок відкритий. Push від сервера немає, тож закритий
 * застосунок нічого не покаже. Опитування теж немає: один таймер до найближчого сповіщення,
 * а щонайдовше до планового перечитування графіка.
 */
const REFRESH_MS = 3_600_000;
/** Не частіше, ніж оновлення в енергоощадному режимі. */
const GAP_MS = 5 * 60_000;
const RETRY_MS = 10 * 60_000;
const KEY = 'vp.reminders';

export type Permission = NotificationPermission | 'unsupported';
export type Reminders = {
  /** Явна згода користувача на цьому пристрої. */
  on: boolean;
  permission: Permission;
  /** Графік обраної черги вже перевірено, next і problem дійсні. */
  ready: boolean;
  next: { event: OutageEvent; at: number } | null;
  problem: 'no-schedule' | 'not-shown' | null;
};
type Saved = { on: boolean; sent: string[] };

function load(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Saved> | null;
    return { on: s?.on === true, sent: Array.isArray(s?.sent) ? s.sent : [] };
  } catch {
    return { on: false, sent: [] };
  }
}
/** Надіслане в цій сесії: захист від повтору, навіть якщо сховище недоступне. */
const sentHere = new Set<string>();
let persisted = load().on;
function save(s: Saved) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
    persisted = true;
  } catch {
    /* сховище заборонене: згода діє до кінця сесії */
  }
}

const permission = (): Permission => ('Notification' in window && isSecureContext ? Notification.permission : 'unsupported');

export const reminders = createStore<Reminders>({ on: load().on, permission: permission(), ready: false, next: null, problem: null });
const patch = (p: Partial<Reminders>) => reminders.set((r) => ({ ...r, ...p }));
const active = () => reminders.get().on && reminders.get().permission === 'granted';

let data: { queue: string; events: OutageEvent[]; fetchedAt: number; readAt: number } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let running: Promise<void> | null = null;
let again = false;
/** Новіший графік уже лежить у кеші Service Worker. */
let dirty = false;

/** Чергу могла змінити інша вкладка, а сховище налаштувань між вкладками не синхронізується. */
const SETTINGS_KEY = 'vp.settings';
function queueNow(): string | null {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as { queue?: string | null } | null;
    if (s) return s.queue ?? null;
  } catch {
    /* сховище недоступне: лишається стан цієї вкладки */
  }
  return settings.get().queue;
}

const held = () => {
  const queue = queueNow();
  return data && data.queue === queue ? data : null;
};
const upcoming = () => nextReminder(held()?.events ?? [], Date.now(), [...load().sent, ...sentHere]);

const pathOf = (queue: string) => `/api/outages?queue=${encodeURIComponent(queue)}`;
const get = (queue: string, policy: CachePolicy, quiet: boolean) =>
  apiGet<OutageSchedule>(pathOf(queue), { policy, quiet, timeoutMs: 8000 });

/** Найсвіжіший доступний графік: сервер, а якщо він не відповів, збережена копія. */
export async function latestSchedule(queue: string, quiet = false): Promise<Fetched<OutageSchedule>> {
  if (runtime.get().mode !== 'offline') {
    try {
      return await get(queue, 'network-first', quiet);
    } catch {
      /* нижче збережена копія */
    }
  }
  return get(queue, 'cache-first', quiet);
}

async function read(cached: boolean) {
  const queue = queueNow();
  if (!queue) return;
  try {
    // quiet: фонове читання не записується до статистики успіху методу.
    const r = cached ? await get(queue, 'cache-first', true) : await latestSchedule(queue, true);
    data = { queue, events: outageEvents(r.data), fetchedAt: r.fetchedAt, readAt: Date.now() };
  } catch {
    /* лишається попередня копія; якщо її немає, про це скаже problem */
  }
}

async function pass() {
  if (!active() || !queueNow()) return;
  const d = held();
  if (dirty && d) {
    dirty = false;
    await read(true);
  } else if (!d || Date.now() - d.readAt >= GAP_MS) {
    // Таймер спрацьовує й перед сповіщенням: відключення могли перенести, тому звіряємося із сервером.
    dirty = false;
    await read(false);
  }
  const n = upcoming();
  // Таймер може спрацювати на мить раніше.
  if (n && n.at - Date.now() < 1000) await deliver(n.event);
}

/** Лише один прохід одночасно: таймер, повернення на вкладку й нові дані можуть збігтися. */
function check() {
  if (running) {
    again = true;
    return;
  }
  clearTimeout(timer);
  if (!held()) patch({ ready: false, next: null });
  running = pass()
    .catch(() => undefined)
    .then(() => {
      running = null;
      if (again) {
        again = false;
        check();
      } else arm();
    });
}

function arm() {
  clearTimeout(timer);
  const ok = active() && !!queueNow();
  const next = ok ? upcoming() : null;
  const problem = reminders.get().problem;
  patch({ ready: ok, next, problem: ok && !held() ? 'no-schedule' : problem === 'no-schedule' ? null : problem });
  if (!ok) return;
  // Без зв'язку повтор не потрібен частіше: про відновлення скаже resync.
  const idle = held() || runtime.get().mode === 'offline' ? REFRESH_MS : RETRY_MS;
  timer = setTimeout(check, Math.max(1000, Math.min(next ? next.at - Date.now() : idle, idle)));
}

async function deliver(e: OutageEvent) {
  const key = eventKey(e);
  // Позначка до показу: збій показу не має спричинити нескінченних спроб, а друга вкладка — повтору.
  const claim = () => {
    const s = load();
    // Згоду могли відкликати тут або в іншій вкладці, доки читався графік чи тривало очікування.
    if (persisted && !s.on) patch({ on: false });
    if (!active() || e.queue !== queueNow()) return false;
    if (sentHere.has(key) || s.sent.includes(key)) return false;
    sentHere.add(key);
    save({ on: true, sent: [...s.sent, key].slice(-20) });
    return true;
  };
  const mine = navigator.locks ? await navigator.locks.request(KEY, claim).catch(claim) : claim();
  if (!mine) return;
  try {
    const min = Math.max(1, Math.round((e.startAt - Date.now()) / 60_000));
    await show(`Відключення о ${hhmm(kyivNow(e.startAt).minute)}, через ${duration(min)}`, {
      body: `Черга ${e.queue}, ${eventSpan(e)}. За графіком, демо-дані, станом на ${asOf(held()?.fetchedAt ?? Date.now())}.`,
      tag: `vp-${key}`,
      lang: 'uk',
    });
    patch({ problem: null });
  } catch {
    patch({ problem: 'not-shown' });
  }
}

async function show(title: string, o: NotificationOptions) {
  try {
    const n = new Notification(title, o);
    n.onerror = () => patch({ problem: 'not-shown' });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    // Android дозволяє показ лише через Service Worker.
    const reg = await navigator.serviceWorker?.getRegistration();
    if (!reg) throw new Error('немає способу показати сповіщення');
    await reg.showNotification(title, o);
  }
}

/** Запит дозволу має йти з дії користувача. Згода зберігається лише разом із дозволом браузера. */
export async function enableReminders() {
  if (permission() === 'unsupported') return;
  const p = await Notification.requestPermission();
  patch({ permission: p, on: p === 'granted', ready: false });
  if (p !== 'granted') return;
  save({ ...load(), on: true });
  startReminders();
  check();
}

export function disableReminders() {
  localStorage.removeItem(KEY);
  persisted = false;
  sentHere.clear();
  patch({ on: false, problem: null });
  arm();
}

let watching = false;
/** Дозвіл можна змінити в налаштуваннях браузера, не покидаючи сторінки. */
export function watchPermission() {
  patch({ permission: permission() });
  if (watching) return;
  watching = true;
  void navigator.permissions
    ?.query({ name: 'notifications' })
    .then((s) =>
      s.addEventListener('change', () => {
        patch({ permission: permission() });
        check();
      }),
    )
    .catch(() => undefined);
}

let started = false;
/** Безпечно викликати повторно. Без згоди нічого не запускає. */
export function startReminders() {
  if (started || !reminders.get().on) return;
  started = true;
  watchPermission();
  let queue = settings.get().queue;
  settings.subscribe((s) => {
    if (s.queue === queue) return;
    queue = s.queue;
    patch({ ready: false, next: null });
    check();
  });
  // Приспана вкладка чи телефон: таймер міг не спрацювати.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    patch({ permission: permission() });
    check();
  });
  // Інша вкладка змінила згоду або чергу.
  addEventListener('storage', (e) => {
    if (e.key !== KEY && e.key !== SETTINGS_KEY && e.key !== null) return;
    if (e.key !== SETTINGS_KEY) patch({ on: load().on, permission: permission() });
    check();
  });
  on('resync', check);
  // Сторінка щойно отримала графік цієї черги: перечитуємо копію без мережі.
  const fresher = () => {
    if (!caps.serviceWorker) return;
    dirty = true;
    check();
  };
  on('data-updated', ({ url }) => {
    const q = queueNow();
    if (q && url === new URL(pathOf(q), location.origin).href) fresher();
  });
  dataStamp.subscribe(() => {
    const q = queueNow();
    if (q && activePaths.has(pathOf(q))) fresher();
  });
  check();
}
