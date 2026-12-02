import { test as base, expect, type Page } from '@playwright/test';
import { cpSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TestServer } from '../src/server.ts';
import { swReady } from './fixtures.ts';

const source = process.env.DIST_DIR ?? fileURLToPath(new URL('../../client/dist', import.meta.url));

/** Випуск нової версії: усі хешовані файли отримують інші назви, старих на сервері більше немає. */
function deploy(dist: string) {
  const assets = join(dist, 'assets');
  for (const f of readdirSync(assets)) if (/\.(br|gz)$/.test(f)) rmSync(join(assets, f));
  for (const f of readdirSync(dist)) if (/\.(br|gz)$/.test(f)) rmSync(join(dist, f));
  const names = readdirSync(assets).filter((f) => /-[\w-]{8}\.\w+$/.test(f));
  const renamed = names.map((f) => [f, f.replace(/\.(\w+)$/, '2.$1')] as const);
  const rewrite = (p: string) => {
    let s = readFileSync(p, 'utf8');
    for (const [a, b] of renamed) s = s.replaceAll(a, b);
    writeFileSync(p, s);
  };
  for (const f of ['index.html', 'sw.js']) rewrite(join(dist, f));
  for (const f of readdirSync(assets)) if (/\.(js|css)$/.test(f)) rewrite(join(assets, f));
  for (const [a, b] of renamed) renameSync(join(assets, a), join(assets, b));
}

const test = base.extend<{ site: { url: string; deploy: () => void } }>({
  // eslint-disable-next-line no-empty-pattern
  site: async ({}, use) => {
    const dist = mkdtempSync(join(tmpdir(), 'vp-dist-'));
    cpSync(source, dist, { recursive: true });
    const server = await TestServer.start(Number(process.env.E2E_PORT ?? 4310) + 1, { DIST_DIR: dist });
    await use({ url: server.url, deploy: () => deploy(dist) });
    await server.stop();
    rmSync(dist, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  },
});

async function open(page: Page, url: string) {
  await page.goto(url);
  await swReady(page);
}

test('В1: файл сторінки зник після випуску — оновлення пропонується на місці й рятує', async ({ page, site }) => {
  await open(page, `${site.url}/`);
  site.deploy();
  // «Медицина» не входить до precache: її файл є лише на сервері.
  await page.getByRole('link', { name: 'Медицина' }).first().click();
  const update = page.getByRole('main').getByRole('button', { name: 'Оновити застосунок' });
  await expect(update).toBeVisible({ timeout: 15_000 });
  await update.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Медицина' })).toBeVisible({ timeout: 15_000 });
});

test('В1: без зв’язку оновлення не обіцяємо', async ({ page, site, context }) => {
  await open(page, `${site.url}/`);
  await context.setOffline(true);
  await page.getByRole('link', { name: 'Медицина' }).first().click();
  await expect(page.getByText('Ця сторінка ще не збережена на пристрої')).toBeVisible();
  await expect(page.getByRole('main').getByRole('button', { name: 'Оновити застосунок' })).toHaveCount(0);
});

test('В2: оновлення в одній вкладці — кнопка в другій працює', async ({ context, site }) => {
  const [a, b] = [await context.newPage(), await context.newPage()];
  await open(a, `${site.url}/`);
  await open(b, `${site.url}/`);
  // Набране в другій вкладці не має зникнути саме собою.
  await b.evaluate(() => Object.assign(window, { marker: 1 }));
  site.deploy();
  await a.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
  const button = (p: Page) => p.getByRole('button', { name: 'Оновити застосунок' }).first();
  await expect(button(a)).toBeVisible({ timeout: 15_000 });
  await button(a).click();
  await expect(button(a)).toHaveCount(0, { timeout: 15_000 });
  await expect(button(b)).toBeVisible({ timeout: 15_000 });
  expect(await b.evaluate(() => (window as { marker?: number }).marker)).toBe(1);
  await button(b).click();
  await b.waitForFunction(() => (window as { marker?: number }).marker === undefined, undefined, { timeout: 10_000 });
  await b.getByRole('link', { name: /Пункти/ }).first().click();
  await expect(b.getByRole('heading', { level: 1, name: 'Пункти допомоги' })).toBeVisible({ timeout: 15_000 });
});
