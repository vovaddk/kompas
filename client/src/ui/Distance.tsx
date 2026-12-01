import type { LatLng } from '../../../server/src/contract.ts';

const SIDES = ['Пн', 'Пн-Сх', 'Сх', 'Пд-Сх', 'Пд', 'Пд-Зх', 'Зх', 'Пн-Зх'];
const rad = (d: number) => (d * Math.PI) / 180;

/** Азимут від адреси до пункту, градуси за годинниковою стрілкою від півночі. */
function azimuth(a: LatLng, b: LatLng): number {
  const dl = rad(b.lng - a.lng);
  const y = Math.sin(dl) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dl);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Сторона світу словом; порожньо, якщо координат немає. */
export const side = (from: LatLng | null | undefined, to: Partial<LatLng>): string =>
  from && to.lat !== undefined && to.lng !== undefined ? SIDES[Math.round(azimuth(from, to as LatLng) / 45) % 8]! : '';

/** Відстань і напрямок. Напрямок є лише тоді, коли відомі координати пункту. */
export function Distance({ km, from, to }: { km?: number; from?: LatLng | null; to: Partial<LatLng> }) {
  if (km === undefined) return null;
  return (
    <span class="far">
      <span class="dist">{km.toLocaleString('uk')} км</span>
      {side(from, to)}
    </span>
  );
}
