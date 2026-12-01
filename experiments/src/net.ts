import type { BrowserContext, CDPSession, Page } from '@playwright/test';

export type Net = { downMbps: number; latencyMs: number; offline?: boolean };

const params = (n: Net) => ({
  offline: !!n.offline,
  latency: n.latencyMs,
  downloadThroughput: n.downMbps > 0 ? (n.downMbps * 1e6) / 8 : 0,
  uploadThroughput: n.downMbps > 0 ? (n.downMbps * 1e6) / 8 / 2 : 0,
});

type Msg = {
  id?: number;
  method?: string;
  sessionId?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message: string };
};

/**
 * Пряме з'єднання CDP з браузером для Service Worker.
 * Сесія сторінки не діє на воркер, а під'єднання заднім числом пропускає перші його запити.
 * Тому воркер зупиняється на старті, отримує обмеження мережі й лише тоді запускається.
 * Плоский протокол Playwright назовні не дає, тож потрібен власний WebSocket (Node 22+).
 */
export class WorkerThrottle {
  private id = 0;
  private sessions = new Map<string, string>();
  private net: Net = { downMbps: 0, latencyMs: 0 };
  private origin = '';
  private limited = false;
  onFinished: (bytes: number) => void = () => undefined;

  private constructor(private ws: WebSocket) {
    ws.addEventListener('message', (e) => void this.handle(JSON.parse(String(e.data)) as Msg));
  }

  static async connect(port: number): Promise<WorkerThrottle> {
    if (typeof WebSocket === 'undefined')
      throw new Error('Стенд потребує Node.js 22 або новішого (глобальний WebSocket)');
    const v = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as {
      webSocketDebuggerUrl: string;
    };
    const ws = new WebSocket(v.webSocketDebuggerUrl);
    await new Promise<void>((ok, bad) => {
      ws.addEventListener('open', () => ok(), { once: true });
      ws.addEventListener('error', () => bad(new Error('CDP недоступний')), { once: true });
    });
    const t = new WorkerThrottle(ws);
    t.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
      filter: [{ type: 'service_worker', exclude: false }, { exclude: true }],
    });
    return t;
  }

  private send(method: string, p: object, sessionId?: string) {
    if (this.ws.readyState === WebSocket.OPEN)
      this.ws.send(
        JSON.stringify({ id: ++this.id, method, params: p, ...(sessionId ? { sessionId } : {}) }),
      );
  }

  private async handle(m: Msg) {
    if (m.method === 'Target.attachedToTarget') {
      const p = m.params as { sessionId: string; targetInfo: { type: string; url: string } };
      this.sessions.set(p.sessionId, p.targetInfo.url);
      this.send('Network.enable', {}, p.sessionId);
      if (this.limited && p.targetInfo.url.startsWith(this.origin))
        this.send('Network.emulateNetworkConditions', params(this.net), p.sessionId);
      this.send('Runtime.runIfWaitingForDebugger', {}, p.sessionId);
    } else if (m.method === 'Target.detachedFromTarget')
      this.sessions.delete((m.params as { sessionId: string }).sessionId);
    else if (
      m.method === 'Network.loadingFinished' &&
      m.sessionId &&
      this.sessions.get(m.sessionId)?.startsWith(this.origin)
    )
      this.onFinished((m.params as { encodedDataLength: number }).encodedDataLength);
  }

  /** null знімає обмеження (попереднє відвідування в доброму зв'язку). */
  set(origin: string, n: Net | null) {
    this.origin = origin;
    this.limited = n !== null;
    if (n) this.net = n;
    const p = n
      ? params(n)
      : { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
    for (const [s, url] of this.sessions)
      if (url.startsWith(origin)) this.send('Network.emulateNetworkConditions', p, s);
  }

  close() {
    this.ws.close();
  }
}

/** Емуляція мережі для сторінки (CDP) та її Service Worker, лічба отриманих байтів. */
export class NetworkEmulator {
  encodedBytes = 0;

  private constructor(
    private ctx: BrowserContext,
    private page: CDPSession,
    private worker: WorkerThrottle,
    private origin: string,
  ) {}

  static async attach(
    ctx: BrowserContext,
    page: Page,
    worker: WorkerThrottle,
    origin: string,
  ): Promise<NetworkEmulator> {
    const cdp = await ctx.newCDPSession(page);
    const e = new NetworkEmulator(ctx, cdp, worker, origin);
    await cdp.send('Network.enable');
    cdp.on('Network.loadingFinished', (x) => (e.encodedBytes += x.encodedDataLength));
    worker.onFinished = (n) => (e.encodedBytes += n);
    return e;
  }

  async set(n: Net): Promise<void> {
    this.worker.set(this.origin, n);
    await this.ctx.setOffline(!!n.offline);
    await this.page.send('Network.emulateNetworkConditions', params(n));
  }

  reset() {
    this.encodedBytes = 0;
  }

  close() {
    this.worker.onFinished = () => undefined;
    this.worker.set(this.origin, null);
  }
}

export const launchArgs = (port: number) => [`--remote-debugging-port=${port}`];
