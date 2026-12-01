import { test as base, type Page } from '@playwright/test';
import { NO_SIM, TestServer } from '../src/server.ts';

export const test = base.extend<{ app: (path: string) => string }, { server: TestServer }>({
  server: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const s = await TestServer.start(Number(process.env.E2E_PORT ?? 4310));
      await use(s);
      await s.stop();
    },
    { scope: 'worker' },
  ],
  app: async ({ server }, use) => {
    await server.sim({ ...NO_SIM, resetStats: true });
    await use((p) => server.url + p);
  },
});
export { expect } from '@playwright/test';

export async function withAddress(page: Page, extra: object = {}) {
  await page.addInitScript((x) => {
    if (localStorage.getItem('vp.settings')) return;
    const address = {
      id: 'adr-1',
      label: 'Львів, вул. Калинова, 12',
      queue: '2.1',
      lat: 49.8397,
      lng: 24.0297,
      settlement: 'Львів',
    };
    localStorage.setItem(
      'vp.settings',
      JSON.stringify({ address, queue: '2.1', saved: [address], ...x }),
    );
  }, extra);
}
export async function fillAppeal(
  page: Page,
  text = 'У будинку другу добу немає світла, без пояснень.',
) {
  await page.getByLabel(/Категорія/).selectOption('power');
  await page.getByLabel(/Опис проблеми/).fill(text);
  await page.getByLabel(/Адреса або населений пункт/).fill('Львів, вул. Калинова, 12');
  await page.getByLabel(/Контакт для відповіді/).fill('p@demo.test');
}
/** Чекає, доки Service Worker установиться й візьме сторінку під контроль. */
export async function swReady(page: Page) {
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, {
    timeout: 15_000,
  });
}
