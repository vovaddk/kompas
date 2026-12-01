import { expect, test, withAddress } from './fixtures.ts';

const PAGES = [
  '/',
  '/svitlo',
  '/punkty',
  '/karta',
  '/medytsyna',
  '/dopomoha',
  '/zvernennia/nove',
  '/zvernennia',
  '/dovidka',
  '/nalashtuvannia',
];

/** axe перевіряє дерево доступності, а не те, чи дістане палець: перекриту кнопку видно лише за точкою натискання. */
for (const [width, height] of [
  [390, 844],
  [768, 1024],
  [1280, 800],
] as const)
  for (const choice of ['full', 'lite'])
    test(`жодна дія не перекрита: ${width} px, ${choice}`, async ({ browser, app }) => {
      const ctx = await browser.newContext({
        viewport: { width, height },
        locale: 'uk-UA',
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      });
      const page = await ctx.newPage();
      await withAddress(page, { choice });
      const covered: string[] = [];
      for (const path of PAGES) {
        await page.goto(app(path));
        await expect(page.locator('main h1').first()).toBeVisible();
        if (choice === 'full' && ['/punkty', '/karta', '/medytsyna', '/dopomoha'].includes(path))
          await expect(page.locator('.leaflet-container')).toBeVisible();
        await page.waitForTimeout(900);
        const bad = await page.evaluate(async () => {
          const out: string[] = [];
          for (const e of document.querySelectorAll<HTMLElement>(
            'main :is(a[href], button, select, textarea)',
          )) {
            if (e.closest('.leaflet-container') || (e as HTMLButtonElement).disabled) continue;
            // Згорнутий details і прихований вміст не натискають.
            if (!e.checkVisibility({ visibilityProperty: true })) continue;
            e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            await new Promise((r) => requestAnimationFrame(r));
            const r = e.getClientRects()[0]!;
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            if (!hit || !e.contains(hit))
              out.push(
                `${(e.textContent ?? '').trim().slice(0, 40)} ← ${hit?.className ?? 'поза екраном'}`,
              );
          }
          return out;
        });
        covered.push(...bad.map((b) => `${path}: ${b}`));
      }
      await ctx.close();
      expect(covered).toEqual([]);
    });

test('телефон: кнопки під мапою справді відкривають звернення', async ({ browser, app }) => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'uk-UA',
  });
  const page = await ctx.newPage();
  await withAddress(page, { choice: 'full' });
  for (const path of ['/', '/punkty', '/medytsyna', '/dopomoha']) {
    await page.goto(app(path));
    await expect(page.locator('.leaflet-container')).toBeVisible();
    await page.locator('.stage-right').getByRole('link', { name: 'Подати звернення' }).tap();
    await expect(page).toHaveURL(/\/zvernennia\/nove$/);
  }
  await ctx.close();
});

test('телефон: нижнє меню не закриває елемент у фокусі', async ({ browser, app }) => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 700 },
    locale: 'uk-UA',
    reducedMotion: 'reduce',
  });
  const page = await ctx.newPage();
  await withAddress(page, { choice: 'full' });
  const hidden: string[] = [];
  for (const path of ['/medytsyna', '/dopomoha', '/nalashtuvannia']) {
    await page.goto(app(path));
    await expect(page.locator('main h1').first()).toBeVisible();
    await page.waitForTimeout(900);
    for (let i = 0; i < 70; i++) {
      await page.keyboard.press('Tab');
      const under = await page.evaluate(() => {
        const e = document.activeElement as HTMLElement | null;
        if (!e || !e.closest('main')) return null;
        const nav = document.querySelector('.nav')!.getBoundingClientRect();
        return e.getBoundingClientRect().top >= nav.top - 4
          ? (e.textContent ?? '').slice(0, 40)
          : null;
      });
      if (under) hidden.push(`${path}: ${under}`);
    }
  }
  await ctx.close();
  expect(hidden).toEqual([]);
});
