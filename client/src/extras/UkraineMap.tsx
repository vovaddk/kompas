import { useEffect, useRef } from 'preact/hooks';
import * as L from 'leaflet';
import { CLOSED_CITIES, OPEN_CITIES } from '../core/cities.ts';
import { iconPath } from '../ui/icons.tsx';
import { GRID, OBLASTS } from './ukraine-data.ts';

type Props = { height: string; onCity: (id: string) => void; onClosed: (name: string) => void };
const TEAR = 'M0 10C-26-18-28-32-28-40a28 28 0 0 1 56 0c0 8-2 22-28 50z';
const open = new Set(OPEN_CITIES.map((c) => c.iso));
/** Відкриті області лягають останніми, щоб сусіди не перекривали їхню обводку. */
const order = [...OBLASTS].sort((a, b) => Number(open.has(a[0])) - Number(open.has(b[0])));
/** Підпис убік там, де знизу він наклався б на сусідній. */
/** Хмельницький стоїть близько до Львова: на вузькому екрані його підпис над краплею, на широкому збоку. */
const LEFT = { direction: 'left' as const, offset: [-24, 28] as [number, number] };
const BELOW = { direction: 'bottom' as const, offset: [0, 6] as [number, number] };
const ABOVE = { direction: 'top' as const, offset: [0, -46] as [number, number] };
const BESIDE = { direction: 'right' as const, offset: [24, -18] as [number, number] };
const ASIDE: Record<string, 'left' | 'right'> = { Черкаси: 'right', Кропивницький: 'right', Миколаїв: 'left', Севастополь: 'left', Сімферополь: 'right' };

/** Крапля Сміли стоїть вістрям угору: інакше вона закрила б Черкаси. */
const pin = (cls: string, box: string, turn: number, gly: number, at: number) =>
  L.divIcon({ className: `map-pin ${cls}`, html: `<svg viewBox="${box}" aria-hidden="true"><path class="tear" transform="rotate(${turn})" d="${TEAR}"/><path class="gly" transform="translate(-12 ${gly})" d="${iconPath('pin')}"/></svg>`, iconSize: [56, 72], iconAnchor: [28, at] });

/** Межі у файлі даних: перша пара абсолютна, далі різниці в сітці GRID. */
function ring(path: string): [number, number][] {
  const n = path.split(' ').map(Number);
  const out: [number, number][] = [];
  for (let i = 0, lat = 0, lng = 0; i < n.length; i += 2) {
    lat += n[i]!;
    lng += n[i + 1]!;
    out.push([lat / GRID, lng / GRID]);
  }
  return out;
}

/** Огляд України: краплі лише на відкритих містах. Усе, що тут можна натиснути, є і в списку сторінки. */
export function UkraineMap({ height, onCity, onClosed }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const city = useRef(onCity);
  const closed = useRef(onClosed);
  city.current = onCity;
  closed.current = onClosed;

  useEffect(() => {
    const el = ref.current!;
    const m = L.map(el, { zoomControl: false, attributionControl: false, minZoom: 4, maxZoom: 8, zoomSnap: 0.1, zoomDelta: 1, scrollWheelZoom: false, zoomAnimation: document.documentElement.dataset.mode === 'full' });
    L.control.zoom({ position: 'topright', zoomInTitle: 'Наблизити', zoomOutTitle: 'Віддалити' }).addTo(m);
    const wide = matchMedia('(min-width: 75rem)').matches;
    const renderer = L.svg({ padding: 0.4 });
    const land = L.featureGroup(order.map(([iso, p]) => L.polygon(ring(p), { renderer, className: open.has(iso) ? 'ua-ob open' : 'ua-ob', interactive: false, smoothFactor: 0.5 }))).addTo(m);
    for (const c of CLOSED_CITIES)
      L.marker([c.lat, c.lng], { keyboard: false, title: `${c.name}: ще не відкрито`, icon: L.divIcon({ className: 'ua-off', html: '', iconSize: [24, 24] }) })
        .bindTooltip(c.name, { permanent: true, direction: ASIDE[c.name] ?? 'bottom', className: 'map-label off', offset: ASIDE[c.name] ? [ASIDE[c.name] === 'left' ? -8 : 8, 0] : [0, 2] })
        .on('click', () => closed.current(c.name))
        .addTo(m);
    for (const c of OPEN_CITIES)
      L.marker([c.lat, c.lng], {
        keyboard: false,
        title: `${c.name}: відкрити`,
        zIndexOffset: 1000,
        icon: c.id === 'smila' ? pin('down', '-32 -12 64 82', 180, 28, 2) : pin('', '-32 -70 64 82', 0, -52, 61),
      })
        .bindTooltip(c.name, { permanent: true, ...(c.id === 'smila' ? LEFT : c.id !== 'khmelnytskyi' ? BELOW : wide ? BESIDE : ABOVE), className: 'map-label ua-on' })
        .on('click', () => city.current(c.id))
        .addTo(m);
    let moved = false;
    const touch = () => (moved = true);
    const fit = () => {
      if (moved) return;
      const w = matchMedia('(min-width: 75rem)').matches;
      m.fitBounds(land.getBounds(), { paddingTopLeft: [w ? Math.max(440, (el.closest('.stage')?.querySelector('.stage-left')?.getBoundingClientRect().right ?? 0) - el.getBoundingClientRect().left + 24) : 10, w ? 80 : 76], paddingBottomRight: [w ? 90 : 10, w ? 50 : Math.max(20, el.offsetHeight - 318)], animate: false });
    };
    const names = () => el.classList.toggle('names', m.getZoom() > 5.2);
    m.on('zoomend', names);
    m.on('dragstart', touch);
    fit();
    names();
    el.querySelector('.leaflet-control-zoom')?.addEventListener('click', touch);
    const ro = new ResizeObserver(() => {
      m.invalidateSize({ pan: false, animate: false });
      fit();
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      m.remove();
    };
  }, []);

  return (
    <div class="map-box">
      <div ref={ref} class="map ua" style={{ height }} role="region" aria-label="Карта України. Відкриті міста є у списку на цій сторінці." />
      <p class="map-note">
        Межі областей © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" aria-label="OpenStreetMap, ліцензія (нова вкладка)">OpenStreetMap</a>, geoBoundaries
      </p>
    </div>
  );
}
