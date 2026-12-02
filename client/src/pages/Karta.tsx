import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PointsPage } from '../../../server/src/contract.ts';
import { CLOSED_CITIES, OPEN_CITIES } from '../core/cities.ts';
import { POINT_TYPE } from '../core/content.ts';
import { setUrl } from '../core/directory.ts';
import { useExtra } from '../core/extras.ts';
import { keepDirectory } from '../core/pwa.ts';
import { navigate } from '../core/router.ts';
import { allows, runtime } from '../core/runtime.ts';
import { useStore } from '../core/store.ts';
import { useData } from '../core/use-data.ts';
import { POINT_ICON } from '../ui/glyphs.ts';
import { MapHold, useKept, useMapSlot } from '../ui/hold.tsx';
import { Icon } from '../ui/icons.tsx';
import { Disabled, LoadError, Note, Prov, Skeleton } from '../ui/parts.tsx';

const PAGE = 12;
const asked = () => OPEN_CITIES.find((c) => c.id === new URLSearchParams(location.search).get('misto'))?.id ?? null;

/** «Карта»: уся Україна, відкрито три міста. Решту видно, але вона пояснює, чому недоступна. */
export default function Karta() {
  const r = useStore(runtime);
  const [id, setId] = useState<string | null>(asked);
  const [closed, setClosed] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [active, setActive] = useState<string | null>(null);
  const head = useRef<HTMLHeadingElement>(null);
  const city = OPEN_CITIES.find((c) => c.id === id);
  const map = useExtra('map-js');
  const rich = r.mode !== 'offline' && allows(r, 'map-js');
  const slot = useMapSlot(rich ? map.status : 'off');
  const hasMap = slot.show;

  const d = useData<PointsPage>(setUrl('help'));
  useEffect(() => keepDirectory(), []);
  const kept = useKept('help', d);
  const items = useMemo(() => (kept.data?.items ?? []).filter((x) => x.settlement === city?.name), [kept.data, city?.name]);
  const count = (name: string) => kept.data?.items.filter((x) => x.settlement === name).length;
  const pick = items.some((x) => x.id === active) ? active : null;

  const go = (next: string | null) => {
    if (next === id) setClosed(null);
    else navigate(next ? `/karta?misto=${next}` : '/karta');
  };
  // Місто завжди береться з адреси: кнопки, меню й «назад» у браузері йдуть одним шляхом.
  useEffect(() => {
    const sync = () => {
      setId(asked());
      setShown(PAGE);
      setActive(null);
      setClosed(null);
    };
    addEventListener('popstate', sync);
    addEventListener('vp-nav', sync);
    return () => {
      removeEventListener('popstate', sync);
      removeEventListener('vp-nav', sync);
    };
  }, []);
  const first = useRef(true);
  useEffect(() => {
    if (!first.current) head.current?.focus({ preventScroll: true });
    first.current = false;
  }, [id]);

  return (
    <div class={`stage ${hasMap ? 'has-map' : 'flat'}${slot.pending ? ' pending' : ''}`}>
      {hasMap && (
        <div class="map-slot">
          {map.status !== 'ready' || !rich ? (
            <MapHold status={rich ? map.status : 'off'} offline={r.mode === 'offline'} />
          ) : city ? (
            <map.mod.default key={city.id} points={items} focus={city} height="var(--map-h)" label={`Карта, ${city.name}`} active={pick} onPick={(x) => { setActive(x); setShown((n) => Math.max(n, items.findIndex((i) => i.id === x) + 1)); }} />
          ) : (
            <map.mod.UkraineMap height="var(--map-h)" onCity={go} onClosed={setClosed} />
          )}
        </div>
      )}
      <div class="stage-over">
        <div class="stage-top">
          <div class="pills" role="group" aria-label="Що показати">
            <button class="pill-b" type="button" aria-pressed={!city} onClick={() => go(null)}>Уся Україна</button>
            {OPEN_CITIES.map((c) => (
              <button key={c.id} class="pill-b" type="button" aria-pressed={city === c} onClick={() => go(c.id)}><Icon name="pin" /> {c.name}</button>
            ))}
          </div>
        </div>
        <div class="stage-left">
          <section class="fcard results">
            <h1 ref={head} tabIndex={-1}>{city ? city.name : 'Карта'}</h1>
            <p class="muted">{city ? `${city.oblast}. Пункти вигадані.` : 'Уся Україна. Докладно відкрито три міста.'}</p>
            <p class="small" role="status">
              {closed && <><b>{closed}</b> ще не відкрито: для цього міста немає вулиць і демо-пунктів.</>}
            </p>
            {slot.note}
            {!hasMap && <Disabled id="map-js" what="Мапа" offline="Мапа недоступна без зв’язку, список нижче працює." />}
            <LoadError error={d.error} hasData={!!kept.data} onRetry={d.reload} />
            {city ? (
              kept.data ? (
                <>
                  {items.length ? (
                    <ul class="lst">
                      {items.slice(0, shown).map((x) => (
                        <li key={x.id} class={x.id === pick ? 'on' : ''} onPointerEnter={hasMap ? () => setActive(x.id ?? null) : undefined}>
                          <span class="gl"><Icon name={x.type ? POINT_ICON[x.type] : 'pin'} /></span>
                          <div>
                            <b>{x.name}</b>
                            <span class="muted">{x.address}</span>
                            <span class="tags">{x.type && <span>{POINT_TYPE[x.type]}</span>}{x.hours && <span>{x.hours}</span>}</span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p class="muted">Пунктів {city.at} в переліку немає.</p>
                  )}
                  {items.length > shown && <p><button class="btn" type="button" onClick={() => setShown(shown + PAGE)}>Показати ще {Math.min(PAGE, items.length - shown)}</button></p>}
                </>
              ) : d.loading ? (
                <div class="wait"><Skeleton lines={8} /></div>
              ) : (
                <p class="muted">Переліку на пристрої ще немає. Він збережеться після першого вдалого завантаження.</p>
              )
            ) : (
              <>
                <h2 class="vh">Відкриті міста</h2>
                <ul class="lst">
                  {OPEN_CITIES.map((c) => (
                    <li key={c.id}>
                      <span class="gl"><Icon name="pin" /></span>
                      <div>
                        <b>{c.name}</b>
                        <span class="muted">{c.oblast}</span>
                        {kept.data && <span class="muted">Пунктів допомоги: {count(c.name)}</span>}
                      </div>
                      <div class="acts">
                        <button class="call" type="button" onClick={() => go(c.id)}><Icon name="arrow" /> Відкрити<span class="vh"> {c.name}</span></button>
                      </div>
                    </li>
                  ))}
                </ul>
                <Note kind="off" icon="info">Решту України видно, але вона ще не відкрита: для інших міст немає вулиць і демо-пунктів.</Note>
                <details>
                  <summary>Ще не відкрито: {CLOSED_CITIES.length}</summary>
                  <p class="muted">{CLOSED_CITIES.map((c) => c.name).join(', ')}.</p>
                </details>
              </>
            )}
            <Prov data={kept.data} fetchedAt={kept.fetchedAt} fromCache={kept.fromCache} />
          </section>
        </div>
      </div>
    </div>
  );
}
