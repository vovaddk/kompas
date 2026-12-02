import { useEffect, useRef, useState } from 'preact/hooks';
import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './map.css';
import type { LatLng, Point } from '../../../server/src/contract.ts';
import { on } from '../core/bus.ts';
import { side } from '../ui/Distance.tsx';
import { POINT_ICON } from '../ui/glyphs.ts';
import { iconPath } from '../ui/icons.tsx';
import { BORDER, FORESTS, LANES, RIVERS, ROADS, TOWNS } from './basemap.ts';
import { CITY, citySvg, UNITS_PER_M } from './city.ts';
import { boundsOf, cityAt, inCity, streetsSvg } from './streets.ts';
export { NowCard } from './NowCard.tsx';
export { UkraineMap } from './UkraineMap.tsx';

type Pin = Partial<Point> & { icon?: string };
type Props = { points: Pin[]; center?: LatLng | null; /** Місто, яке показати без адреси. */ focus?: LatLng; /** Точки по всій області: кадр охоплює їх усі. */ region?: boolean; height: string; label: string; active?: string | null; onPick?: (id: string) => void };

const TEAR = 'M0 10C-26-18-28-32-28-40a28 28 0 0 1 56 0c0 8-2 22-28 50z';
const M_PER_LAT = 111_200;
/** Обласний центр: запасний осередок мапи. */
const HOME: LatLng = { lat: TOWNS[0]![1], lng: TOWNS[0]![2] };
/** Поле навколо однієї точки, щоб кадр міста не впирався в неї найбільшим масштабом. */
const spread = (pts: [number, number][]): [number, number][] =>
  pts.length > 1 ? [] : pts.flatMap(([a, b]) => [[a - 0.006, b - 0.009], [a + 0.006, b + 0.009]] as [number, number][]);
const km = (a: LatLng, b: LatLng) => (Math.hypot(a.lat - b.lat, (a.lng - b.lng) * Math.cos((a.lat * Math.PI) / 180)) * M_PER_LAT) / 1000;

/** Екран, на якому картки лежать над мапою ліворуч і праворуч. */
const wide = () => matchMedia('(min-width: 75rem)').matches;

/** Вільне від карток поле мапи, у пікселях від її лівого краю. Без карток — запасні відступи. */
function freeBand(el: HTMLElement): { left: number; right: number } {
  const w = wide();
  const box = el.getBoundingClientRect();
  const stage = el.closest('.stage');
  const at = (sel: string) => {
    const r = w ? stage?.querySelector(sel)?.getBoundingClientRect() : undefined;
    return r && r.width > 0 ? r : undefined;
  };
  const l = at('.stage-left');
  const r = at('.stage-right');
  return {
    left: l ? Math.max(45, l.right - box.left + 24) : w ? 500 : 45,
    right: r ? Math.max(45, box.right - r.left + 24) : w ? Math.min(400, el.offsetWidth * 0.2) : 45,
  };
}

/** Місто зі справжніми вулицями поза намальованою областю, у якому лежить точка. */
const farCity = (p?: Partial<LatLng> | null) => {
  const c = p?.lat !== undefined && p.lng !== undefined ? cityAt(p as LatLng) : undefined;
  return c?.far ? c : undefined;
};
const middle = ({ box: b }: NonNullable<ReturnType<typeof cityAt>>): LatLng => ({ lat: (b.s + b.n) / 2, lng: (b.w + b.e) / 2 });

/**
 * Мапа на локальній підкладці: жодних тайлів і запитів до сторонніх серверів.
 * У містах зі списку streets.ts вулиці справжні (OpenStreetMap), в інших намальовані.
 * Усі точки продубльовано списком, тому для клавіатури й скринридера мапа не обов'язкова.
 */
