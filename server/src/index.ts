import { buildApp } from './app.ts';
import { openDb } from './db.ts';
import { dbFile, distDir, host, port } from './env.ts';
import { isSeeded, seed, topUp } from './seed.ts';
import { simFromEnv } from './sim.ts';

const db = openDb(dbFile());
if (!isSeeded(db)) seed(db);
else topUp(db);

const simControl = process.env.SIM_CONTROL === '1';
const app = await buildApp({
  db,
  sim: simFromEnv(),
  simControl,
  distDir: distDir(),
  logger: process.env.LOG === '1',
  // Стенд вимикає ліміти (0), щоб вони не змішувалися з імітованими збоями.
  writeRate: Number(process.env.WRITE_RATE ?? 50),
  writeBurst: Number(process.env.WRITE_BURST ?? 100),
  clientRate: Number(process.env.CLIENT_RATE ?? 5),
  clientBurst: Number(process.env.CLIENT_BURST ?? 20),
});
await app.listen({ port: port(), host: host() });
console.log(
  `Сервер: http://${host()}:${port()}${simControl ? ' (керування імітацією увімкнено)' : ''}`,
);

for (const s of ['SIGINT', 'SIGTERM'] as const)
  process.on(s, () => {
    void app.close().then(() => {
      db.close();
      process.exit(0);
    });
  });
