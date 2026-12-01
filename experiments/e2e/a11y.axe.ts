import AxeBuilder from '@axe-core/playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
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
  '/diagnostyka',
  '/test',
  '/shche',
];
const CONFIGS = ['full', 'lite-cache', 'adaptive'];
type Row = {
  config: string;
  scheme: string;
  page: string;
  violations: { id: string; impact?: string | null; nodes: number; help: string }[];
};
const rows: Row[] = [];

for (const config of CONFIGS)
  for (const scheme of ['light', 'dark'] as const)
    test(`axe: ${config}, ${scheme}`, async ({ browser, app }) => {
      test.setTimeout(180_000);
      const ctx = await browser.newContext({
        colorScheme: scheme,
        locale: 'uk-UA',
        reducedMotion: 'reduce',
      });
      const page = await ctx.newPage();
      await withAddress(page);
      for (const p of PAGES) {
        await page.goto(app(`${p}?config=${config}`));
        await expect(page.locator('main h1')).toBeVisible();
        await page.waitForTimeout(900);
        const r = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
          .analyze();
        rows.push({
          config,
          scheme,
          page: p,
          violations: r.violations.map((v) => ({
            id: v.id,
            impact: v.impact,
            nodes: v.nodes.length,
            help: `${v.help}: ${v.nodes[0]?.html.slice(0, 160)}`,
          })),
        });
      }
      await ctx.close();
      const bad = rows.filter(
        (x) => x.config === config && x.scheme === scheme && x.violations.length,
      );
      expect(bad, JSON.stringify(bad, null, 1)).toEqual([]);
    });

test.afterAll(() => {
  mkdirSync('results', { recursive: true });
  const lines = [
    '# Перевірка доступності (axe-core)',
    '',
    `Дата: ${new Date().toISOString()}`,
    '',
    '| Конфігурація | Тема | Сторінка | Порушень | Подробиці |',
    '|---|---|---|---|---|',
  ];
  for (const r of rows)
    lines.push(
      `| ${r.config} | ${r.scheme} | ${r.page} | ${r.violations.length} | ${r.violations.map((v) => `${v.id} (${v.nodes})`).join(', ') || 'немає'} |`,
    );
  writeFileSync('results/axe-report.md', lines.join('\n') + '\n');
});
