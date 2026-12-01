export type Row = Record<string, string | number | boolean | null>;

const cell = (v: Row[string]) => {
  const s = v === null || (typeof v === 'number' && Number.isNaN(v)) ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
export const header = (r: Row) => Object.keys(r).join(',');
export const line = (r: Row) => Object.values(r).map(cell).join(',');
export const toCsv = (rows: readonly Row[]) =>
  rows.length ? [header(rows[0]!), ...rows.map(line)].join('\n') + '\n' : '';

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let q = false;
  const t = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (q) {
      if (ch === '"' && t[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      row.push(cur);
      rows.push(row);
      row = [];
      cur = '';
    } else cur += ch;
  }
  if (cur || row.length) rows.push([...row, cur]);
  const [h, ...rest] = rows;
  return rest
    .filter((r) => r.some(Boolean))
    .map((r) => Object.fromEntries((h ?? []).map((k, i) => [k, r[i] ?? ''])));
}

/** Прості аргументи --ключ=значення. */
export function args(): Record<string, string> {
  return Object.fromEntries(
    process.argv
      .slice(2)
      .filter((a) => a.startsWith('--'))
      .map((a) => {
        const [k, ...v] = a.slice(2).split('=');
        return [k!, v.length ? v.join('=') : '1'];
      }),
  );
}
