import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

export type Sim = {
  latencyMs: number;
  jitterMs: number;
  failRate: number;
  lostRate: number;
  capacity: number;
  workMs: number;
  seed: number;
};
export type SimStats = {
  bytesOut: number;
  requests: number;
  writes: number;
  waiting: number;
  appeals: number;
  duplicates: number;
};

/** Окремий сервер із власною тимчасовою БД: прогони не впливають один на одного. */
export class TestServer {
  private constructor(
    readonly url: string,
    private proc: ChildProcess,
    private dir: string,
  ) {}

  static async start(port: number, env: Record<string, string> = {}): Promise<TestServer> {
    const dir = mkdtempSync(join(tmpdir(), 'vp-'));
    const proc = spawn(process.execPath, ['--import', 'tsx', join(root, 'server/src/index.ts')], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        DB_FILE: join(dir, 'db.sqlite'),
        SIM_CONTROL: '1',
        WRITE_RATE: '0',
        CLIENT_RATE: '0',
        ...env,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let err = '';
    proc.stderr?.on('data', (d) => (err += String(d)));
    const url = `http://localhost:${port}`;
    for (let i = 0; i < 100; i++) {
      if (proc.exitCode !== null) throw new Error(`Сервер не запустився: ${err}`);
      const ok = await fetch(`${url}/api/ping`).then(
        (r) => r.ok,
        () => false,
      );
      // Відповів саме наш процес, а не сторонній сервер на тому ж порту.
      if (ok) {
        await new Promise((r) => setTimeout(r, 150));
        if (proc.exitCode !== null) throw new Error(`Порт ${port} зайнятий іншим сервером: ${err}`);
        return new TestServer(url, proc, dir);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Сервер не відповів на порту ${port}: ${err}`);
  }

  async sim(patch: Partial<Sim> & { resetStats?: boolean }): Promise<void> {
    const r = await fetch(`${this.url}/api/_sim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!r.ok) throw new Error(`_sim: ${r.status}`);
  }

  async stats(): Promise<SimStats> {
    return (await (await fetch(`${this.url}/api/_sim`)).json()) as SimStats;
  }

  async stop(): Promise<void> {
    if (this.proc.exitCode === null) {
      const done = new Promise((r) => this.proc.once('exit', r));
      this.proc.kill();
      await done;
    }
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export const NO_SIM: Partial<Sim> = {
  latencyMs: 0,
  jitterMs: 0,
  failRate: 0,
  lostRate: 0,
  capacity: 0,
  workMs: 0,
};
