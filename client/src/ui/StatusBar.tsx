import { MODE_LABEL } from '../adaptive/config.ts';
import { caps, config } from '../core/params.ts';
import { applyUpdate } from '../core/pwa.ts';
import { probe, runtime } from '../core/runtime.ts';
import { useStore } from '../core/store.ts';
import { outbox, pendingCount, sync, syncing } from '../core/sync-runtime.ts';
import { dataStamp } from '../core/data-stamp.ts';
import { ago, plural } from '../core/time.ts';
import { Icon } from './icons.tsx';
import { useTick } from './parts.tsx';

/** Рядок стану: режим, зв'язок, актуальність даних, черга, ручна синхронізація. */
export function StatusBar({ update }: { update: boolean }) {
  const r = useStore(runtime);
  const ops = useStore(outbox);
  const busy = useStore(syncing);
  const stamp = useStore(dataStamp);
  useTick(30_000);
  const n = pendingCount(ops);
  const C = r.x.C.value;
  const L = r.x.L.value;
  return (
    <div class="top hd">
      <div class="bar" role="region" aria-label="Стан сервісу">
        <span class="bar-item" data-testid="mode">
          <Icon name={r.mode === 'offline' ? 'nowifi' : r.mode === 'full' ? 'bulb' : 'leaf'} />
          <b>{MODE_LABEL[r.mode]}</b>
          {config !== 'adaptive' && <span class="wide">(конфігурація {config})</span>}
        </span>
        <span class={`bar-item ${C === false ? 'bad' : ''}`} data-testid="link">
          <span class={`lamp ${C === false ? 'bad' : C ? 'ok' : ''}`} />
          {C === false ? 'немає зв’язку' : C === null ? 'перевіряємо' : 'на зв’язку'}
          {C && L !== null && <span class="wide num">{Math.round(L)} мс</span>}
        </span>
        {stamp !== null && <span class="bar-item num wide">дані {ago(stamp)}</span>}
        <span class={`bar-item ${n ? 'warn' : ''}`} data-testid="queue">
          {n ? (
            <>
              у черзі {n}
              <span class="wide">{plural(n, 'операція', 'операції', 'операцій')}</span>
            </>
          ) : (
            <span class="wide">черга порожня</span>
          )}
        </span>
        <span class="bar-end row">
          {update && (
            <button class="btn quiet" type="button" onClick={applyUpdate}>
              Оновити застосунок
            </button>
          )}
          <button
            class="btn quiet"
            type="button"
            disabled={busy}
            onClick={() => void (caps.outbox ? probe().then(() => sync(true)) : probe())}
          >
            <Icon name="sync" /> <span class="sync-label">{busy ? 'Синхронізація…' : 'Синхронізувати зараз'}</span>
          </button>
        </span>
      </div>
    </div>
  );
}
