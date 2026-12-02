import { buildCandidates } from '../adaptive/candidates.ts';
import { CONFIG, POLL_MS } from '../adaptive/config.ts';
import { initialController, step, type ControllerState, type StepResult } from '../adaptive/controller.ts';
import { OPERATIONS } from '../adaptive/manifest.ts';
import { record, statKey, type SuccessTable } from '../adaptive/success.ts';
import type { Candidate, ModeId, OperationId, StateVector, SyncPolicy, Weights } from '../adaptive/types.ts';
import { known } from '../adaptive/types.ts';
import { ping } from './api.ts';
import { announce, emit, on } from './bus.ts';
import { readCacheState } from './cache-state.ts';
import { appendJournal, getStats, putStats, type JournalEntry } from './db.ts';
import { caps, config, timeScale } from './params.ts';
import { settings } from './settings.ts';
import { createStore } from './store.ts';
import { startTelemetry, telemetry } from './telemetry-browser.ts';

export type Runtime = {
  op: OperationId;
  mode: ModeId;
  candidate: Candidate;
  x: StateVector;
  last: StepResult | null;
  switches: number;
  /** Ресурси, які користувач увімкнув попри режим. */
  overrides: ReadonlySet<string>;
  /** Значення з пісочниці, застосовані «для тесту». */
  test: { x?: Partial<StateVector>; weights?: Weights } | null;
};

const MODE_KEY = 'vp.lastMode';
const candidate = (op: OperationId, mode: ModeId): Candidate => {
  const all = buildCandidates(OPERATIONS[op]);
  return all.find((c) => c.mode === mode) ?? all.find((c) => c.mode === 'lite')!;
};

function bootMode(): ModeId {
  if (config === 'full') return 'full';
  if (config === 'lite-cache') return 'lite';
  // До першого вимірювання — останній режим, якщо він свіжий, інакше безпечний полегшений.
  const choice = settings.get().choice;
  if (choice !== 'auto') return choice;
  try {
    const s = JSON.parse(localStorage.getItem(MODE_KEY) ?? 'null') as { mode: ModeId; at: number } | null;
    if (s && Date.now() - s.at < 10 * 60_000 && s.mode !== 'offline') return s.mode;
  } catch {
    /* пошкоджений запис ігноруємо */
  }
  return 'lite';
}

const boot = bootMode();
export const runtime = createStore<Runtime>({
  op: 'home',
  mode: boot,
  candidate: candidate('home', boot),
  x: telemetry.state(Date.now()),
  last: null,
  switches: 0,
  overrides: new Set(),
  test: null,
});

let controller: ControllerState = { ...initialController(), current: candidate('home', boot) };
let stats: SuccessTable = {};
let cached: Record<string, number> = {};

export const currentMode = () => runtime.get().mode;
export const syncPolicy = (): SyncPolicy => {
  const { mode, candidate: c } = runtime.get();
  // Черга може ще не знати про відновлення зв'язку: офлайн-режим сам не надсилає.
  return mode === 'offline' ? 'none' : c.sync;
};

/** Чи дозволено ресурс у поточному режимі (v_i = 1) або за бажанням користувача. */
export const allows = (r: Runtime, id: string) => r.overrides.has(id) || r.candidate.v[id] === 1;

export function override(id: string, yes = true) {
  runtime.set((r) => {
    const o = new Set(r.overrides);
    if (yes) o.add(id);
    else o.delete(id);
    return { ...r, overrides: o };
  });
}

/** Період автооновлення. null — лише за запитом користувача. */
export function pollMs(): number | null {
  const p = POLL_MS[currentMode()];
  return p === null ? null : p / timeScale;
}

function applyDom(mode: ModeId) {
  document.documentElement.dataset.mode = mode;
}

let recheck: ReturnType<typeof setTimeout> | null = null;

async function runStep(reason: string, observe: boolean) {
  const r = runtime.get();
  const x0 = telemetry.state(Date.now());
  const x: StateVector = { ...x0, ...(r.test?.x ?? {}) };
  if (!caps.adaptive) {
    runtime.set({ ...r, x });
    return;
  }
  const s = settings.get();
  const res = step(controller, {
    now: Date.now(),
    op: r.op,
    x,
    cached,
    stats,
    profile: s.profile,
    choice: s.choice,
    weightsOverride: r.test?.weights,
    observe,
  });
  const from = controller.current;
  controller = res.state;
  const mode = res.applied.candidate.mode;
  const modeChanged = mode !== r.mode;
  if (modeChanged) document.documentElement.dataset.switches = String(r.switches + 1);
  runtime.set({
    ...runtime.get(),
    x,
    last: res,
    mode,
    candidate: res.applied.candidate,
    switches: r.switches + (modeChanged ? 1 : 0),
  });
  applyDom(mode);
  // Кращий режим є, але τ_мін ще не минув: повертаємося до рішення рівно тоді, коли можна.
  if (recheck) clearTimeout(recheck);
  recheck = null;
  const left = CONFIG.minDwellMs - (Date.now() - controller.lastSwitchAt);
  if (res.optimum.candidate.id !== res.applied.candidate.id && left > 0)
    recheck = setTimeout(() => trigger('τ_мін минув', false), left + 50);
  if (res.switched && from && from.mode !== mode) {
    const entry: JournalEntry = {
      at: Date.now(),
      op: r.op,
      from: from.id,
      to: res.applied.candidate.id,
      why: `${res.why} (${reason})`,
      G: res.G,
      Ghat: res.Ghat,
      J: res.applied.J,
    };
    void appendJournal(entry).catch(() => undefined);
    announce(MODE_ANNOUNCE[mode]);
    try {
      localStorage.setItem(MODE_KEY, JSON.stringify({ mode, at: Date.now() }));
    } catch {
      /* сховище недоступне */
    }
    if (r.mode === 'offline') emit('resync', { reason: 'відновлено зв’язок' });
  }
}