export default function MapView({ points, center, focus, region, height, label, active, onPick }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const lead = useRef<L.LayerGroup | null>(null);
  const refit = useRef<() => void>(() => undefined);
  const rescale = useRef<() => void>(() => undefined);
  const moved = useRef(false);
  const seen = useRef('');
  const pins = useRef(new Map<string, L.Marker>());
  const picked = useRef(onPick);
  picked.current = onPick;

  useEffect(() => {
    const m = L.map(ref.current!, { zoomControl: false, minZoom: 7, maxZoom: 16, zoomSnap: 0.1, zoomDelta: 1, attributionControl: false, scrollWheelZoom: false, zoomAnimation: document.documentElement.dataset.mode === 'full' });
    L.control.zoom({ position: 'topright', zoomInTitle: 'Наблизити', zoomOutTitle: 'Віддалити' }).addTo(m);
    // Оглядова підкладка й місто лежать під колами та лініями.
    m.createPane('base').style.zIndex = '150';
    m.createPane('city').style.zIndex = '250';
    const renderer = L.svg({ pane: 'base', padding: 0.4 });
    L.polygon(BORDER, { renderer, className: 'map-land', interactive: false }).addTo(m);
    for (const f of FORESTS) L.polygon(f, { renderer, className: 'map-forest', smoothFactor: 0, interactive: false }).addTo(m);
    for (const r of LANES) L.polyline(r, { renderer, className: 'map-lane', interactive: false }).addTo(m);
    for (const r of RIVERS) L.polyline(r, { renderer, className: 'map-river', interactive: false }).addTo(m);
    for (const r of ROADS) L.polyline(r, { renderer, className: 'map-road case', interactive: false }).addTo(m);
    for (const r of ROADS) L.polyline(r, { renderer, className: 'map-road', interactive: false }).addTo(m);
    for (const [name, lat, lng, big] of TOWNS)
      L.marker([lat, lng], { interactive: false, keyboard: false, icon: L.divIcon({ className: big ? 'map-town big' : 'map-town', html: '', iconSize: [0, 0] }) })
        .bindTooltip(name, { permanent: true, direction: 'bottom', className: 'map-label', offset: [0, 2] })
        .addTo(m);
    m.fitBounds(L.latLngBounds(BORDER), { padding: [8, 8] });
    // Назви міст належать оглядовому масштабу: поруч із вулицями вони зайві.
    // Місто накриває кілька кілометрів навколо: поза ним лишається оглядова підкладка.
    const scale = () => {
      const list = ref.current?.classList;
      list?.toggle('near', m.getZoom() > 11.5 && (real.current ? m.getBounds().intersects(boundsOf(real.current)) : km(where.current, m.getCenter()) < 7.5));
      list?.toggle('real', !!real.current);
    };
    rescale.current = scale;
    m.on('zoomend moveend', scale);
    layer.current = L.layerGroup().addTo(m);
    lead.current = L.layerGroup().addTo(m);
    map.current = m;
    const touch = () => (moved.current = true);
    m.on('dragstart', touch);
    ref.current!.querySelector('.leaflet-control-zoom')?.addEventListener('click', touch);
    const ro = new ResizeObserver(() => {
      m.invalidateSize({ pan: false, animate: false });
      refit.current();
    });
    ro.observe(ref.current!);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);

  // Місто береться за адресою, а без неї за першою точкою списку.
  const placed = points.filter((p) => p.lat !== undefined && p.lng !== undefined);
  const first = placed[0];
  // Огляд області: підкладка намальована лише для неї, а до далекого міста сотні кілометрів порожнього поля.
  // Тому точку з далекого міста показуємо кадром цього міста: вибрану, усі точки в ньому або місто адреси.
  const chosen = placed.find((p) => p.id === active);
  const lone = first && placed.every((p) => farCity(p)?.id === farCity(first)?.id) ? farCity(first) : undefined;
  const allNear = placed.length > 0 && placed.every((p) => !farCity(p));
  const away = !region || center ? undefined : chosen ? farCity(chosen) : (lone ?? (allNear ? undefined : farCity(focus)));
  const base: LatLng = center ?? (region ? (away ? middle(away) : HOME) : (focus ?? (first ? { lat: first.lat!, lng: first.lng! } : HOME)));
  const where = useRef(base);
  where.current = base;
  // Файл міста не завантажився: показуємо намальоване місто з відповідним підписом.
  const [failed, setFailed] = useState('');
  useEffect(() => on('resync', () => setFailed('')), []);
  const found = cityAt(base);
  const town = found?.id === failed ? undefined : found;
  const real = useRef(town);
  real.current = town;
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    // Навколо далекого міста підкладки немає, тому менший масштаб показав би порожнє поле.
    // Не setMinZoom: він запускає анімацію, яка потім перебиває кадр міста.
    m.options.minZoom = town?.far ? 12 : 7;
    m.fire('zoomlevelschange');
    rescale.current();
    if (town) {
      let city: L.SVGOverlay | undefined;
      let live = true;
      town.load().then(
        (d) => live && (city = L.svgOverlay(streetsSvg(d), boundsOf(town), { pane: 'city', className: 'map-city', interactive: false }).addTo(m)),
        () => live && setFailed(town.id),
      );
      return () => {
        live = false;
        city?.remove();
      };
    }
    const half = CITY / 2 / UNITS_PER_M;
    const dLat = half / M_PER_LAT;
    const dLng = dLat / Math.cos((base.lat * Math.PI) / 180);
    const city = L.svgOverlay(citySvg(), [[base.lat - dLat, base.lng - dLng], [base.lat + dLat, base.lng + dLng]], { pane: 'city', className: 'map-city', interactive: false }).addTo(m);
    return () => void city.remove();
  }, town ? [town.id] : [base.lat, base.lng]);

  useEffect(() => {
    const g = layer.current;
    if (!g) return;
    g.clearLayers();
    pins.current.clear();
    const near = points.filter((p) => p.lat !== undefined && p.lng !== undefined);
    for (const p of near) {
      const svg = `<svg viewBox="-32 -70 64 82" aria-hidden="true"><path class="tear" d="${TEAR}"/><path class="gly" transform="translate(-12 -52)" d="${iconPath(p.icon ?? (p.type ? POINT_ICON[p.type] : 'hands'))}"/></svg>`;
      const pin = L.marker([p.lat!, p.lng!], {
        keyboard: false,
        title: p.name ?? '',
        icon: L.divIcon({ className: 'map-pin', html: svg, iconSize: [56, 72], iconAnchor: [28, 61] }),
      })
        .on('click', () => p.id && picked.current?.(p.id))
        .addTo(g);
      if (p.id) pins.current.set(p.id, pin);
    }
    const fit = (box: L.LatLngBounds, maxZoom: number) => {
      const m = map.current;
      const el = ref.current;
      // Користувач сам посунув мапу: кадр більше не чіпаємо.
      if (!m || !el || moved.current) return;
      const w = wide();
      // Картки накривають краї: кадр стає у вільне поле між ними.
      const top = w ? 150 : 225;
      const bottom = w ? 60 : Math.max(20, el.offsetHeight - 360);
      const band = freeBand(el);
      m.fitBounds(box, { paddingTopLeft: [band.left, top], paddingBottomRight: [band.right, bottom], maxZoom, animate: false });
    };
    if (center) {
      // Нова адреса повертає автоматичний кадр.
      const at = `${center.lat},${center.lng}`;
      if (seen.current !== at) moved.current = false;
      seen.current = at;
      // Навколо далекого міста інших точок немає: сусідня область за сотні кілометрів не має тягнути кадр до себе.
      const local = town?.far ? near.filter((p) => inCity(town, p as LatLng)) : near;
      const far = local[3]?.distanceKm ?? 0;
      (far > 2.5 ? [1, 3, 5] : [0.5, 1, 1.5]).forEach((d, i) =>
        L.circle([center.lat, center.lng], { radius: d * 1000, className: i ? 'map-ring' : 'map-ring first', interactive: false })
          .bindTooltip(`${d.toLocaleString('uk')} км`, { permanent: true, direction: 'center', className: 'map-label ring', offset: [0, 0] })
          .addTo(g)
          .getTooltip()
          ?.setLatLng([center.lat + (d * 1000) / M_PER_LAT, center.lng]),
      );
      L.marker([center.lat, center.lng], { interactive: false, keyboard: false, zIndexOffset: 500, icon: L.divIcon({ className: 'map-me', iconSize: [34, 34] }) }).addTo(g);
      // Кадр охоплює місце користувача й найближчі точки: список уже впорядковано за відстанню.
      refit.current = () => fit(L.latLngBounds([[center.lat, center.lng], ...local.slice(0, 5).map((p): [number, number] => [p.lat!, p.lng!])]), 14.6);
    } else if (region) {
      // Інше місто огляду: автоматичний кадр повертається, навіть якщо мапу посували.
      const key = away?.id ?? '';
      if (seen.current !== key) moved.current = false;
      seen.current = key;
      const inside = near.filter((p) => (away ? inCity(away, p as LatLng) : !farCity(p))).map((p): [number, number] => [p.lat!, p.lng!]);
      refit.current = () =>
        away
          ? fit(L.latLngBounds(inside.length ? [...inside, ...spread(inside)] : boundsOf(away)), 14.6)
          : fit(L.latLngBounds(inside.length ? inside : BORDER), 11);
    } else {
      const town = near.filter((p) => km(base, p as LatLng) < 2.2).map((p): [number, number] => [p.lat!, p.lng!]);
      refit.current = () => fit(L.latLngBounds([[base.lat - 0.006, base.lng - 0.009], [base.lat + 0.006, base.lng + 0.009], ...town]), 14.6);
    }
    refit.current();
  }, [points, center?.lat, center?.lng, region, town?.id, away?.id]);

  // Вибрана точка: синя крапля, картка з назвою, пунктир від адреси.
  useEffect(() => {
    const g = lead.current;
    const p = points.find((x) => x.id === active);
    const pin = active ? pins.current.get(active) : undefined;
    if (!g || !p || !pin || p.lat === undefined || p.lng === undefined) return;
    const el = pin.getElement();
    el?.classList.add('active');
    pin.setZIndexOffset(1000);
    if (center) L.polyline([[center.lat, center.lng], [p.lat, p.lng]], { className: 'map-lead', interactive: false }).addTo(g);
    const box = document.createElement('div');
    const b = document.createElement('b');
    b.textContent = p.name ?? '';
    // Серед справжніх вулиць вигадану точку позначено на самій картці.
    if (town && inCity(town, p as LatLng)) b.append(' ', Object.assign(document.createElement('i'), { className: 'map-demo', textContent: 'демо' }));
    const close = p.distanceKm !== undefined && p.distanceKm < 0.05;
    const at = [p.distanceKm === undefined ? p.settlement : close ? 'поруч' : `${p.distanceKm.toLocaleString('uk')} км`, !close && side(center, p)].filter(Boolean).join(', ');
    const more = [p.address, p.hours].filter(Boolean).join(', ');
    const line = document.createElement('span');
    line.textContent = more;
    box.append(b, at, line);
    const spot = map.current!.latLngToContainerPoint([p.lat, p.lng]);
    const w = ref.current?.offsetWidth ?? 0;
    // Картка йде в той бік, де до сусідньої картки сторінки більше місця.
    const band = ref.current ? freeBand(ref.current) : { left: 0, right: 0 };
    const way = !wide() ? 'top' : w - band.right - spot.x < spot.x - band.left ? 'left' : 'right';
    pin.bindTooltip(box, { permanent: true, direction: way, className: 'map-card', offset: way === 'top' ? [0, -48] : [way === 'left' ? -26 : 26, -36] });
    return () => {
      el?.classList.remove('active');
      pin.setZIndexOffset(0);
      pin.unbindTooltip();
      g.clearLayers();
    };
  }, [active, points, center?.lat, center?.lng, town?.id]);

  return (
    <div class="map-box">
      <div ref={ref} class="map" style={{ height }} role="region" aria-label={`${label}. Найближчі точки є у списку на цій сторінці.`} />
      {/* Огляд області намальовано, тому атрибуція стоїть лише там, де видно справжні вулиці. */}
      <p class={town ? 'map-note osm' : 'map-note'}>
        <span class="n-far">Схематична мапа, точки вигадані</span>
        {town && (
          <span class="n-osm">
            Точки вигадані, вулиці © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" aria-label="OpenStreetMap, ліцензія (нова вкладка)">OpenStreetMap</a>
          </span>
        )}
      </p>
    </div>
  );
}
