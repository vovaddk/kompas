# Компас

Адаптивний вебсервіс для умов обмеженого зв'язку.

**Демонстрація:** https://vovaddk.github.io/kompas/. На GitHub Pages немає сервера, тому API імітує браузер, а звернення нікуди не передаються.

Сервіс збирає графіки відключень, пункти незламності, медичні точки, запити на допомогу та звернення. Усі дані вигадані. Прототип не пов'язаний із державними сервісами чи операторами. Головне завдання — лишатися корисним за слабкого зв'язку й без нього.

## Запуск

Потрібен Node.js 20.19 або новіший, для стенда вимірювань — 22 або новіший.

```powershell
npm install
```

```powershell
npm run seed
```

Розробка, клієнт на `http://localhost:5173`:

```powershell
npm run dev
```

Production зі Service Worker, `http://localhost:3001`:

```powershell
npm run build
```

```powershell
npm run preview
```

## Структура

| Папка | Зміст |
|---|---|
| `client` | Preact, адаптивне ядро, Service Worker, черга |
| `server` | Fastify, SQLite, ідемпотентність, імітація збоїв |
| `experiments` | стенд Playwright, шторм синхронізації, аналіз |
| `docs` | архітектура, методика, припущення, запуск на телефоні |

## Перевірки

| Команда | Що перевіряє |
|---|---|
| `npm test` | юніт-тести методу, черги, сервера, статистики |
| `npm run e2e` | наскрізні сценарії в Chromium |
| `npm run axe` | доступність у трьох конфігураціях і двох темах |
| `npm run budget` | бюджети полегшеного шляху |
| `npm run lint`, `npm run typecheck` | якість коду |

## Де дивитися метод

- `/diagnostyka` — стан, прогноз, ваги, кандидати, журнал, пісочниця.
- `?config=full`, `?config=lite-cache`, `?config=adaptive` — конфігурації для порівняння.
- `/test` — користувацьке тестування з SUS.

Далі: [архітектура](docs/ARCHITECTURE.md), [методика](docs/METHODOLOGY.md), [припущення](docs/ASSUMPTIONS.md), [запуск на телефоні](docs/DEPLOY.md).

## GitHub Pages

```powershell
npm run build:pages
```

Збірка лежить у `client/dist-pages`. Публікує її `.github/workflows/pages.yml` після пушу в `main`. Імітація API (`client/src/demo`) бере схеми перевірки й демо-дані із `server/src`. Для вимірювань ця версія не призначена: часу відповіді сервера в ній немає.

## Ліцензії сторонніх матеріалів

- **Вулиці на мапі:** © учасники [OpenStreetMap](https://www.openstreetmap.org/copyright), ліцензія ODbL 1.0, отримано через Overpass API 1 грудня 2026 року. Стиснені файли `client/src/extras/*-data.ts` є похідною базою під тією самою ліцензією. Запити для повторного складання: `client/design-variants/mapa/prep.mjs`.
- **Шрифт:** див. файл ліцензії в `client/src/assets`.
- Пункти, адреси, черги, запити й телефони вигадані.
