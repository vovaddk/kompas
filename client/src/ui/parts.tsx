import type { ComponentChildren } from 'preact';
import { useEffect, useId, useState } from 'preact/hooks';
import type { DemoAddress, Provenance } from '../../../server/src/contract.ts';
import { MODE_LABEL } from '../adaptive/config.ts';
import { OP_STATUS } from '../core/content.ts';
import { searchAddresses } from '../core/addresses.ts';
import { allows, override, runtime } from '../core/runtime.ts';
import { chooseAddress, patchSettings, settings, type SavedAddress } from '../core/settings.ts';
import { useStore } from '../core/store.ts';
import { asOf } from '../core/time.ts';
import type { OpStatus } from '../sync/types.ts';
import { Icon } from './icons.tsx';

/** Плашка «демо-дані» з джерелом і часом, за який дані справді отримано. */
export function Prov(p: { data?: Provenance | null; fetchedAt?: number | null; fromCache?: boolean; text?: string }) {
  return (
    <p class="prov">
      <span class="demo">демо-дані</span>
      {p.text && <span>{p.text}</span>}
      {p.data && <span>Джерело: {p.data.source}</span>}
      {p.fetchedAt ? (
        <span class="num">
          станом на {asOf(p.fetchedAt)}
          {p.fromCache ? ', збережена копія' : ''}
        </span>
      ) : null}
    </p>
  );
}

export function Note(p: { kind?: 'info' | 'wait' | 'err' | 'off' | 'ok'; icon?: string; children: ComponentChildren; role?: 'alert' | 'status' }) {
  const icon = p.icon ?? { info: 'info', wait: 'clock', err: 'alert', off: 'nowifi', ok: 'check' }[p.kind ?? 'info'];
  return (
    <div class={`note ${p.kind ?? ''}`} role={p.role}>
      <Icon name={icon} />
      <div>{p.children}</div>
    </div>
  );
}

const OP_STYLE: Record<OpStatus, [string, string]> = {
  saved: ['', 'device'],
  queued: ['wait', 'clock'],
  sending: ['wait', 'send'],
  accepted: ['ok', 'check'],
  error: ['err', 'alert'],
  conflict: ['err', 'alert'],
  cancelled: ['', 'x'],
};
export function OpPill({ status, number }: { status: OpStatus; number?: string }) {
  const [cls, icon] = OP_STYLE[status];
  return (
    <span class={`pill ${cls}`} data-op-status={status}>
      <Icon name={icon} />
      {OP_STATUS[status]}
      {status === 'accepted' && number ? ` № ${number}` : ''}
    </span>
  );
}

export const Skeleton = ({ lines = 3 }: { lines?: number }) => (
  <div class="stack-s" aria-hidden="true">
    {Array.from({ length: lines }, (_, i) => (
      <div class="skel" key={i} style={{ width: `${92 - ((i * 23) % 45)}%` }} />
    ))}
  </div>
);

/** Вимкнена функція не зникає мовчки: пояснюємо причину й даємо ввімкнути. */
export function Disabled({ id, what, offline }: { id: string; what: string; offline?: string }) {
  const r = useStore(runtime);
  if (allows(r, id)) return null;
  if (r.mode === 'offline')
    return (
      <p class="off-note">
        <Icon name="nowifi" /> <span>{offline ?? `${what}: недоступно без зв’язку.`}</span>
      </p>
    );
  return (
    <p class="off-note">
      <Icon name="info" />
      <span>
        {what}: вимкнено, діє режим «{MODE_LABEL[r.mode].toLowerCase()}».
      </span>
      <button class="btn quiet" type="button" onClick={() => override(id)}>
        Увімкнути тут
      </button>
    </p>
  );
}

export function LoadError({ error, hasData, onRetry }: { error: string | null; hasData: boolean; onRetry: () => void }) {
  if (!error) return null;
  return (
    <Note kind={hasData ? 'off' : 'err'} role="status">
      <span>{hasData ? 'Оновити не вдалося. Показано копію, отриману раніше.' : error}</span>
      <button class="btn" type="button" onClick={onRetry}>
        <Icon name="sync" /> Спробувати ще раз
      </button>
    </Note>
  );
}

/** Адреса визначає чергу. Збережені адреси працюють без мережі. */
export function AddressPicker({ onDone, focus }: { onDone?: () => void; focus?: boolean }) {
  const s = useStore(settings);
  const id = useId();
  const [q, setQ] = useState('');
  // Вибір, відкритий кнопкою зі шапки, бере фокус: інакше до нього довелося б пройти все меню.
  useEffect(() => {
    if (focus) document.getElementById(`${id}-q`)?.focus();
  }, []);
  const [found, setFound] = useState<DemoAddress[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (q.trim().length < 3) {
      setFound(null);
      return;
    }
    const t = setTimeout(() => {
      searchAddresses(q).then(
        (items) => {
          setFound(items);
          setError(null);
        },
        (e: Error) => setError(e.message),
      );
    }, 350);
    return () => clearTimeout(t);
  }, [q]);
  const pick = (a: SavedAddress) => {
    chooseAddress(a);
    setQ('');
    onDone?.();
    // Фокус не має падати на body: переходимо до відповіді про світло.
    requestAnimationFrame(() => document.querySelector<HTMLElement>('main h1')?.focus());
  };
  return (
    <div class="stack">
      <div class="field">
        <label for={`${id}-q`}>Адреса</label>
        <input id={`${id}-q`} class="input" type="search" autocomplete="off" spellcheck={false} value={q} aria-describedby={`${id}-h`} onInput={(e) => setQ(e.currentTarget.value)} />
        <span class="hint" id={`${id}-h`}>
          Введіть місто або вулицю, наприклад «Львів» чи «Калинова». Адреси вигадані.
        </span>
      </div>
      <div aria-live="polite" class="stack-s">
        {error && <Note kind="err">{error} Оберіть чергу зі списку нижче.</Note>}
        {found && !found.length && <p class="muted">Такої адреси в демо-даних немає.</p>}
        {found?.length ? (
          <ul class="stack-s">
            {found.map((a) => (
              <li key={a.id}>
                <button class="btn" type="button" style={{ width: '100%', justifyContent: 'space-between' }} onClick={() => pick(a)}>
                  <span>{a.label}</span> <span class="muted num">черга {a.queue}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {s.saved.length > 0 && !found && (
        <div class="field">
          <span class="label">Збережені адреси</span>
          <div class="chips">
            {s.saved.map((a) => (
              <button key={a.id} class="chip" type="button" aria-pressed={s.address?.id === a.id} onClick={() => pick(a)}>
                {a.label}
              </button>
            ))}
          </div>
        </div>
      )}
      <div class="field">
        <label for={`${id}-queue`}>Або одразу черга</label>
        <select
          id={`${id}-queue`}
          class="input"
          style={{ maxWidth: '16rem' }}
          value={s.queue ?? ''}
          onChange={(e) => {
            patchSettings({ queue: e.currentTarget.value || null, address: null });
            if (e.currentTarget.value) onDone?.();
          }}
        >
          <option value="">Не обрано</option>
          {['1', '2', '3', '4', '5', '6'].flatMap((n) => [`${n}.1`, `${n}.2`]).map((x) => (
            <option key={x} value={x}>
              Черга {x}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

/** Єдина ввічлива жива область для всього застосунку. */
export function useTick(ms: number) {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}
