import { expect, swReady, test, withAddress } from './fixtures.ts';

test.describe('довідник на пристрої', () => {
  test('адресу обрано, відкривали лише головну: без зв’язку працюють графік, пункти, укриття й медицина', async ({
    page,
    app,
    context,
  }) => {
    await withAddress(page);
    const near: string[] = [];
    page.on('request', (r) => /[?&]near=/.test(r.url()) && near.push(r.url()));
    await page.goto(app('/'));
    await swReady(page);
    // Довідник зберігається у фоні: чекаємо на останній із записів і на сторінки.
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const urls: string[] = [];
            for (const n of await caches.keys())
              for (const r of await (await caches.open(n)).keys()) urls.push(r.url);
            return ['/api/help-requests?limit=100', '/assets/Settings-'].every((x) =>
              urls.some((u) => u.includes(x)),
            );
          }),
        { timeout: 20_000 },
      )
      .toBe(true);
    await context.setOffline(true);
    await page.goto(app('/'));
    await expect(page.locator('.power-title')).not.toContainText('Графіка немає');
    await expect(page.getByText('Найближче укриття: ')).toBeVisible();
    for (const p of ['/punkty', '/punkty?typ=shelter', '/medytsyna', '/dopomoha']) {
      await page.goto(app(p));
      await expect(page.locator('.lst > li').first()).toBeVisible();
    }
    expect(near).toEqual([]);
  });

  test('укриття відкриваються вже відібраними й застосунок не вдає сигналу тривоги', async ({
    page,
    app,
  }) => {
    await withAddress(page, { choice: 'lite' });
    await page.goto(app('/punkty?typ=shelter'));
    await expect(page.getByRole('button', { name: 'Укриття', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByText(/не оголошує тривог/)).toBeVisible();
  });
});

test('запит на допомогу: відгук, домовленість, закриття стирає контакти', async ({
  browser,
  app,
}) => {
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  const what = `Потрібна зарядка ${Date.now()}`;
  await a.goto(app('/dopomoha?novyi=1'));
  await a.getByLabel(/Категорія/).selectOption('power');
  await a.getByLabel(/Коротко/).fill(what);
  await a.getByLabel(/Подробиці/).fill('На дві години ввечері.');
  await a.locator('#help-settlement').fill('Стрий');
  await a.locator('#help-contact').fill('p@demo.test');
  await a.locator('form').getByRole('button', { name: 'Створити запит' }).click();
  await expect(a.getByText(/Прийнято сервером № ДП-/)).toBeVisible({ timeout: 15_000 });
  await a.getByRole('button', { name: 'Закрити', exact: true }).click();

  await b.goto(app('/dopomoha'));
  await b.getByLabel('Де шукати').selectOption('Стрий');
  const row = b.locator('.lst > li', { hasText: what });
  await expect(row).not.toContainText('p@demo.test');
  await row.getByRole('button', { name: /Можу допомогти/ }).click();
  await b.getByRole('button', { name: 'Надіслати відгук' }).click();
  await expect(b.getByLabel(/Чим і коли/)).toBeFocused();
  await b.getByLabel(/Чим і коли/).fill('Привезу о сьомій.');
  await b.getByLabel(/Ваш контакт/).fill('h@demo.test');
  await b.getByRole('button', { name: 'Надіслати відгук' }).click();
  await expect(b.getByText(/Ваш контакт у нього є/)).toBeVisible({ timeout: 15_000 });

  await a.getByRole('button', { name: 'Оновити', exact: true }).click();
  await expect(a.getByText('h@demo.test')).toBeVisible();
  await a.getByRole('button', { name: 'Домовилися' }).click();
  await expect(a.locator('.replies .pill.ok')).toBeVisible({ timeout: 15_000 });
  await b.getByRole('button', { name: 'Оновити', exact: true }).click();
  await expect(b.getByText(/Автор погодився/)).toBeVisible();

  await a.getByRole('button', { name: 'Закрити запит' }).click();
  await a.getByRole('button', { name: 'Допомогу отримано' }).click();
  await expect(a.getByText('Контакти стерто.')).toBeVisible({ timeout: 15_000 });
  await expect(a.getByText('h@demo.test')).toHaveCount(0);
  await expect(a.locator('.lst > li', { hasText: what })).toHaveCount(0);
});

test('номер і код відкривають звернення на іншому пристрої', async ({ browser, page, app }) => {
  await page.goto(app('/zvernennia/nove'));
  await page.getByLabel(/Категорія/).selectOption('water');
  await page.getByLabel(/Опис проблеми/).fill('Від учора немає води на всіх поверхах.');
  await page.getByLabel(/Адреса або населений пункт/).fill('Стрий, вул. Вербова, 5');
  await page.getByLabel(/Контакт для відповіді/).fill('p@demo.test');
  await page.getByRole('button', { name: 'Подати звернення' }).click();
  const number = await page.locator('.ticket-no strong').innerText({ timeout: 15_000 });
  const code = await page.locator('.ticket strong.num').innerText();
  const other = await (await browser.newContext()).newPage();
  await other.goto(app('/zvernennia'));
  await other.getByText('Звернення з іншого пристрою').click();
  await other.getByLabel(/^Номер/).fill(number);
  await other.getByLabel(/^Код/).fill('000 000 0000');
  await other.getByRole('button', { name: 'Відкрити звернення' }).click();
  await expect(other.getByText(/з таким номером і кодом немає/)).toBeVisible();
  await other.getByLabel(/^Код/).fill(code);
  await other.getByRole('button', { name: 'Відкрити звернення' }).click();
  await expect(other.locator('.appeal-no')).toContainText(number);
  await expect(other.getByText('від учора немає води', { exact: false })).toHaveCount(0);
});
