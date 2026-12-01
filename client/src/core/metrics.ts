import { onCLS, onINP, onLCP } from 'web-vitals';

declare global {
  interface Window {
    __vp?: { vitals: Record<string, number> };
  }
}

/** Допоміжні Web Vitals для стенда (?metrics=1). Назовні нічого не надсилається. */
export function startMetrics() {
  const vitals: Record<string, number> = {};
  window.__vp = { vitals };
  const put = (v: { name: string; value: number }) => (vitals[v.name] = v.value);
  onLCP(put, { reportAllChanges: true });
  onINP(put, { reportAllChanges: true });
  onCLS(put, { reportAllChanges: true });
}
