import { useEffect, useState } from 'preact/hooks';
import { MODE_LABEL } from '../adaptive/config.ts';
import type { ModeChoice, UserProfile } from '../adaptive/types.ts';
import { toUrl } from '../core/base.ts';
import { announce } from '../core/bus.ts';
import { wipeLocal } from '../core/db.ts';
import { download } from '../core/export.ts';
import { buildIcs, LEAD_MIN } from '../core/ics.ts';
import { config, switchConfig, type ConfigId } from '../core/params.ts';
import { disableReminders, enableReminders, latestSchedule, reminders, startReminders, watchPermission } from '../core/reminders.ts';
import { runtime } from '../core/runtime.ts';
import { patchSettings, resetSettings, settings } from '../core/settings.ts';
import { useStore } from '../core/store.ts';
import { outbox, pendingCount } from '../core/sync-runtime.ts';
import { asOf, hhmm, kyivNow, plural } from '../core/time.ts';
import { AddressPicker, Note, Prov } from '../ui/parts.tsx';

type Option<T extends string> = [value: T, title: string, hint: string];
const MODES: Option<ModeChoice>[] = [
  ['auto', 'Авто', 'Режим обирає метод за станом мережі, заряду та пристрою.'],
  ['full', 'Повний', 'Мапа, ілюстрації, фото, часті оновлення.'],
  ['lite', 'Полегшений', 'Текст і форми. Мінімум трафіку.'],
  ['economy', 'Енергоощадний', 'Без анімацій, оновлення не частіше ніж раз на 5 хвилин.'],
];
const PROFILES: Option<UserProfile>[] = [
  ['auto', 'Звичайний', 'Заряд враховується, якщо браузер його повідомляє.'],
  ['economy', 'Берегти заряд', 'Діє й тоді, коли заряд невідомий.'],
  ['performance', 'Не обмежувати', 'Економія вмикається лише за критичного заряду.'],
];
const CONFIGS: Option<ConfigId>[] = [
  ['adaptive', 'adaptive', 'Запропонований метод.'],
  ['lite-cache', 'lite-cache', 'Статичний полегшений інтерфейс із кешем і чернетками.'],
  ['full', 'full', 'Статичний повний інтерфейс без адаптації, кешу й чернеток.'],
];

function Radios<T extends string>(p: { name: string; legend: string; items: Option<T>[]; value: T; onChange: (v: T) => void; lead?: string }) {
  return (
    <fieldset class="stack-s">
      <legend>
        <h2>{p.legend}</h2>
      </legend>
      {p.lead && <p class="muted">{p.lead}</p>}
      <div class="opts">
      {p.items.map(([v, title, hint]) => (
        <label key={v} class="opt">
          <input type="radio" name={p.name} checked={p.value === v} onChange={() => p.onChange(v)} />
          <span>
            <b>{title}</b>
            <span class="hint">{hint}</span>
          </span>
        </label>
      ))}
      </div>
    </fieldset>
  );
}

type FileResult = { kind: 'ok' | 'info' | 'err'; text: string };

