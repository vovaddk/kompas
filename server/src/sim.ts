import type { FastifyInstance } from 'fastify';

/**
 * Режим експерименту, вимкнений за замовчуванням.
 * failRate — частка запитів, на які сервер відповідає 503 ДО виконання;
 * lostRate — частка запитів, які сервер ВИКОНАВ, але відповідь втрачено (перевірка ідемпотентності).
 */
export type SimConfig = {
  latencyMs: number;
  jitterMs: number;
  failRate: number;
  lostRate: number;
  /** Кількість одночасних «слотів обробки» запису; 0 — без обмеження. */
  capacity: number;
  workMs: number;
  seed: number;
};

const num = (v: string | undefined, d = 0) => (!v || Number.isNaN(Number(v)) ? d : Number(v));

export const simFromEnv = (env: Record<string, string | undefined> = process.env): SimConfig => ({
  latencyMs: num(env.SIM_LATENCY_MS),
  jitterMs: num(env.SIM_JITTER),
  failRate: num(env.SIM_FAIL_RATE),
  lostRate: num(env.SIM_LOST_RATE),
  capacity: num(env.SIM_CAPACITY),
  workMs: num(env.SIM_WORK_MS),
  seed: num(env.SIM_SEED, 1),
});

/** mulberry32: відтворюваний генератор для фіксованого seed. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Sim {
  cfg: SimConfig;
  private rnd: () => number;
  private active = 0;
  private waiting: (() => void)[] = [];

  constructor(cfg: SimConfig) {
    this.cfg = cfg;
    this.rnd = prng(cfg.seed);
  }

  set(patch: Partial<SimConfig>) {
    this.cfg = { ...this.cfg, ...patch };
    if (patch.seed !== undefined) this.rnd = prng(patch.seed);
  }

  /** Черга на обмежену кількість слотів: так під штормом зростає справжній час відповіді. */
  async work(): Promise<void> {
    const { capacity, workMs } = this.cfg;
    if (!capacity) {
      if (workMs) await sleep(workMs);
      return;
    }
    if (this.active >= capacity) await new Promise<void>((r) => this.waiting.push(r));
    else this.active++;
    try {
      if (workMs) await sleep(workMs);
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  queueLength() {
    return this.waiting.length;
  }

  register(app: FastifyInstance) {
    app.addHook('onRequest', async (req, reply) => {
      if (!req.url.startsWith('/api/') || req.url.startsWith('/api/_')) return;
      const { latencyMs, jitterMs, failRate, lostRate } = this.cfg;
      if (latencyMs || jitterMs)
        await sleep(Math.max(0, latencyMs + (this.rnd() * 2 - 1) * jitterMs));
      const u = this.rnd();
      if (u < failRate)
        return reply
          .code(503)
          .send({ error: 'sim_failure', message: 'Сервер тимчасово недоступний (імітація).' });
      if (u < failRate + lostRate) (req as { simLose?: boolean }).simLose = true;
    });
    // Дію вже виконано й зафіксовано в БД: рвемо з'єднання замість відповіді.
    app.addHook('onSend', async (req, _reply, payload) => {
      if ((req as { simLose?: boolean }).simLose) req.raw.socket.destroy();
      return payload;
    });
  }
}
