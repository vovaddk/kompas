import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Agent, request as httpRequest } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
  classify,
  parseRetryAfter,
  pauseDelayMs,
  planBatch,
  retryDelayMs,
  SYNC,
} from '../../client/src/sync/policy.ts';
import type { OutboxOp } from '../../client/src/sync/types.ts';
import { args, toCsv, type Row } from './csv.ts';
import { NO_SIM, TestServer } from './server.ts';
import { quantile } from './stats.ts';

/**
 * Шторм синхронізації: M віртуальних клієнтів одночасно відновлюють зв'язок.
 * Правила керованої черги беруться з того самого модуля, що працює в браузері (client/src/sync/policy.ts).
 * npm run storm -- --clients=200,500,1000 --per=4
 */
const a = args();
const CLIENTS = (a.clients ?? '200,500,1000').split(',').map(Number);
const PER = Number(a.per ?? 4);
const OUT = a.out ?? 'results';
const LIMIT_MS = Number(a.limit ?? 180_000);
const TIMEOUT = 25_000;
/** Сервер: 8 слотів по 20 мс ≈ 400 записів/с, вхідний ліміт 250/с, 2 % втрачених відповідей. */
const SERVER = { WRITE_RATE: '250', WRITE_BURST: '250', CLIENT_RATE: '0' };
const SIM = { capacity: 8, workMs: 20, lostRate: 0.02, seed: 7 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const agent = new Agent({ keepAlive: true, maxSockets: Infinity });

type Res = { status: number; retryAfter: string | null };
function post(url: string, key: string, body: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const r = httpRequest(
      url,
      {
        method: 'POST',
        agent,
        timeout: TIMEOUT,
        headers: {
          'content-type': 'application/json',
          'idempotency-key': key,
          'content-length': Buffer.byteLength(body),
        },
      },
      (res) => {
        res.resume();
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            retryAfter: (res.headers['retry-after'] as string) ?? null,
          }),
        );
        res.on('error', reject);
      },
    );
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', reject);
    r.end(body);
  });
}

type Run = {
  lat: number[];
  latOk: number[];
  codes: Map<string, number>;
  pending: () => number;
  requests: number;
};

const makeOps = (client: number): OutboxOp[] =>
  Array.from({ length: PER }, (_, i) => ({
    id: randomUUID(),
    kind: 'appeal',
    method: 'POST',
    path: '/api/appeals',
    status: 'queued',
    body: {
      category: 'power',
      description: `Шторм: клієнт ${client}, звернення ${i}, ${randomUUID()}`,
      address: 'Львів, вул. Калинова, 1',
      contact: 'storm@demo.test',
      attachmentExpected: false,
    },
    createdAt: i,
    attempts: 0,
    nextAttemptAt: 0,
    priority: 0,
  }));

async function attempt(url: string, op: OutboxOp, run: Run): Promise<Res | null> {
  const t = performance.now();
  run.requests++;
  const res = await post(`${url}${op.path}`, op.id, JSON.stringify(op.body)).catch(() => null);
  run.lat.push(performance.now() - t);
  if (res && res.status < 300) run.latOk.push(performance.now() - t);
  const code = res ? String(res.status) : 'обрив';
  run.codes.set(code, (run.codes.get(code) ?? 0) + 1);
  return res;
}

/** Наївно: уся черга одразу, у разі невдачі — знову через секунду. */
async function naive(url: string, ops: OutboxOp[], run: Run, stop: () => boolean) {
  await Promise.all(
    ops.map(async (op) => {
      while (!stop()) {
        const r = await attempt(url, op, run);
        if (r && classify(r.status).kind === 'accepted') {
          op.status = 'accepted';
          return;
        }
        await sleep(1000);
      }
    }),
  );
}

/** Механізм §7: випадковий старт, пакети, послідовність, backoff із jitter, Retry-After, пауза. */
async function managed(url: string, ops: OutboxOp[], run: Run, stop: () => boolean) {
  await sleep(Math.random() * SYNC.startSpreadMs);
  let streak = 0;
  while (!stop() && ops.some((o) => o.status === 'queued')) {
    const batch = planBatch(ops, Date.now(), 'batched');
    if (!batch.length) {
      const next = Math.min(
        ...ops.filter((o) => o.status === 'queued').map((o) => o.nextAttemptAt),
      );
      await sleep(Math.max(50, next - Date.now()));
      continue;
    }
    for (const op of batch) {
      const r = await attempt(url, op, run);
      op.attempts++;
      if (r && classify(r.status).kind === 'accepted') {
        op.status = 'accepted';
        streak = 0;
        continue;
      }
      const wait = r ? parseRetryAfter(r.retryAfter, Date.now()) : null;
      const until = Date.now() + retryDelayMs(op.attempts, wait);
      op.nextAttemptAt = until;
      if (wait !== null) {
        // Як і двигун у браузері: Retry-After зупиняє всю чергу клієнта й не рахується серією збоїв.
        for (const o of ops)
          if (o.status === 'queued') o.nextAttemptAt = Math.max(o.nextAttemptAt, until);
        break;
      }
      if (++streak >= SYNC.pauseAfter) {
        streak = 0;
        await sleep(pauseDelayMs());
      }
    }
  }
}

