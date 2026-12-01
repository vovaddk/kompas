import { readFileSync, writeFileSync } from 'node:fs';
import { args, parseCsv, toCsv, type Row } from './csv.ts';
import { analyzeSus, completionByConfig, type SusRow } from './ux.ts';

/** npm run ux:analyze -- --sus=ux-sus.csv --tasks=ux-tasks.csv [--control=full] [--margin=-5] */
const a = args();
const read = (f: string) => parseCsv(readFileSync(f, 'utf8'));
// Кілька файлів через кому: дані з різних пристроїв об'єднуються.
const all = (v: string | undefined) => (v ?? '').split(',').filter(Boolean).flatMap(read);
const sus = all(a.sus).map((r) => ({
  participant: r.participant!,
  config: r.config!,
  position: Number(r.position),
  score: Number(r.score),
})) as SusRow[];
if (!sus.length) {
  console.error('Потрібен --sus=файл.csv');
  process.exit(1);
}
const margin = Number(a.margin ?? -5);
for (const control of a.control ? [a.control] : ['full', 'lite-cache']) {
  const r = analyzeSus(sus, control, margin);
  console.log(`\nSUS: adaptive − ${control}`);
  console.log(`Учасників із повною парою: ${r.n}${r.n < 24 ? ' (менше запланованих 24)' : ''}`);
  console.log(
    `Середні: adaptive ${r.meanAdaptive.toFixed(1)}, ${control} ${r.meanControl.toFixed(1)}`,
  );
  console.log(`Різниця ${r.diff.toFixed(2)}, 95 % ДІ [${r.low.toFixed(2)}; ${r.high.toFixed(2)}]`);
  console.log(
    r.nonInferior
      ? `Нижня межа > ${margin}: не менша ефективність підтверджена.`
      : `Нижня межа не перевищує ${margin}: не менша ефективність НЕ підтверджена.`,
  );
  console.log(
    `Ефект порядку (середній SUS за позиціями 1–3): ${r.byPosition.map((x) => x.toFixed(1)).join(' / ')}`,
  );
}
if (a.tasks) {
  const t = completionByConfig(all(a.tasks));
  console.table(t);
  writeFileSync(a.out ?? 'ux-summary.csv', toCsv(t as unknown as Row[]));
}
