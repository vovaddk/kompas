import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prng } from '../../server/src/sim.ts';
import { args, header, line, type Row } from './csv.ts';
import { launchArgs, NetworkEmulator, WorkerThrottle } from './net.ts';
import {
  CONFIGS,
  SCENARIOS,
  TIMESCALE,
  WINDOW_MS,
  type ConfigId,
  type Scenario,
} from './scenarios.ts';
import { NO_SIM, TestServer } from './server.ts';
import { shuffle } from './stats.ts';

/**
 * Стенд вимірювань. Приклад: npm run experiments -- --n=30 --workers=4
 * Параметри: --n, --workers, --seed, --ops=appeal,outage, --scenarios=A,B, --configs=…, --loads=cold,warm, --out, --baseline-outbox=1
 */
const a = args();
const N = Number(a.n ?? 30);
const WORKERS = Number(a.workers ?? 1);
const SEED = Number(a.seed ?? 2026);
const OUT = a.out ?? 'results';
/** Скільки прогонів витримує один запуск браузера. */
const RECYCLE = Number(a.recycle ?? 20);
const list = (v: string | undefined, d: readonly string[]) => (v ? v.split(',') : [...d]);
const OPS = list(a.ops, ['appeal', 'outage']);
const LOADS = list(a.loads, ['cold', 'warm']);
const CFG = list(a.configs, CONFIGS) as ConfigId[];
const SC = SCENARIOS.filter((s) =>
  list(
    a.scenarios,
    SCENARIOS.map((x) => x.id),
  ).includes(s.id),
);
// Абляція: чи пояснює перевагу методу сама лише черга.
const EXTRA = a['baseline-outbox'] ? '&outbox=1' : '';

type Trial = {
  op: string;
  load: string;
  config: ConfigId;
  scenario: Scenario;
  rep: number;
  seed: number;
};

/** Однакове випадкове число для всіх конфігурацій: порівняння парне. */
function trials(): Trial[] {
  const out: Trial[] = [];
  for (const op of OPS)
    for (const scenario of SC)
      for (const load of LOADS)
        for (let rep = 1; rep <= N; rep++) {
          const seed =
            (SEED * 31 +
              rep * 1009 +
              scenario.id.charCodeAt(0) * 7919 +
              (load === 'cold' ? 1 : 2) * 104729) >>>
            0;
          for (const config of CFG) out.push({ op, load, config, scenario, rep, seed });
        }
  return shuffle(out, prng(SEED));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PATH: Record<string, string> = { appeal: '/zvernennia/nove', outage: '/svitlo' };
const MARK: Record<string, string> = {
  appeal: 'critical-form-ready',
  outage: 'outage-schedule-ready',
};

async function newContext(browser: Browser, t: Trial): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: 'uk-UA',
    serviceWorkers: 'allow',
  });
  await ctx.addInitScript(
    ([economy]) => {
      if (!localStorage.getItem('vp.settings')) {
        const address = {
          id: 'adr-1',
          label: 'Львів, вул. Калинова, 12',
          queue: '2.1',
          lat: 49.8397,
          lng: 24.0297,
          settlement: 'Львів',
        };
        localStorage.setItem(
          'vp.settings',
          JSON.stringify({
            address,
            queue: '2.1',
            saved: [address],
            keepDrafts: true,
            profile: economy ? 'economy' : 'auto',
          }),
        );
      }
      // Заряд настільного комп'ютера не має впливати на результат: він невідомий.
      Object.defineProperty(navigator, 'getBattery', { value: undefined, configurable: true });
    },
    [t.scenario.economy],
  );
  return ctx;
}

/** Попереднє відвідування в доброму зв'язку: так виникає «повторне завантаження». */
async function warmUp(ctx: BrowserContext, server: TestServer, t: Trial) {
  const p = await ctx.newPage();
  await p.goto(`${server.url}${PATH[t.op]}?config=${t.config}${EXTRA}`);
  await p.waitForFunction((m) => performance.getEntriesByName(m).length > 0, MARK[t.op]!);
  if (t.config !== 'full')
    await p.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, {
      timeout: 20_000,
    });
  await sleep(2500);
  await p.close();
}