async function storm(
  strategy: 'naive' | 'managed',
  clients: number,
  port: number,
): Promise<{ row: Row; series: Row[] }> {
  const server = await TestServer.start(port, SERVER);
  try {
    await server.sim({ ...NO_SIM, ...SIM, resetStats: true });
    const fleets = Array.from({ length: clients }, (_, i) => makeOps(i));
    const total = clients * PER;
    const run: Run = {
      lat: [],
      latOk: [],
      codes: new Map(),
      requests: 0,
      pending: () => fleets.reduce((s, f) => s + f.filter((o) => o.status === 'queued').length, 0),
    };
    const series: Row[] = [];
    const t0 = Date.now();
    const stop = () => Date.now() - t0 > LIMIT_MS;
    const timer = setInterval(
      () =>
        series.push({
          strategy,
          clients,
          t_s: Math.round((Date.now() - t0) / 100) / 10,
          queue: run.pending(),
        }),
      250,
    );
    series.push({ strategy, clients, t_s: 0, queue: total });
    const f = strategy === 'naive' ? naive : managed;
    await Promise.all(fleets.map((ops) => f(server.url, ops, run, stop)));
    clearInterval(timer);
    const took = (Date.now() - t0) / 1000;
    series.push({ strategy, clients, t_s: Math.round(took * 10) / 10, queue: run.pending() });
    const st = await server.stats();
    const bad = [...run.codes]
      .filter(([c]) => c !== '201' && c !== '200')
      .reduce((s, [, v]) => s + v, 0);
    const row: Row = {
      strategy,
      clients,
      operations: total,
      requests: run.requests,
      requests_per_op: Math.round((run.requests / total) * 100) / 100,
      p50_ms: Math.round(quantile(run.lat, 0.5)),
      p95_ms: Math.round(quantile(run.lat, 0.95)),
      p50_ok_ms: Math.round(quantile(run.latOk, 0.5)),
      p95_ok_ms: Math.round(quantile(run.latOk, 0.95)),
      refused_share: Math.round((bad / run.requests) * 1000) / 1000,
      http_429: run.codes.get('429') ?? 0,
      dropped: run.codes.get('обрив') ?? 0,
      http_5xx: (run.codes.get('500') ?? 0) + (run.codes.get('503') ?? 0),
      drained_s: Math.round(took * 10) / 10,
      left: run.pending(),
      on_server: st.appeals,
      duplicates: st.duplicates,
    };
    return { row, series };
  } finally {
    agent.destroy();
    await server.stop();
  }
}

/** Калібрування: скільки сервер витримує без наших обмежень (autocannon). */
async function calibrate(port: number) {
  const autocannon = createRequire(import.meta.url)('autocannon') as (
    o: object,
  ) => Promise<{ requests: { average: number }; latency: { p50: number; p97_5: number } }>;
  const server = await TestServer.start(port);
  try {
    const r = await autocannon({ url: `${server.url}/api/ping`, connections: 100, duration: 5 });
    console.log(
      `Калібрування GET /api/ping: ${Math.round(r.requests.average)} запитів/с, p50 ${r.latency.p50} мс, p97,5 ${r.latency.p97_5} мс`,
    );
  } finally {
    await server.stop();
  }
}

await calibrate(4590);
const summary: Row[] = [];
const series: Row[] = [];
let port = 4600;
for (const m of CLIENTS)
  for (const s of ['naive', 'managed'] as const) {
    const r = await storm(s, m, port++);
    summary.push(r.row);
    series.push(...r.series);
    console.log(
      `${s}, M=${m}: p95 ${r.row.p95_ms} мс, відмов ${(Number(r.row.refused_share) * 100).toFixed(1)} %, запитів на операцію ${r.row.requests_per_op}, вичерпано за ${r.row.drained_s} с, дублікатів ${r.row.duplicates}`,
    );
  }
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'storm-summary.csv'), '\uFEFF' + toCsv(summary));
writeFileSync(join(OUT, 'storm-queue.csv'), '\uFEFF' + toCsv(series));
console.table(summary);
if (summary.some((r) => Number(r.duplicates) > 0)) {
  console.error('Знайдено дублікати: ідемпотентність порушено.');
  process.exit(1);
}
