import { Telemetry, type NetworkSample } from '../adaptive/telemetry.ts';
import { on } from './bus.ts';

type BatteryManager = EventTarget & { level: number; charging: boolean };
type NavExtras = Navigator & {
  getBattery?: () => Promise<BatteryManager>;
  connection?: EventTarget & { downlink?: number; rtt?: number };
  deviceMemory?: number;
};

export const telemetry = new Telemetry();

type Trigger = (reason: string) => void;

function toSample(e: PerformanceResourceTiming): NetworkSample | null {
  if (!e.responseEnd || !e.requestStart || !e.responseStart) return null;
  if (new URL(e.name).origin !== location.origin) return null;
  // workerStart > 0: відповідь пройшла через Service Worker; її TTFB може бути часом кешу.
  const viaWorker = e.workerStart > 0;
  const bytes = e.transferSize;
  if (viaWorker && bytes === 0) return null;
  const server = e.serverTiming?.find((s) => s.name === 'app')?.duration;
  return {
    at: Date.now(),
    bytes,
    requestStart: e.requestStart,
    responseStart: e.responseStart,
    responseEnd: e.responseEnd,
    serverMs: server,
    // bytes === 0 без SW — HTTP-кеш: затримки мережі там немає.
    // Приватних запитів Service Worker не торкається, тому їхній час справжній.
    latency: bytes > 0 && (!viaWorker || /^\/api\/(ping|appeals)/.test(new URL(e.name).pathname)),
  };
}

export function startTelemetry(trigger: Trigger) {
  const nav = navigator as NavExtras;
  telemetry.setDevice({ cores: nav.hardwareConcurrency || undefined, memoryGb: nav.deviceMemory });

  // Network Information API — лише підказка, метод від нього не залежить.
  const conn = nav.connection;
  if (conn) {
    const hint = () => telemetry.setHint(conn.downlink, conn.rtt);
    hint();
    conn.addEventListener?.('change', () => {
      hint();
      trigger('зміна з’єднання');
    });
  }

  if (nav.getBattery) {
    void nav.getBattery().then((b) => {
      const read = () => {
        // Під час заряджання обмежувати енергію немає потреби.
        telemetry.setBattery(b.charging ? 1 : b.level);
        trigger('зміна заряду');
      };
      telemetry.setBattery(b.charging ? 1 : b.level);
      b.addEventListener('levelchange', read);
      b.addEventListener('chargingchange', read);
    }).catch(() => telemetry.setBattery(null));
  }

  const take = (list: PerformanceEntryList) => {
    const group = list.map((e) => toSample(e as PerformanceResourceTiming)).filter((s): s is NetworkSample => s !== null);
    if (telemetry.addSamples(group)) trigger('різка зміна затримки');
  };
  // Навігація й ранні ресурси вже завершилися: buffered-записи дають перше вимірювання без зайвих запитів.
  take(performance.getEntriesByType('navigation'));
  try {
    new PerformanceObserver((l) => take(l.getEntries())).observe({ type: 'resource', buffered: true });
  } catch {
    /* API недоступний: B і L лишаються невідомими */
  }

  navigator.serviceWorker?.addEventListener('message', (e: MessageEvent<{ type: string; sample: NetworkSample }>) => {
    if (e.data?.type === 'sample' && telemetry.addSamples([e.data.sample])) trigger('різка зміна затримки');
  });

  let lastC: boolean | null = null;
  on('api', ({ ok, reachedServer }) => {
    telemetry.addOutcome({ at: Date.now(), ok }, reachedServer);
    const c = telemetry.state(Date.now()).C.value;
    if (!ok || c !== lastC) trigger(ok ? 'зв’язок підтверджено' : 'помилка запиту');
    lastC = c;
  });
}
