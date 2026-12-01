import { createHash } from 'node:crypto';
import type { DB } from './db.ts';

export type Stored = { status: number; body: unknown };
export type IdemOutcome =
  { kind: 'fresh'; result: Stored } | { kind: 'replay'; result: Stored } | { kind: 'mismatch' };

export const requestHash = (method: string, path: string, body: string | Buffer) =>
  createHash('sha256').update(`${method} ${path}\n`).update(body).digest('hex');

/** Ключі JSON сортуються, щоб той самий зміст завжди давав той самий хеш. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/**
 * Перевірка ключа, виконання дії та збереження відповіді — одна транзакція.
 * Тому повтор після «втраченої відповіді» не створює другого звернення.
 */
export function withIdempotency(db: DB, key: string, hash: string, run: () => Stored): IdemOutcome {
  return db
    .transaction((): IdemOutcome => {
      const row = db
        .prepare('SELECT request_hash, status, response FROM idempotency_keys WHERE key = ?')
        .get(key) as { request_hash: string; status: number; response: string } | undefined;
      if (row) {
        if (row.request_hash !== hash) return { kind: 'mismatch' };
        return { kind: 'replay', result: { status: row.status, body: JSON.parse(row.response) } };
      }
      const result = run();
      // Відмови не запам'ятовуються: користувач виправляє дані й надсилає знову.
      if (result.status < 400) {
        db.prepare(
          'INSERT INTO idempotency_keys(key, request_hash, status, response, created_at) VALUES (?,?,?,?,?)',
        ).run(key, hash, result.status, JSON.stringify(result.body), new Date().toISOString());
      }
      return { kind: 'fresh', result };
    })
    .immediate();
}
