import { fileURLToPath } from 'node:url';
import { openDb, nextSeq, type DB } from './db.ts';
import { dbFile } from './env.ts';
import { makeAddresses, makeHelp, makePoints } from './seed-data.ts';

function insertPlaces(db: DB, verb: 'INSERT' | 'INSERT OR IGNORE') {
  const p = db.prepare(`${verb} INTO points VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const x of makePoints())
    p.run(
      x.id,
      x.type,
      x.name,
      x.settlement,
      x.address,
      x.hours,
      x.is24x7 ? 1 : 0,
      x.phone,
      JSON.stringify(x.services),
      x.note,
      x.lat,
      x.lng,
    );
  const a = db.prepare(`${verb} INTO addresses VALUES (?,?,?,?,?,?)`);
  for (const x of makeAddresses()) a.run(x.id, x.label, x.settlement, x.queue, x.lat, x.lng);
}

/** Наповнює лише довідкові таблиці. Звернень користувачів не чіпає. */
export function seed(db: DB, now = new Date()) {
  db.transaction(() => {
    db.exec(
      `DELETE FROM points; DELETE FROM addresses; DELETE FROM help_requests WHERE id LIKE 'help-%';`,
    );
    insertPlaces(db, 'INSERT');
    const h = db.prepare(
      `INSERT INTO help_requests(id, seq, kind, category, title, text, settlement, contact, urgent, photo, lat, lng, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const x of makeHelp(now))
      h.run(
        x.id,
        nextSeq(db, 'help'),
        x.kind,
        x.category,
        x.title,
        x.text,
        x.settlement,
        x.contact,
        x.urgent ? 1 : 0,
        x.photo,
        x.lat,
        x.lng,
        x.createdAt,
      );
    db.prepare(`INSERT OR REPLACE INTO meta(key, value) VALUES ('seeded_at', ?)`).run(
      now.toISOString(),
    );
  })();
}

/** Дописує в наявну базу записи, яких бракує (нові міста). Наявних рядків не змінює. */
export function topUp(db: DB) {
  db.transaction(() => {
    insertPlaces(db, 'INSERT OR IGNORE');
  })();
}

export const isSeeded = (db: DB) =>
  (db.prepare('SELECT COUNT(*) n FROM points').get() as { n: number }).n > 0;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const db = openDb(dbFile());
  seed(db);
  const c = (t: string) => (db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n;
  console.log(
    `Демо-дані записано: пунктів ${c('points')}, адрес ${c('addresses')}, запитів ${c('help_requests')}`,
  );
}