/** Навігація з повтором: без кешу сторінка не відкриється, доки немає зв'язку. */
async function open(
  page: Page,
  url: string,
  mark: string,
  deadline: number,
): Promise<number | null> {
  while (Date.now() < deadline) {
    try {
      await page.goto(url, { waitUntil: 'commit', timeout: Math.max(1000, deadline - Date.now()) });
      await page.waitForFunction((m) => performance.getEntriesByName(m).length > 0, mark, {
        timeout: Math.max(500, deadline - Date.now()),
        polling: 50,
      });
      return await page.evaluate(
        (m) => performance.timeOrigin + performance.getEntriesByName(m)[0]!.startTime,
        mark,
      );
    } catch (e) {
      if (process.env.DEBUG_STAND) console.error('open:', (e as Error).message.split('\n')[0]);
      if (Date.now() + 2000 > deadline) return null;
      await sleep(2000);
    }
  }
  return null;
}

async function runTrial(
  browser: Browser,
  throttle: WorkerThrottle,
  server: TestServer,
  t: Trial,
): Promise<Row> {
  const rnd = prng(t.seed);
  const startsOffline = t.scenario.alwaysOffline || rnd() < t.scenario.offlineStart;
  const recoverAfter = 4000 + rnd() * 12_000;
  await server.sim({ ...NO_SIM, seed: t.seed });
  throttle.set(server.url, null);
  const ctx = await newContext(browser, t);
  try {
    if (t.load === 'warm') await warmUp(ctx, server, t);
    const page = await ctx.newPage();
    const net = await NetworkEmulator.attach(ctx, page, throttle, server.url);
    const online = { ...t.scenario.net };
    await net.set(startsOffline ? { downMbps: 0, latencyMs: 0, offline: true } : online);
    await server.sim({ ...NO_SIM, failRate: t.scenario.failRate, seed: t.seed, resetStats: true });
    net.reset();

    const t0 = Date.now();
    const deadline = t0 + WINDOW_MS;
    let recovered: Promise<void> | null = null;
    if (startsOffline && !t.scenario.alwaysOffline)
      recovered = sleep(recoverAfter).then(() => net.set(online));

    const url = `${server.url}${PATH[t.op]}?config=${t.config}&metrics=1${EXTRA}${t.op === 'outage' ? `&timescale=${TIMESCALE}` : ''}`;
    const readyAt = await open(page, url, MARK[t.op]!, deadline);
    const tReady = readyAt === null ? NaN : readyAt - t0;
    let blocks = NaN;
    let accepted = false;
    let saved = false;
    let tConfirm = NaN;
    let modeReady = '';
    if (readyAt !== null) {
      modeReady = (await page.getAttribute('html', 'data-mode')) ?? '';
      if (t.op === 'appeal') {
        blocks = (await page.locator('[data-required-block]').count()) / 7;
        await page.locator('#appeal-category').selectOption('power');
        await page
          .locator('#appeal-description')
          .fill(
            `Стенд ${t.config} ${t.scenario.id} ${t.load} ${t.rep}: немає світла у трьох будинках.`,
          );
        await page.locator('#appeal-address').fill('Львів, вул. Калинова, 12');
        await page.locator('#appeal-contact').fill('stend@demo.test');
        await page.getByRole('button', { name: 'Подати звернення' }).click();
        await page
          .locator('main [data-op-status="accepted"]')
          .first()
          .waitFor({ timeout: Math.max(500, deadline - Date.now()) })
          .then(
            () => (accepted = true),
            () => undefined,
          );
        const m = await page
          // Без іменованих функцій усередині: tsx додає до них допоміжний __name, якого на сторінці немає.
          .evaluate(() => {
            const done = performance.getEntriesByName('appeal-accepted')[0];
            return {
              saved: performance.getEntriesByName('appeal-saved').length > 0,
              at: done ? performance.timeOrigin + done.startTime : null,
            };
          })
          .catch(() => null);
        saved = m?.saved ?? false;
        if (accepted && m?.at) tConfirm = m.at - t0;
      } else {
        accepted = true;
        // Фонові оновлення за 10 умовних хвилин.
        await sleep((600_000 / TIMESCALE) | 0);
      }
    }
    await recovered;
    await sleep(300);
    const end = await page
      .evaluate(() => ({
        mode: document.documentElement.dataset.mode ?? '',
        switches: Number(document.documentElement.dataset.switches ?? 0),
        v: window.__vp?.vitals ?? {},
      }))
      .catch(() => ({ mode: '', switches: 0, v: {} as Record<string, number> }));
    const st = await server.stats();
    const row: Row = {
      op: t.op,
      config: t.config,
      scenario: t.scenario.letter,
      load: t.load,
      rep: t.rep,
      offline_start: startsOffline ? 1 : 0,
      recover_ms: startsOffline && !t.scenario.alwaysOffline ? Math.round(recoverAfter) : NaN,
      t_ready_ms: Math.round(tReady),
      opened: readyAt === null ? 0 : 1,
      bytes_cdp: Math.round(net.encodedBytes),
      bytes_server: st.bytesOut,
      requests: st.requests,
      confirmed: t.op === 'appeal' ? (accepted ? 1 : 0) : NaN,
      t_confirm_ms: Math.round(tConfirm),
      saved_local: t.op === 'appeal' ? (saved ? 1 : 0) : NaN,
      api_retries: t.op === 'appeal' ? Math.max(0, st.writes - 1) : NaN,
      i_inf: blocks,
      mode_ready: modeReady,
      mode_end: end.mode,
      mode_switches: end.switches,
      lcp_ms: Math.round(end.v.LCP ?? NaN),
      inp_ms: Math.round(end.v.INP ?? NaN),
      cls: end.v.CLS ?? NaN,
    };
    net.close();
    return row;
  } finally {
    await ctx.close();
  }
}

