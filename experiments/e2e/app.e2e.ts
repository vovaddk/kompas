import { expect, fillAppeal, swReady, test, withAddress } from './fixtures.ts';

const HEAVY =
  /MapView|leaflet|HomeExtras|DayScale|FormExtras|ReferenceExtras|full-style|\.woff2|\/demo\//;

test.describe('режими й конфігурації', () => {
  test('полегшений режим не запитує жодного важкого ресурсу', async ({ page, app }) => {
    await withAddress(page, { choice: 'lite' });
    const urls: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    for (const p of ['/', '/svitlo', '/punkty', '/dopomoha', '/zvernennia/nove', '/dovidka']) {
      await page.goto(app(p));
      await expect(page.locator('main h1')).toBeVisible();
      await page.waitForTimeout(700);
    }
    expect(urls.filter((u) => HEAVY.test(u))).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.dataset.mode)).toBe('lite');
  });

  for (const config of ['full', 'lite-cache', 'adaptive']) {
    test(`сім обов’язкових блоків: ${config}`, async ({ page, app }) => {
      await page.goto(app(`/zvernennia/nove?config=${config}`));
      await expect(page.locator('[data-required-block]')).toHaveCount(7);
      await page.waitForFunction(
        () => performance.getEntriesByName('critical-form-ready').length > 0,
      );
    });
  }

  test('зміст семи блоків однаковий у всіх конфігураціях', async ({ browser, app }) => {
    const texts = [];
    for (const config of ['full', 'lite-cache', 'adaptive']) {
      const ctx = await browser.newContext();
      const p = await ctx.newPage();
      await p.goto(app(`/zvernennia/nove?config=${config}`));
      await expect(p.locator('[data-required-block]')).toHaveCount(7);
      texts.push(
        await p
          .locator('[data-required-block]')
          .evaluateAll((els) => els.map((e) => e.textContent?.trim())),
      );
      await ctx.close();
    }
    expect(texts[1]).toEqual(texts[0]);
    expect(texts[2]).toEqual(texts[0]);
  });

  test('повний режим у стабільній мережі, мапа завантажується', async ({ page, app }) => {
    await withAddress(page);
    await page.goto(app('/punkty'));
    await expect(page.locator('html')).toHaveAttribute('data-mode', 'full', { timeout: 15_000 });
    await expect(page.locator('.leaflet-container')).toBeVisible();
  });

  test('вимкнена функція пояснює причину й вмикається вручну', async ({ page, app }) => {
    await withAddress(page, { choice: 'lite' });
    await page.goto(app('/svitlo'));
    await expect(page.getByText('Шкала доби: вимкнено, діє режим «полегшений»')).toBeVisible();
    await page.getByRole('button', { name: 'Увімкнути тут' }).click();
    await expect(page.getByRole('img', { name: /Шкала доби/ }).first()).toBeVisible();
  });

  test('сервер перестав відповідати → офлайн, повернувся → онлайн', async ({
    page,
    app,
    context,
  }) => {
    await withAddress(page);
    await page.goto(app('/svitlo'));
    await swReady(page);
    await expect(page.getByTestId('mode')).toContainText('Повний', { timeout: 15_000 });
    await context.setOffline(true);
    await page.getByRole('button', { name: /Синхронізувати зараз/ }).click();
    await expect(page.getByTestId('mode')).toContainText('Офлайн', { timeout: 15_000 });
    await expect(page.locator('.power')).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByTestId('mode')).not.toContainText('Офлайн', { timeout: 20_000 });
  });

  test('оболонка, форма й довідка відкриваються без мережі', async ({ page, app, context }) => {
    await withAddress(page);
    await page.goto(app('/svitlo'));
    await swReady(page);
    await context.setOffline(true);
    await page.goto(app('/zvernennia/nove'));
    await expect(page.locator('[data-required-block]')).toHaveCount(7);
    await page.goto(app('/dovidka'));
    await expect(page.getByRole('heading', { name: 'Генератор без небезпеки' })).toBeVisible();
    await page.goto(app('/svitlo'));
    await expect(page.locator('.power')).toBeVisible();
    await expect(page.getByText(/збережена копія/)).toBeVisible();
  });
});

