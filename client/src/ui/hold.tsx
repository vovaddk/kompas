import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { config } from '../core/params.ts';
import { runtime } from '../core/runtime.ts';
import { settings } from '../core/settings.ts';
import { useStore } from '../core/store.ts';
import { Icon } from './icons.tsx';
import { Disabled } from './parts.tsx';

type Got<T> = { data: T | null; fetchedAt: number | null; fromCache: boolean };
const NOTHING = { data: null, fetchedAt: null, fromCache: false };
/**
 * Зміна режиму міняє лише подробиці запиту: доки нова відповідь у дорозі, лишається попередня разом зі своїм часом.
 * Об'єкт, отриманий для іншого ключа (іншої адреси чи типу), під новим ключем не показується ніколи.
 */
export function useKept<T>(key: string, d: Got<T>): Got<T> {
  const last = useRef<(Got<T> & { key: string }) | null>(null);
  const prev = last.current;
  if (d.data && !(prev && prev.data === d.data && prev.key !== key)) last.current = { key, data: d.data, fetchedAt: d.fetchedAt, fromCache: d.fromCache };
  return last.current?.key === key ? last.current : NOTHING;
}

const WIDE = '(min-width: 75rem)';
/** Перша сторінка після відкриття застосунку: режим ще уточнюється. */
let fresh = true;
const WAIT_MS = 250;
type Status = 'off' | 'loading' | 'failed' | 'ready';
/**
 * Місце мапи. На широкому екрані воно є завжди (крім головної, де замість мапи стоять рядки плаката). На вузькому мапа, дозволена вже після показу сторінки,
 * чекає натискання: вставлена згори, вона зсунула б те, що людина читає.
 */
export function useMapSlot(status: Status, keepWide = true): { show: boolean; note: ComponentChildren; pending: boolean } {
  const now = useRef(status);
  now.current = status;
  // Операцію сторінки застосунок задає одразу після першого малювання: рішення фіксуємо вже після неї.
  const [early, setEarly] = useState<boolean | null>(null);
  // Лише коли режим обирає метод: до рішення вміст стоїть невидимий, тож не стрибає, якщо мапа дозволена.
  const [waits] = useState(() => fresh && keepWide && !matchMedia(WIDE).matches && config === 'adaptive' && settings.get().choice === 'auto');
  const [opened, setOpened] = useState(false);
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  const asked = useStore(runtime, (r) => r.overrides.has('map-js'));
  useEffect(() => {
    const t = setTimeout(() => setEarly(now.current !== 'off'), waits ? WAIT_MS : 0);
    fresh = false;
    const q = matchMedia(WIDE);
    const on = () => setWide(q.matches);
    q.addEventListener('change', on);
    return () => {
      clearTimeout(t);
      q.removeEventListener('change', on);
    };
  }, []);
  const usable = status === 'loading' || status === 'ready';
  // На головній мапа стоїть під плакатом: доки сторінку не гортали, вона з'являється сама й нічого не зсуває.
  const late = early === false && !keepWide && (status === 'loading' || status === 'ready');
  useEffect(() => {
    if (late && scrollY < 40) setOpened(true);
  }, [late]);
  const show = (wide && keepWide) || (usable && (early !== false || opened || asked));
  const pending = waits && early === null && !(status === 'loading' || status === 'ready');
  if (show || status === 'off') return { show, note: null, pending };
  return {
    show,
    pending,
    note: (
      <p class="off-note">
        <Icon name={usable ? 'pin' : 'info'} />
        <span>{usable ? 'Зв’язок дозволяє мапу.' : 'Мапу завантажити не вдалося, список працює.'}</span>
        {usable && <button class="btn quiet" type="button" onClick={() => setOpened(true)}>Показати мапу</button>}
      </p>
    ),
  };
}

/** Порожня градусна сітка на місці мапи, з поясненням, чому її немає. */
export function MapHold({ status, offline }: { status: Status; offline: boolean }) {
  const why = offline ? 'Мапа недоступна без зв’язку, список поруч працює.' : status === 'failed' ? 'Мапу завантажити не вдалося, список поруч працює.' : null;
  return (
    <div class="map-hold">
      {(why || status === 'off') && (
        <div class="map-why">
          {why ? (
            <p class="off-note">
              <Icon name={offline ? 'nowifi' : 'info'} /> <span>{why}</span>
            </p>
          ) : (
            <Disabled id="map-js" what="Мапа" />
          )}
        </div>
      )}
    </div>
  );
}