/** Календар не залежить від застосунку, тому стоїть першим; сповіщення лише за згодою. */
function OutageReminders({ queue }: { queue: string | null }) {
  const r = useStore(reminders);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<FileResult | null>(null);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    watchPermission();
    startReminders();
  }, []);
  useEffect(() => setFile(null), [queue]);

  const save = async () => {
    if (!queue || busy) return;
    setBusy(true);
    setFile(null);
    try {
      const d = await latestSchedule(queue);
      const { text, events } = buildIcs(d.data, { now: Date.now(), fetchedAt: d.fetchedAt });
      const stamp = `Графік станом на ${asOf(d.fetchedAt)}${d.fromCache ? ', збережена копія' : ''}.`;
      if (!events.length) return setFile({ kind: 'info', text: `У наявному графіку немає майбутніх відключень, файл не створено. ${stamp}` });
      download(`kompas-cherha-${queue}.ics`, text, 'text/calendar');
      setFile({ kind: 'ok', text: `Файл черги ${queue} створено: ${events.length} ${plural(events.length, 'подія', 'події', 'подій')}. ${stamp}` });
    } catch (e) {
      setFile({ kind: 'err', text: `Файл не створено. ${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  const toggle = (yes: boolean) => {
    if (!yes) {
      setAsked(false);
      return disableReminders();
    }
    void enableReminders().then(() => setAsked(true));
  };

  const on = r.on && r.permission === 'granted';
  return (
    <section class="stack" aria-labelledby="rem-h">
      <h2 id="rem-h">Нагадування про відключення</h2>
      <Prov text="За графіком, можливі зміни" />
      <div class="cols">
        <div class="stack">
          <h3>Файл календаря</h3>
          <p>
            Відключення {queue ? `черги ${queue}` : 'вашої черги'} на найближчі дні, нагадування за {LEAD_MIN} хв до кожного. Працює без «Компаса» й без зв’язку.
          </p>
          <p class="muted small">
            Події не оновлюються самі: якщо графік зміниться, завантажте файл знову й видаліть старі. Деякі календарі замінюють нагадування власними.
          </p>
          {queue ? (
            <p>
              <button class="btn" type="button" aria-busy={busy} onClick={() => void save()}>
                {busy ? 'Готуємо файл…' : 'Завантажити .ics'}
              </button>
            </p>
          ) : (
            <p class="muted">Спершу оберіть адресу або чергу в розділі «Адреса».</p>
          )}
          <div role="status">
            {file && (
              <Note kind={file.kind}>
                <span>{file.text}</span>
              </Note>
            )}
          </div>
        </div>

        <div class="stack">
          <h3>Сповіщення на цьому пристрої</h3>
          <p>За {LEAD_MIN} хв до відключення за графіком. Про можливі відключення сповіщень немає.</p>
          <ul class="stack-s" id="rem-limits" style={{ listStyle: 'disc', paddingInlineStart: '1.2rem' }}>
            <li>Надходять, лише доки «Компас» відкритий у вкладці або запущений як встановлений застосунок. Після закриття не надходять: сервер їх не надсилає.</li>
            <li>Телефон або комп’ютер може приспати згорнутий застосунок чи фонову вкладку. Тоді сповіщення запізниться або не прийде.</li>
            <li>Якщо браузер вивантажив вкладку або застосунок закрито, сповіщення відновляться, коли ви знову відкриєте «Компас».</li>
            <li>Графік звіряється із сервером раз на годину й перед сповіщенням. Без зв’язку береться збережений, тож недавньої зміни «Компас» може не знати.</li>
          </ul>
          {r.permission === 'unsupported' ? (
            <p class="muted">Цей браузер тут не показує сповіщень. На iPhone вони доступні лише застосунку, доданому на початковий екран. Скористайтеся файлом календаря.</p>
          ) : (
            <label class="check">
              <input
                type="checkbox"
                checked={on}
                aria-describedby="rem-limits"
                onChange={(e) => toggle(e.currentTarget.checked)}
              />
              <span>Сповіщати мене за {LEAD_MIN} хв до відключення</span>
            </label>
          )}
          <div class="stack" role="status">
            {r.permission === 'denied' && (
              <Note>
                <span>Браузер заборонив сповіщення для «Компаса». Дозволити їх можна лише в налаштуваннях сайту в браузері.</span>
              </Note>
            )}
            {asked && r.permission === 'default' && <p class="muted">Дозволу не надано, сповіщення вимкнено. Можна спробувати ще раз.</p>}
            {on && (
              <p class="muted">
                {!queue
                  ? 'Сповіщати поки немає про що: оберіть адресу або чергу.'
                  : !r.ready
                    ? 'Перевіряємо графік…'
                    : r.problem === 'no-schedule'
                      ? 'Графік цієї черги завантажити не вдалося, тому сповіщень поки немає. «Компас» спробує ще раз сам.'
                      : r.next
                        ? `Наступне сповіщення: ${asOf(r.next.at)}, про відключення черги ${r.next.event.queue} о ${hhmm(kyivNow(r.next.event.startAt).minute)}.`
                        : 'У наявному графіку наступних відключень немає.'}
              </p>
            )}
            {on && r.problem === 'not-shown' && (
              <Note kind="err">
                <span>Останнє сповіщення браузер не показав. Надійніше скористатися файлом календаря.</span>
              </Note>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

export default function SettingsPage() {
  const s = useStore(settings);
  const r = useStore(runtime);
  const n = pendingCount(useStore(outbox));
  const [usage, setUsage] = useState<string | null>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    void navigator.storage?.estimate?.().then((e) => setUsage(e.usage ? `${(e.usage / 1048576).toFixed(1)} МБ` : null));
    void navigator.storage?.persisted?.().then(setPersisted);
  }, []);

  const clearCache = async () => {
    for (const k of await caches.keys()) if (k.startsWith('vp-data')) await caches.delete(k);
    announce('Довідкові дані видалено з кешу.');
  };
  const wipe = async () => {
    await wipeLocal();
    disableReminders();
    resetSettings();
    await clearCache();
    location.assign(toUrl('/nalashtuvannia'));
  };

  return (
    <div class="stack-l settings">
      <div class="page-head">
        <div>
          <h1 tabIndex={-1}>Налаштування</h1>
          <p class="lead">Зараз діє: {MODE_LABEL[r.mode].toLowerCase()}.</p>
          {r.x.b.value !== null && r.x.b.value <= 0.1 && (
            <p>
              Заряд {Math.round(r.x.b.value * 100)} %. Збережене на пристрої можна читати лише текстом на чорному екрані:{' '}
              <a href="/minimum" style={{ display: 'inline-flex', alignItems: 'center', minHeight: '2.75rem' }}>відкрити «Мінімум»</a>
            </p>
          )}
        </div>
      </div>
      <div class="cols">
        <div class="stack">
          <Radios name="mode" legend="Режим інтерфейсу" items={MODES} value={s.choice} onChange={(choice) => patchSettings({ choice })} />
          {r.last?.choiceRejected && (
            <Note kind="wait" role="status">
              Обраний режим зараз не застосовано: {r.last.choiceRejected}.
            </Note>
          )}
        </div>
        <div>
          <Radios
            name="profile"
            legend="Енергетичний профіль"
            items={PROFILES}
            value={s.profile}
            onChange={(profile) => patchSettings({ profile })}
          />
        </div>
      </div>

      <div class="cols">
      <div class="stack-l">
      <section class="stack">
        <h2>Адреса</h2>
        {s.address && (
          <p>
            {s.address.label}, черга {s.address.queue}
          </p>
        )}
        <AddressPicker />
        {s.saved.length > 0 && (
          <p>
            <button class="btn" type="button" onClick={() => patchSettings({ saved: [], address: null, queue: null })}>
              Видалити збережені адреси
            </button>
          </p>
        )}
      </section>

      <section class="stack">
        <h2>Дані на пристрої</h2>
        <p>
          {usage ? `Зайнято ${usage}. ` : ''}
          {persisted === null
            ? ''
            : persisted
              ? 'Браузер обіцяє не очищати сховище сам.'
              : 'Браузер може очистити сховище, якщо бракуватиме місця.'}
        </p>
        <p class="row">
          <button class="btn" type="button" onClick={() => void clearCache()}>
            Очистити кеш довідкових даних
          </button>
          <button class="btn danger" type="button" onClick={() => setConfirming(true)}>
            Видалити локальні дані
          </button>
        </p>
        {confirming && (
          <Note kind="err" role="alert">
            <b>Видалити чернетки, чергу, історію звернень і налаштування?</b>
            {n > 0 && (
              <span>
                Ще не передано: {n} {plural(n, 'операція', 'операції', 'операцій')}. Їх буде втрачено.
              </span>
            )}
            <span class="row">
              <button class="btn danger" type="button" onClick={() => void wipe()}>
                Так, видалити
              </button>
              <button class="btn" type="button" onClick={() => setConfirming(false)}>
                Лишити
              </button>
            </span>
          </Note>
        )}
      </section>
      </div>

      <section class="stack">
        <Radios name="config" legend="Конфігурація для порівняння" items={CONFIGS} value={config} onChange={(c) => switchConfig(c)} />
        <p class="muted small">Зміна перезавантажує сторінку. Те саме робить параметр ?config=full, lite-cache або adaptive.</p>
      </section>
      </div>

      <OutageReminders queue={s.queue} />
    </div>
  );
}
