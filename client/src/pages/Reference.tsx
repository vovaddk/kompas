import { EMERGENCY, HOTLINE, REQUIRED_BLOCKS } from '../core/content.ts';
import { useExtra } from '../core/extras.ts';
import { Icon } from '../ui/icons.tsx';
import { Disabled, Prov } from '../ui/parts.tsx';

type Topic = { id: string; title: string; art: string; steps: string[] };
/** Увесь текст довідки лежить у файлі сторінки, тому доступний офлайн після першого відкриття застосунку. */
const TOPICS: Topic[] = [
  {
    id: 'blackout',
    art: 'lamp',
    title: 'Коли зникло світло',
    steps: [
      'Вимкніть з розеток техніку, яку не можна залишати без нагляду.',
      'Перевірте графік своєї черги: він збережений у застосунку.',
      'Відкривайте холодильник лише за потреби: закритий тримає холод близько чотирьох годин.',
      'Зарядіть телефон у пункті незламності, якщо лишилося менше 30 %.',
      'Якщо за графіком світло має бути, подайте звернення в категорії «Електропостачання».',
    ],
  },
  {
    id: 'generator',
    art: 'generator',
    title: 'Генератор без небезпеки',
    steps: [
      'Ставте генератор лише надворі, щонайменше за шість метрів від вікон.',
      'Не під’єднуйте його до розетки в стіні: потрібен перемикач, який встановлює електрик.',
      'Заправляйте лише після зупинки та охолодження.',
      'Запаморочення чи головний біль поруч із генератором можуть означати отруєння чадним газом: вийдіть на повітря й телефонуйте 103.',
    ],
  },
  {
    id: 'point',
    art: 'hub',
    title: 'Що взяти до пункту незламності',
    steps: ['Документи та ліки на добу.', 'Зарядний кабель і павербанк.', 'Воду й теплий одяг.', 'Список важливих номерів на папері.'],
  },
  {
    id: 'docs',
    art: 'docs',
    title: 'Вимоги до документів',
    steps: [
      'Фото чи скан має бути чітким: видно всі чотири кути аркуша.',
      'Формати: WebP, JPEG, PNG, PDF, до 8 МБ.',
      'Застосунок не змінює документів. Фото стискається лише з вашої згоди.',
      'Приховайте дані, яких не стосується звернення.',
    ],
  },
  {
    id: 'offline',
    art: 'queue',
    title: 'Як працює застосунок без зв’язку',
    steps: [
      'Форма, довідка й останній графік відкриваються з пам’яті пристрою.',
      'Звернення чекає в черзі й передається, коли сервер відповість.',
      'Номер з’являється лише після підтвердження сервера.',
      'Браузер може очистити локальні дані, тому не відкладайте подання на тижні.',
    ],
  },
];

export default function Reference() {
  const extra = useExtra('reference-extras');
  const Art = extra.status === 'ready' ? extra.mod.TopicArt : null;
  return (
    <div class="stack-l">
      <div class="stack">
        <div class="page-head">
          <div>
            <h1 tabIndex={-1}>Довідка</h1>
            <p class="lead">Увесь розділ доступний без зв’язку.</p>
          </div>
        </div>
        <nav aria-label="Зміст довідки">
          <ul class="chips">
            {TOPICS.map((t) => (
              <li key={t.id}>
                <a class="chip" href={`#${t.id}`}>
                  {t.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <Disabled id="reference-extras" what="Ілюстрації" />
      </div>
      <section class="bleed sky phones stack" aria-labelledby="phones">
        <h2 id="phones">Гарячі лінії</h2>
        <ul class="sos">
          {EMERGENCY.map((e) => (
            <li key={e.number}>
              <a href={`tel:${e.number}`}><b>{e.number}</b> {e.label}</a>
            </li>
          ))}
          <li>
            {/* Номер вигаданий: не посилання, щоб його ніхто не набрав. */}
            <div class="no-tel"><Icon name="info" /> <span>Гаряча лінія прототипу<br />{HOTLINE.label}</span></div>
          </li>
        </ul>
      </section>
      {TOPICS.map((t) => (
        <section key={t.id} id={t.id} class="topic sec">
          <div class="sec-head">
            <h2>{t.title}</h2>
            {Art && <Art id={t.art} />}
          </div>
          <ol class="numbered">
            {t.steps.map((x) => (
              <li key={x}><span>{x}</span></li>
            ))}
          </ol>
        </section>
      ))}
      <section class="stack">
        <h2>Про звернення</h2>
        <div class="blocks two">
          {REQUIRED_BLOCKS.map((b) => (
            <section key={b.id}>
              <h3>{b.title}</h3>
              <p>{b.text}</p>
            </section>
          ))}
        </div>
        <p>
          <a class="btn primary" href="/zvernennia/nove">
            <Icon name="doc" /> Подати звернення
          </a>
        </p>
      </section>
      <Prov text="Текст входить до складу застосунку й оновлюється разом із ним." />
    </div>
  );
}