const MODE_ANNOUNCE: Record<ModeId, string> = {
  full: 'Увімкнено повний режим.',
  lite: 'Увімкнено полегшений режим: зв’язок обмежений.',
  economy: 'Увімкнено енергоощадний режим.',
  combined: 'Увімкнено комбінований режим: слабкий зв’язок і малий заряд.',
  offline: 'Немає зв’язку із сервером. Форми й довідка працюють, дані зберігаються на пристрої.',
};

// --- Запуск циклу за подією: не частіше ніж раз на minGapMs, події об'єднуються ---
let timer: ReturnType<typeof setTimeout> | null = null;
let lastRun = 0;
let pending = '';
let pendingObserve = false;

export function trigger(reason: string, observe = true) {
  pending = pending ? `${pending}; ${reason}` : reason;
  pendingObserve ||= observe;
  if (timer) return;
  // Перша подія обробляється майже відразу, наступні — не частіше minGapMs.
  const wait = Math.max(60, CONFIG.loop.minGapMs - (Date.now() - lastRun));
  timer = setTimeout(() => {
    timer = null;
    lastRun = Date.now();
    const [why, obs] = [pending, pendingObserve];
    pending = '';
    pendingObserve = false;
    void runStep(why, obs).catch((e) => console.error('Цикл керування', e));
  }, wait);
}

/** Перехід на сторінку: змінюється операція, але не стан мережі. */
export function setOperation(op: OperationId) {
  const r = runtime.get();
  if (r.op === op && r.candidate.v['core-js'] !== undefined && r.last) return;
  // Увімкнене вручну («Увімкнути тут») лишається до кінця сесії, а не до наступного переходу.
  runtime.set({ ...r, op, candidate: candidate(op, r.mode) });
  trigger('перехід на сторінку', false);
}

export function applyTest(t: Runtime['test']) {
  runtime.set((r) => ({ ...r, test: t }));
  trigger(t ? 'значення з пісочниці' : 'пісочницю вимкнено');
}
export const testX = (p: { B: number; L: number; P: number; b: number }): Partial<StateVector> => ({
  B: known(p.B), L: known(p.L), P: known(p.P), b: known(p.b),
});

// --- Відновлення зв'язку: ping із наростаючим інтервалом, лише доки C = 0 ---
let pingTimer: ReturnType<typeof setTimeout> | null = null;
let pingTry = 0;
function scheduleProbe() {
  if (pingTimer || document.visibilityState === 'hidden') return;
  const wait = Math.min(60_000, 4000 * 2 ** pingTry++) * (0.8 + Math.random() * 0.4);
  pingTimer = setTimeout(() => {
    pingTimer = null;
    void probe();
  }, wait);
}
export async function probe() {
  if (pingTimer) {
    clearTimeout(pingTimer);
    pingTimer = null;
  }
  const ok = await ping();
  if (ok) {
    pingTry = 0;
    emit('resync', { reason: 'зв’язок підтверджено' });
  } else scheduleProbe();
  return ok;
}

export function startRuntime() {
  applyDom(runtime.get().mode);
  startTelemetry((reason) => trigger(reason));
  on('api', ({ ok, reachedServer, path }) => {
    if (!ok && !reachedServer) scheduleProbe();
    if (ok && pingTry) pingTry = 0;
    if (path === '/api/ping') return;
    const r = runtime.get();
    stats = record(stats, statKey(r.last?.Ghat ?? null, r.mode), ok);
    void putStats(stats).catch(() => undefined);
  });
  // online/offline — лише привід перевірити сервер, а не доказ його доступності.
  addEventListener('online', () => {
    pingTry = 0;
    void probe();
  });
  addEventListener('offline', () => void probe());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    const last = telemetry.lastApiAt;
    if (runtime.get().mode === 'offline' || (last && Date.now() - last > CONFIG.loop.pingAfterUncertainMs)) void probe();
  });
  settings.subscribe(() => trigger('зміна налаштувань', false));
  if (!caps.adaptive) {
    setInterval(() => trigger('інтервал'), CONFIG.loop.intervalMs);
    return;
  }
  void Promise.all([readCacheState(), getStats()])
    .then(([c, s]) => {
      cached = c;
      stats = s;
    })
    .catch(() => undefined)
    .finally(() => trigger('запуск'));
  // Усе взято з кешу й жодного запиту не було: один контрольний запит замість здогадки.
  setTimeout(() => {
    const x = telemetry.state(Date.now());
    if (x.C.value === null || x.L.value === null) void ping();
  }, 2500);
  setInterval(() => {
    void readCacheState().then((c) => (cached = c));
    const last = telemetry.lastApiAt;
    // Ping лише після тривалої невизначеності й лише на видимій сторінці.
    if (document.visibilityState === 'visible' && runtime.get().mode !== 'offline' && (!last || Date.now() - last > 5 * 60_000) && currentMode() === 'full') void ping();
    trigger('інтервал');
  }, CONFIG.loop.intervalMs);
}