async function main() {
  const all = trials();
  mkdirSync(OUT, { recursive: true });
  const file = join(OUT, 'raw.csv');
  writeFileSync(
    join(OUT, 'meta.json'),
    JSON.stringify(
      {
        startedAt: new Date().toISOString(),
        N,
        SEED,
        WORKERS,
        OPS,
        LOADS,
        configs: CFG,
        scenarios: SC.map((s) => s.id),
        windowMs: WINDOW_MS,
        timescale: TIMESCALE,
        extra: EXTRA,
      },
      null,
      2,
    ),
  );
  let first = true;
  let done = 0;
  let failed = 0;
  const started = Date.now();
  const queue = [...all];

  await Promise.all(
    Array.from({ length: WORKERS }, async (_, w) => {
      const server = await TestServer.start(4400 + w);
      // Браузер перезапускається регулярно й після падіння: довга серія не накопичує стан.
      let browser = null as Browser | null;
      let throttle = null as WorkerThrottle | null;
      let used = 0;
      let closing = false;
      const fresh = async () => {
        closing = true;
        throttle?.close();
        await browser?.close().catch(() => undefined);
        closing = false;
        const b = await chromium.launch({ args: launchArgs(9400 + w) });
        b.on('disconnected', () => {
          if (!closing)
            console.error(`
Браузер робочого процесу ${w} несподівано закрився, перезапуск`);
        });
        browser = b;
        throttle = await WorkerThrottle.connect(9400 + w);
        used = 0;
      };
      for (let t = queue.shift(); t; t = queue.shift()) {
        let row: Row | null = null;
        let error = '';
        for (let attempt = 1; attempt <= 2 && !row; attempt++) {
          try {
            if (!browser || !browser.isConnected() || used >= RECYCLE) await fresh();
            used++;
            row = await runTrial(browser!, throttle!, server, t);
          } catch (e) {
            error = (e as Error).message.split('\n')[0]!;
            // Невдача могла зіпсувати браузер: наступна спроба почнеться з чистого.
            used = RECYCLE;
          }
        }
        if (row) {
          if (first) {
            writeFileSync(
              file,
              `${header(row)}
`,
            );
            first = false;
          }
          appendFileSync(
            file,
            `${line(row)}
`,
          );
        } else {
          failed++;
          console.error(`
Прогін не вдався: ${t.op}/${t.config}/${t.scenario.letter}/${t.load}/${t.rep}: ${error}`);
        }
        done++;
        if (done % 10 === 0 || done === all.length) {
          const left = ((Date.now() - started) / done) * (all.length - done);
          process.stdout.write(
            `
${done}/${all.length}, невдалих ${failed}, лишилося ~${Math.ceil(left / 60_000)} хв   `,
          );
        }
      }
      closing = true;
      throttle?.close();
      await browser?.close();
      await server.stop();
    }),
  );
  console.log(`\nГотово: ${file}. Невдалих прогонів: ${failed}`);
}

declare global {
  interface Window {
    __vp?: { vitals: Record<string, number> };
  }
}

await main();