test.describe('критична операція', () => {
  test('онлайн: номер лише після відповіді сервера', async ({ page, app, server }) => {
    await page.goto(app('/zvernennia/nove'));
    await fillAppeal(page);
    await server.sim({ latencyMs: 1500 });
    await page.getByRole('button', { name: 'Подати звернення' }).click();
    await expect(
      page.locator('[data-op-status="sending"], [data-op-status="queued"]').first(),
    ).toBeVisible();
    await expect(page.locator('[data-op-status="accepted"]')).toHaveCount(0);
    await expect(page.locator('main [data-op-status="accepted"]').first()).toContainText(
      /№ ЗВ-\d{4}-\d{6}/,
      { timeout: 15_000 },
    );
  });

  test('офлайн: збереження, черга, передавання після відновлення, один запис на сервері', async ({
    page,
    app,
    context,
    server,
  }) => {
    const text = `Офлайн-звернення ${Date.now()}, яке чекає на зв’язок.`;
    const before = (await server.stats()).appeals;
    await page.goto(app('/zvernennia/nove'));
    await swReady(page);
    await context.setOffline(true);
    await fillAppeal(page, text);
    await page.getByRole('button', { name: 'Подати звернення' }).click();
    await expect(page.getByRole('heading', { name: /сервер ще не підтвердив/ })).toBeVisible();
    await expect(page.locator('[data-op-status="accepted"]')).toHaveCount(0);
    await page.goto(app('/zvernennia'));
    await expect(page.getByText('Номера ще немає')).toBeVisible();
    expect((await server.stats()).appeals).toBe(before);
    await context.setOffline(false);
    await page.getByRole('button', { name: /Синхронізувати зараз/ }).click();
    await expect(page.locator('main [data-op-status="accepted"]').first()).toContainText(/№ ЗВ-/, {
      timeout: 20_000,
    });
    expect((await server.stats()).appeals).toBe(before + 1);
  });

  test('черга передається сама після відновлення, навіть після серії невдалих спроб', async ({
    page,
    app,
    context,
    server,
  }) => {
    const before = (await server.stats()).appeals;
    await page.goto(app('/zvernennia/nove'));
    await swReady(page);
    await context.setOffline(true);
    await fillAppeal(page, `Самостійне відновлення ${Date.now()}, без кнопки.`);
    await page.getByRole('button', { name: 'Подати звернення' }).click();
    await page.waitForTimeout(16_000);
    await context.setOffline(false);
    await expect(page.locator('main [data-op-status="accepted"]').first()).toContainText(/№ ЗВ-/, {
      timeout: 20_000,
    });
    expect((await server.stats()).appeals).toBe(before + 1);
  });

  test('втрачена відповідь: повтор із тим самим ключем не створює дубліката', async ({
    page,
    app,
    server,
  }) => {
    const before = (await server.stats()).appeals;
    await page.goto(app('/zvernennia/nove'));
    await fillAppeal(page, `Втрачена відповідь ${Date.now()}, перевірка ключа.`);
    await server.sim({ lostRate: 1 });
    await page.getByRole('button', { name: 'Подати звернення' }).click();
    await expect.poll(async () => (await server.stats()).appeals).toBe(before + 1);
    await expect(page.locator('[data-op-status="accepted"]')).toHaveCount(0);
    await server.sim({ lostRate: 0 });
    await expect(page.locator('main [data-op-status="accepted"]').first()).toBeVisible({
      timeout: 30_000,
    });
    const s = await server.stats();
    expect(s.appeals).toBe(before + 1);
    expect(s.duplicates).toBe(0);
  });

  test('вкладення йде окремою операцією після тексту', async ({ page, app }) => {
    await page.goto(app('/zvernennia/nove'));
    await fillAppeal(page);
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(500),
    ]);
    await page
      .locator('#appeal-file')
      .setInputFiles({ name: 'фото.png', mimeType: 'image/png', buffer: png });
    const order: string[] = [];
    page.on(
      'request',
      (r) =>
        r.method() === 'POST' &&
        order.push(new URL(r.url()).pathname.replace(/[0-9a-f-]{36}/, ':id')),
    );
    await page.getByRole('button', { name: 'Подати звернення' }).click();
    await expect(page.getByText('Вкладення передано.').first()).toBeVisible({ timeout: 15_000 });
    expect(order.filter((x) => x.startsWith('/api/appeals'))).toEqual([
      '/api/appeals',
      '/api/appeals/:id/attachments',
    ]);
  });

  test('помилки: текст, фокус на першому полі, aria-invalid', async ({ page, app }) => {
    await page.goto(app('/zvernennia/nove'));
    await page.getByRole('button', { name: 'Подати звернення' }).click();
    await expect(page.getByText('Оберіть категорію.')).toBeVisible();
    await expect(page.getByLabel(/Категорія/)).toBeFocused();
    await expect(page.getByLabel(/Опис проблеми/)).toHaveAttribute('aria-invalid', 'true');
  });

  test('чернетка зберігається лише за згодою, відновлюється й видаляється', async ({
    page,
    app,
  }) => {
    await page.goto(app('/zvernennia/nove'));
    await fillAppeal(page, 'Чернетка без згоди не має зберегтися ніде.');
    await page.waitForTimeout(1000);
    await page.reload();
    await expect(page.getByLabel(/Опис проблеми/)).toHaveValue('');
    await page.getByLabel(/Зберігати чернетку/).check();
    await fillAppeal(page, 'Чернетка за згодою має відновитися.');
    await expect(page.getByTestId('draft')).toBeVisible();
    await page.waitForTimeout(900);
    await page.reload();
    await expect(page.getByLabel(/Опис проблеми/)).toHaveValue(
      'Чернетка за згодою має відновитися.',
    );
    await page.getByRole('button', { name: 'Видалити локальні дані' }).click();
    // Позначка зникає лише після того, як IndexedDB підтвердила видалення.
    await expect(page.getByTestId('draft')).toHaveCount(0);
    await page.reload();
    await expect(page.getByLabel(/Опис проблеми/)).toHaveValue('');
  });

  test('конфлікт 409 показує варіанти й не перезаписує мовчки', async ({ page, app }) => {
    await page.goto(app('/zvernennia/nove'));
    await fillAppeal(page);
    await page.getByRole('button', { name: 'Подати звернення' }).click();
    await expect(page.locator('main [data-op-status="accepted"]').first()).toBeVisible({
      timeout: 15_000,
    });
    await page.getByRole('link', { name: 'Мої звернення', exact: true }).last().click();
    await page.getByRole('button', { name: 'Доповнити' }).click();
    await page.getByLabel('Доповнення до звернення').fill('Друге повідомлення з телефону.');
    // Інший пристрій змінив звернення раніше: версія на сервері вже інша.
    await page.evaluate(async () => {
      const d = await new Promise<IDBDatabase>((r) => {
        const q = indexedDB.open('volonter-plus');
        q.onsuccess = () => r(q.result);
      });
      const a = await new Promise<{ receipt: { id: string } }[]>((r) => {
        const q = d.transaction('appeals').objectStore('appeals').getAll();
        q.onsuccess = () => r(q.result);
      });
      await fetch(`/api/appeals/${a[0]!.receipt.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ version: 1, supplement: 'Перше, з комп’ютера.' }),
      });
    });
    await page.getByRole('button', { name: 'Надіслати доповнення' }).click();
    await expect(page.getByText('Звернення змінилося на сервері, поки ви писали')).toBeVisible({
      timeout: 15_000,
    });
    await page.getByRole('button', { name: 'Додати моє до нової версії' }).click();
    // Обидва тексти мають лишитися у зверненні, а не в повідомленні про конфлікт.
    await expect(page.getByText('Звернення змінилося на сервері, поки ви писали')).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(page.getByText('Друге повідомлення з телефону.')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Перше, з комп’ютера.')).toBeVisible();
  });

  test('запит на допомогу проходить через ту саму чергу', async ({ page, app }) => {
    await page.goto(app('/dopomoha?novyi=1'));
    await page.getByLabel(/Категорія/).selectOption('food');
    await page.getByLabel(/Коротко/).fill('Потрібні свічки й вода');
    await page.getByLabel(/Подробиці/).fill('На два дні для двох людей.');
    await page.getByLabel(/Населений пункт/).fill('Стрий');
    await page.getByLabel(/Контакт/).fill('p@demo.test');
    await page.locator('form').getByRole('button', { name: 'Створити запит' }).click();
    await expect(page.getByText(/Прийнято сервером № ДП-/)).toBeVisible({ timeout: 15_000 });
  });

  test('персональні дані не потрапляють у Cache API', async ({ page, app }) => {
    await page.goto(app('/zvernennia/nove'));
    await swReady(page);
    await fillAppeal(page);
    await page.getByRole('button', { name: 'Подати звернення' }).click();
    await expect(page.locator('main [data-op-status="accepted"]').first()).toBeVisible({
      timeout: 15_000,
    });
    await page.goto(app('/zvernennia'));
    await page.waitForTimeout(800);
    const keys = await page.evaluate(async () => {
      const out: string[] = [];
      for (const n of await caches.keys())
        for (const r of await (await caches.open(n)).keys()) out.push(new URL(r.url).pathname);
      return out;
    });
    expect(keys.length).toBeGreaterThan(5);
    expect(keys.filter((k) => k.startsWith('/api/appeals'))).toEqual([]);
  });
});

test.describe('діагностика й тестування', () => {
  test('пісочниця миттєво змінює u* і не чіпає реальний режим', async ({ page, app }) => {
    await page.goto(app('/diagnostyka'));
    await page.getByRole('button', { name: 'А. Стабільний' }).click();
    await expect(page.getByTestId('sandbox-best')).toContainText('Повний');
    await page.getByRole('button', { name: 'Д. Малий заряд' }).click();
    await expect(page.getByTestId('sandbox-best')).toContainText(/Енергоощадний|Комбінований/);
    const real = await page.locator('html').getAttribute('data-mode');
    expect(['lite', 'full']).toContain(real);
    await page.getByRole('button', { name: 'Застосувати для тесту' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-mode', /economy|combined/, {
      timeout: 20_000,
    });
    await page.getByRole('button', { name: 'Повернути справжні виміри' }).click();
  });

  test('UX-тестування: три конфігурації, завдання, SUS, експорт', async ({ page, app }) => {
    test.setTimeout(120_000);
    await page.goto(app('/test'));
    await page.getByLabel('Код учасника').fill('Іван Петренко');
    await page.getByRole('button', { name: 'Почати тестування' }).click();
    await expect(page.getByText(/Код складається/)).toBeVisible();
    await page.getByLabel('Код учасника').fill('P02');
    await page.getByRole('button', { name: 'Почати тестування' }).click();
    const seen: string[] = [];
    for (let pos = 0; pos < 3; pos++) {
      // Завдання чи перехід до наступного варіанта — залежно від поточної конфігурації.
      const open = page.getByRole('button', { name: /Відкрити варіант/ });
      await expect(open.or(page.getByRole('button', { name: 'Почати завдання' }))).toBeVisible();
      if (await open.isVisible()) await open.click();
      for (let t = 0; t < 3; t++) {
        await page.getByRole('button', { name: 'Почати завдання' }).click();
        await expect(page.getByRole('region', { name: 'Завдання тестування' })).toBeVisible();
        await page.getByRole('button', { name: 'Готово, відповісти' }).click();
        if (t === 0) await page.getByLabel('Ні, ще не прийнято').check();
        else await page.locator('#ux-answer').fill('14:00');
        await page.getByRole('button', { name: 'Зафіксувати відповідь' }).click();
      }
      seen.push((await page.evaluate(() => localStorage.getItem('vp.config'))) ?? 'adaptive');
      for (let i = 0; i < 10; i++)
        await page
          .locator(`input[name="sus${i}"]`)
          .nth(i % 2 === 0 ? 4 : 0)
          .check({ force: true });
      await page.getByRole('button', { name: 'Завершити оцінку' }).click();
    }
    expect(seen).toEqual(['lite-cache', 'adaptive', 'full']);
    await expect(page.getByRole('heading', { name: /тестування завершено/ })).toBeVisible();
    const s = await page.evaluate(() => JSON.parse(localStorage.getItem('vp.ux.archive')!)[0]);
    expect(s.tasks).toHaveLength(9);
    expect(s.sus.map((x: { score: number }) => x.score)).toEqual([100, 100, 100]);
  });
});

test('стан кешу: після першого візиту метод бачить збережені файли форми', async ({ page, app }) => {
  await page.goto(app('/zvernennia/nove'));
  await swReady(page);
  await page.waitForTimeout(1500);
  await page.goto(app('/diagnostyka'));
  const row = page.getByTestId('candidates').first().locator('tr', { hasText: 'Полегшений' }).first();
  await expect(row).toBeVisible();
  // D без кешу понад 40 КБ; із кешем лишається сам API-запит.
  await expect
    .poll(async () => Number((await row.locator('td').first().innerText()).replace(/\s/g, '').replace(',', '.')), { timeout: 10_000 })
    .toBeLessThan(5);
});
