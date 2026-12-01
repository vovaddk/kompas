import { CONFIG } from './config.ts';
import { known, unknown, type Confidence, type Measured, type StateVector } from './types.ts';

/** Спостереження одного завантаження. Формується з PerformanceResourceTiming, але від DOM не залежить. */
export type NetworkSample = {
  at: number;
  /** Передано мережею, байт (0 — узято з кешу). */
  bytes: number;
  requestStart: number;
  responseStart: number;
  responseEnd: number;
  /** Частка TTFB, витрачена сервером на обробку, з Server-Timing. */
  serverMs?: number;
  /** Чи придатне для оцінки затримки (нова спроба, а не відповідь Service Worker із кешу). */
  latency: boolean;
};
export type ApiOutcome = { at: number; ok: boolean };

/**
 * Пропускна здатність за групою завантажень.
 * Паралельні відповіді ділять канал, тому час беремо як об'єднання інтервалів, а не як їхню суму.
 */
export function bandwidthMbps(samples: readonly NetworkSample[]): number | null {
  const used = samples.filter((s) => s.bytes > 0 && s.responseEnd > s.responseStart);
  const bytes = used.reduce((n, s) => n + s.bytes, 0);
  if (bytes < CONFIG.minBandwidthBytes) return null;
  const spans = used
    .map((s) => [s.responseStart, s.responseEnd] as const)
    .sort((a, b) => a[0] - b[0]);
  let busy = 0;
  let end = -Infinity;
  for (const [s, e] of spans) {
    if (e <= end) continue;
    busy += e - Math.max(s, end);
    end = e;
  }
  // Дані, що вмістилися в одне вікно TCP, приходять «миттєво» і швидкості не показують.
  if (busy < 2) return null;
  return (bytes * 8) / (busy * 1000);
}

export const latencyMs = (s: NetworkSample): number | null => {
  if (!s.latency) return null;
  const v = s.responseStart - s.requestStart - (s.serverMs ?? 0);
  return v > 0 ? v : null;
};

const ewma = (prev: number | null, v: number) =>
  prev === null ? v : CONFIG.ewma * v + (1 - CONFIG.ewma) * prev;

export type DeviceInfo = { cores?: number; memoryGb?: number };

/** H: відносна потужність. Невідома, якщо браузер не повідомив жодного показника. */
export function devicePower(d: DeviceInfo): Measured<number> {
  const parts: number[] = [];
  if (d.cores) parts.push(Math.min(1, d.cores / 8));
  if (d.memoryGb) parts.push(Math.min(1, d.memoryGb / 8));
  if (!parts.length) return unknown();
  return known(
    parts.reduce((a, b) => a + b, 0) / parts.length,
    parts.length === 2 ? 'medium' : 'low',
  );
}

export class Telemetry {
  private B: number | null = null;
  private L: number | null = null;
  private nB = 0;
  private nL = 0;
  private lastB = 0;
  private lastL = 0;
  private samples: NetworkSample[] = [];
  private outcomes: ApiOutcome[] = [];
  private battery: number | null = null;
  private device: DeviceInfo = {};
  private C: boolean | null = null;
  private lastC = 0;
  private hintB: number | null = null;
  private hintL: number | null = null;

  /** Група завантажень, що завершилися приблизно одночасно. Повертає true, якщо затримка різко змінилась. */
  addSamples(group: readonly NetworkSample[]): boolean {
    if (!group.length) return false;
    const at = Math.max(...group.map((s) => s.at));
    this.samples.push(...group);
    const b = bandwidthMbps(group);
    if (b !== null) {
      this.B = ewma(this.B, b);
      this.nB++;
      this.lastB = at;
    }
    let jump = false;
    for (const s of group) {
      const l = latencyMs(s);
      if (l === null) continue;
      if (this.L !== null && Math.abs(l - this.L) > Math.max(150, this.L)) jump = true;
      this.L = ewma(this.L, l);
      this.nL++;
      this.lastL = at;
    }
    this.prune(at);
    return jump;
  }

  /** Результат реального API-звернення: джерело P і C. Подія online не враховується. */
  addOutcome(o: ApiOutcome, reachedServer: boolean): void {
    this.outcomes.push(o);
    this.prune(o.at);
    // 503 означає, що сервер досяжний, але функція не виконана. Для C важлива саме функція.
    this.C = o.ok ? true : reachedServer ? this.recentFailures() < 2 : false;
    this.lastC = o.at;
  }

  private recentFailures() {
    let n = 0;
    for (let i = this.outcomes.length - 1; i >= 0 && !this.outcomes[i]!.ok; i--) n++;
    return n;
  }

  setBattery(level: number | null) {
    this.battery = level;
  }
  setDevice(d: DeviceInfo) {
    this.device = d;
  }
  /** Підказка Network Information API: лише доки немає власних вимірів. */
  setHint(downlinkMbps?: number, rttMs?: number) {
    this.hintB = downlinkMbps || null;
    this.hintL = rttMs || null;
  }
  get lastApiAt() {
    return this.lastC;
  }

  private prune(now: number) {
    const from = now - CONFIG.windowMs;
    this.samples = this.samples.filter((s) => s.at >= from);
    this.outcomes = this.outcomes.filter((o) => o.at >= from);
  }

  private measure(
    v: number | null,
    n: number,
    last: number,
    hint: number | null,
    now: number,
  ): Measured<number> {
    if (v !== null) {
      const c: Confidence = now - last > CONFIG.staleMs ? 'low' : n >= 5 ? 'high' : 'medium';
      return known(v, c);
    }
    return hint !== null ? known(hint, 'low') : unknown();
  }

  state(now: number): StateVector {
    this.prune(now);
    const n = this.outcomes.length;
    const failed = this.outcomes.filter((o) => !o.ok).length;
    const sent = this.samples.filter((s) => s.bytes > 0);
    const seen = this.nB + this.nL > 0;
    return {
      B: this.measure(this.B, this.nB, this.lastB, this.hintB, now),
      L: this.measure(this.L, this.nL, this.lastL, this.hintL, now),
      P: n >= CONFIG.minSamplesP ? known(failed / n, n >= 10 ? 'high' : 'medium') : unknown(),
      D: seen ? known(sent.reduce((s, x) => s + x.bytes, 0) / 1024) : unknown(),
      N: seen ? known(sent.length) : unknown(),
      b: this.battery === null ? unknown() : known(this.battery),
      H: devicePower(this.device),
      C:
        this.C === null
          ? unknown()
          : known(this.C, now - this.lastC > CONFIG.staleMs ? 'low' : 'high'),
    };
  }
}
