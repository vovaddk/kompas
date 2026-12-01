# Запуск на телефоні

Service Worker працює лише в безпечному контексті: HTTPS або `localhost`. Battery Status API має те саме обмеження й доступний у Chromium. Контейнери не потрібні.

## Спосіб 1. USB (рекомендований для вимірювань)

1. На телефоні: «Для розробників» → «Налагодження USB».
2. Під'єднайте кабель і підтвердьте ключ.
3. Запустіть сервер:

```powershell
npm run build
```

```powershell
npm run preview
```

4. Пробросьте порт:

```powershell
adb reverse tcp:3001 tcp:3001
```

5. У Chrome на телефоні відкрийте `http://localhost:3001`. Для браузера це безпечний контекст.
6. На комп'ютері відкрийте `chrome://inspect/#devices`: там є DevTools телефону.

Через USB телефон заряджається, тому для вимірювань енергії цей спосіб придатний лише після від'єднання кабелю (див. `experiments/README.md`).

## Спосіб 2. Тунель

```powershell
winget install Cloudflare.cloudflared
```

```powershell
npm run preview
```

В іншому вікні:

```powershell
npm run tunnel
```

Команда надрукує адресу `https://…trycloudflare.com`. Поки тунель працює, сервер доступний усім, хто знає адресу. Не вмикайте `SIM_CONTROL=1` під час тунелю.

## Спосіб 3. Власний домен

Потрібні сервер із Node.js 20.19 або новішим і Caddy.

```powershell
npm ci
```

```powershell
npm run build
```

```powershell
npm run preview
```

```powershell
$env:KOMPAS_DOMAIN = 'example.org'; caddy run --config deploy/Caddyfile
```

Caddy сам отримає сертифікат. Сервер прототипу слухає лише `127.0.0.1`.

## Змінні середовища

| Змінна | Типово | Призначення |
|---|---|---|
| `PORT`, `HOST` | 3001, 127.0.0.1 | адреса сервера |
| `DB_FILE` | `server/data/kompas.sqlite` | база |
| `DIST_DIR` | `client/dist` | збірка клієнта |
| `WRITE_RATE`, `WRITE_BURST` | 50, 100 | загальний ліміт записів/с, 0 вимикає |
| `CLIENT_RATE`, `CLIENT_BURST` | 5, 20 | ліміт на адресу |
| `SIM_LATENCY_MS`, `SIM_JITTER` | 0 | затримка API |
| `SIM_FAIL_RATE` | 0 | частка відповідей 503 до виконання |
| `SIM_LOST_RATE` | 0 | частка запитів, виконаних без відповіді |
| `SIM_CAPACITY`, `SIM_WORK_MS` | 0 | слоти й тривалість обробки запису |
| `SIM_SEED` | 1 | seed імітації |
| `SIM_CONTROL` | — | `1` відкриває `/api/_sim`; лише для стенда |
