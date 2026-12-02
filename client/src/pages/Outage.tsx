import { useEffect, useRef, useState } from 'preact/hooks';
import type { OutageSchedule } from '../../../server/src/contract.ts';
import { POLL_MS } from '../adaptive/config.ts';
import { announce } from '../core/bus.ts';
import { loadExtra, useExtra } from '../core/extras.ts';
import { allows, runtime } from '../core/runtime.ts';
import { settings } from '../core/settings.ts';
import { useStore } from '../core/store.ts';
import { asOf, dayTitle, duration, hhmm, kyivNow } from '../core/time.ts';
import { useData } from '../core/use-data.ts';
import { editAddress } from '../ui/edit-address.ts';
import { Icon } from '../ui/icons.tsx';
import { AddressPicker, Disabled, LoadError, Note, Prov } from '../ui/parts.tsx';
import { Places } from '../ui/Places.tsx';
import { PowerPanel } from '../ui/PowerPanel.tsx';

/** Плакат для під'їзду. Код друку завантажується за натисканням; у легких режимах кнопка спершу пояснює, чому вимкнено. */
function PrintButton({ schedule, fetchedAt }: { schedule: OutageSchedule; fetchedAt: number | null }) {
  const on = useStore(runtime, (r) => r.mode === 'full' || allows(r, 'print-poster'));
  const [why, setWhy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Пояснення зникає разом зі своєю кнопкою: фокус повертається до друку.
    if (on && why) {
      setWhy(false);
      btn.current?.focus();
    }
  }, [on]);
  const print = async () => {
    setBusy(true);
    let text: string | null;
    try {
      const poster = await loadExtra('print-poster');
      text = await poster.printPoster({ schedule, fetchedAt, address: settings.get().address });
    } catch {
      text = 'Плакат скласти не вдалося. Спробуйте ще раз, коли з’явиться зв’язок.';
    }
    setBusy(false);
    setNote(text);
    if (text) announce(text);
  };
  return (
    <>
      <button ref={btn} class="btn" type="button" aria-disabled={busy} aria-expanded={on ? undefined : why} onClick={() => (on ? busy || void print() : setWhy(!why))}>
        <Icon name="doc" /> {busy ? 'Складаємо плакат…' : 'Надрукувати для під’їзду'}
      </button>
      {!on && why && <Disabled id="print-poster" what="Плакат для друку" offline="Плакат для друку: без зв’язку його не завантажити. Графік на сторінці можна переписати." />}
      {note && <p class="small">{note}</p>}
    </>
  );
}

export default function Outage() {
  const s = useStore(settings);
  const mode = useStore(runtime, (r) => r.mode);
  const editing = useStore(editAddress);
  useEffect(() => () => editAddress.set(false), []);
  // Запитуються дані лише обраної черги.
  const d = useData<OutageSchedule>(s.queue ? `/api/outages?queue=${encodeURIComponent(s.queue)}` : null, { poll: true });
  const scale = useExtra('day-scale');
  const { date, minute } = kyivNow();
  const ready = !!d.data;
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (ready) performance.mark('outage-schedule-ready');
  }, [ready]);

  const poll = POLL_MS[mode];
  const picker = (
    <section class="panel stack" aria-label="Вибір адреси">
      <AddressPicker focus={!!s.queue} onDone={() => editAddress.set(false)} />
      {s.queue && <p><button class="btn quiet" type="button" onClick={() => editAddress.set(false)}>Лишити як є</button></p>}
    </section>
  );
  return (
    <div class="stack-l">
      <PowerPanel
        schedule={d.data}
        fetchedAt={d.fetchedAt}
        loading={!!s.queue && !d.data && d.loading}
        strip={s.queue && scale.status === 'ready' ? scale.mod.DayStrip : null}
        list
        head={
          <div class="power-kicker">
            <h1 tabIndex={-1}>Графік відключень</h1>
            {s.queue && <span>черга {s.queue}</span>}
          </div>
        }
        before={
          <>
            <LoadError error={d.error} hasData={ready} onRetry={d.reload} />
            {editing && s.queue && picker}
          </>
        }
        after={!s.queue && picker}
        noStrip={scale.status === 'ready' ? null : scale.status === 'failed' ? <p class="off-note"><Icon name="info" /> <span>Шкалу доби завантажити не вдалося, інтервали вище.</span></p> : <Disabled id="day-scale" what="Шкала доби" />}
        fallback={
          s.queue
            ? { title: 'Графіка немає', text: 'Графіка цієї черги на пристрої немає. Оберіть іншу або спробуйте ще раз, коли з’явиться зв’язок.' }
            : { title: 'Чи є світло у вас', text: 'Оберіть адресу або чергу, щоб побачити свій графік.' }
        }
        foot={
          s.queue && (
            <div class="row between">
              <Prov data={d.data} fetchedAt={d.fetchedAt} fromCache={d.fromCache} />
              <p class="muted small">
                {poll === null
                  ? 'Автооновлення зупинено: немає зв’язку. Показано останній збережений графік.'
                  : `Оновлюється автоматично раз на ${duration(poll / 60_000)}.`}
              </p>
            </div>
          )
        }
      >
        {s.queue && (
          <button class="k" type="button" disabled={d.loading} onClick={() => { d.reload(); setRefresh(refresh + 1); }}>
            Оновити графік <Icon name="sync" />
          </button>
        )}
      </PowerPanel>

      {d.data?.incidents.filter((i) => !s.address || i.settlement.split(',')[0] === s.address.settlement).map((i) => (
        <Note kind="wait" key={i.id} icon="alert">
          <b>{i.title}</b>
          <span>{i.settlement}, з {asOf(i.startedAt)}.</span>
          <span>{i.restoreEta ? `Орієнтовне відновлення: ${asOf(i.restoreEta)}.` : 'Час відновлення ще не визначено.'}</span>
        </Note>
      ))}

      <Places queue={s.queue} current={d} refresh={refresh} />

      {d.data && (
        <section class="sec">
          <div class="sec-head">
            <h2>Найближчі дні</h2>
            <PrintButton schedule={d.data} fetchedAt={d.fetchedAt} />
          </div>
          <div class="stack">
          {scale.status === 'ready' ? (
            <scale.mod.default days={d.data.days} today={date} minute={minute} />
          ) : (
              <div class="day-rows">
                {d.data.days.map((day) => (
                  <div key={day.date} class="day-row">
                    <h3>{day.date === date ? 'Сьогодні' : dayTitle(day.date)}</h3>
                    {day.intervals.length ? (
                      <ul class="intervals">
                        {day.intervals.map((i) => {
                          const now = day.date === date && i.from <= minute && minute < i.to;
                          return (
                            <li key={i.from} class={now ? 'now' : ''}>
                              <span>{hhmm(i.from)}–{hhmm(i.to)}</span>
                              <span>{i.kind === 'outage' ? 'без світла' : 'можливе відключення'}{now ? ', зараз' : ''}</span>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p class="muted">Відключень не заплановано.</p>
                    )}
                  </div>
                ))}
              </div>
          )}
          </div>
        </section>
      )}
      <p class="muted small">Графік вигаданий і не повторює даних жодного оператора. Справжнє джерело підключається через інтерфейс OutageProvider.</p>
    </div>
  );
}
