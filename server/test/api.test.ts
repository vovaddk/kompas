import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../src/app.ts';
import { openDb, type DB } from '../src/db.ts';
import { seed, topUp } from '../src/seed.ts';
import { simFromEnv } from '../src/sim.ts';
import { TokenBucket } from '../src/limits.ts';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AppealReceipt,
  AppealStatus,
  HelpPage,
  HelpReceipt,
  MyHelp,
  MyResponse,
  PointsPage,
  ResponseReceipt,
} from '../src/contract.ts';

const body = {
  category: 'power',
  description: 'Немає світла у трьох будинках поспіль.',
  address: 'Львів, вул. Калинова, 1',
  contact: 'demo@example.test',
  attachmentExpected: false,
};
let db: DB;
let app: Awaited<ReturnType<typeof buildApp>>;
let clock: Date;

const post = (key: string | null, payload: object = body, url = '/api/appeals') =>
  app.inject({ method: 'POST', url, payload, headers: key ? { 'idempotency-key': key } : {} });
const appeals = () => (db.prepare('SELECT COUNT(*) n FROM appeals').get() as { n: number }).n;

beforeEach(async () => {
  db = openDb(':memory:');
  seed(db);
  clock = new Date('2026-12-01T10:00:00Z');
  app = await buildApp({ db, sim: simFromEnv({}), now: () => clock, simControl: true });
});
afterEach(async () => {
  await app.close();
  db.close();
});

describe('ідемпотентність', () => {
  it('вимагає Idempotency-Key', async () => {
    expect((await post(null)).statusCode).toBe(400);
    expect((await post('ne-uuid')).statusCode).toBe(400);
  });

  it('повтор із тим самим ключем повертає ту саму відповідь і не створює дубліката', async () => {
    const k = randomUUID();
    const a = await post(k);
    const b = await post(k);
    expect(a.statusCode).toBe(201);
    expect(b.json()).toEqual(a.json());
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(appeals()).toBe(1);
  });

  it('порядок ключів JSON не впливає на хеш', async () => {
    const k = randomUUID();
    await post(k);
    expect((await post(k, Object.fromEntries(Object.entries(body).reverse()))).statusCode).toBe(
      201,
    );
  });

  it('той самий ключ з іншим тілом дає 422', async () => {
    const k = randomUUID();
    await post(k);
    expect(
      (await post(k, { ...body, description: 'Зовсім інший опис проблеми.' })).statusCode,
    ).toBe(422);
  });

  it('втрачена відповідь: запит виконано, повтор не створює другого звернення', async () => {
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    const send = (key: string) =>
      fetch(`${base}/api/appeals`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': key },
        body: JSON.stringify(body),
      });
    const k = randomUUID();
    app.sim.set({ lostRate: 1 });
    await expect(send(k)).rejects.toThrow();
    expect(appeals()).toBe(1);
    app.sim.set({ lostRate: 0 });
    const r = (await (await send(k)).json()) as AppealReceipt;
    expect(r.number).toBe('ЗВ-2026-000001');
    expect(appeals()).toBe(1);
  });
});

describe('звернення', () => {
  it('номер призначає сервер послідовно', async () => {
    const a = (await post(randomUUID())).json<AppealReceipt>();
    const b = (await post(randomUUID())).json<AppealReceipt>();
    expect([a.number, b.number]).toEqual(['ЗВ-2026-000001', 'ЗВ-2026-000002']);
  });

  it('помилки валідації названі за полями', async () => {
    const r = await post(randomUUID(), { ...body, description: 'коротко' });
    expect(r.statusCode).toBe(400);
    expect(r.json().fields.description).toMatch(/щонайменше 20/);
  });

  it('409 за застарілої версії і 200 за актуальної', async () => {
    const { id } = (await post(randomUUID())).json<AppealReceipt>();
    clock = new Date(clock.getTime() + 120_000);
    const patch = (version: number) =>
      app.inject({
        method: 'PATCH',
        url: `/api/appeals/${id}`,
        payload: { version, supplement: 'Уточнення до звернення' },
        headers: { 'idempotency-key': randomUUID() },
      });
    const stale = await patch(1);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().current.version).toBe(2);
    const ok = await patch(2);
    expect(ok.statusCode).toBe(200);
    expect(ok.json<AppealStatus>().version).toBe(3);
  });

  it('персональні відповіді не кешуються і не містять контакту', async () => {
    const { id } = (await post(randomUUID())).json<AppealReceipt>();
    const r = await app.inject(`/api/appeals/${id}`);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).not.toContain('demo@example.test');
  });

  it('вкладення: тип перевіряється за вмістом', async () => {
    const { id } = (await post(randomUUID())).json<AppealReceipt>();
    const send = (payload: Buffer) =>
      app.inject({
        method: 'POST',
        url: `/api/appeals/${id}/attachments`,
        payload,
        headers: { 'content-type': 'image/png', 'idempotency-key': randomUUID() },
      });
    expect((await send(Buffer.from('<script>alert(1)</script>'))).statusCode).toBe(400);
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(20),
    ]);
    expect((await send(png)).statusCode).toBe(201);
    expect((await app.inject(`/api/appeals/${id}`)).json<AppealStatus>().attachment).toBe(
      'received',
    );
  });
});

describe('обмеження розміру', () => {
  it('великий JSON відхиляється до обробки, вкладень не більше трьох', async () => {
    expect(
      (await post(randomUUID(), { ...body, description: 'я'.repeat(80_000) })).statusCode,
    ).toBe(413);
    const { id } = (await post(randomUUID())).json<AppealReceipt>();
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(200_000),
    ]);
    const codes = [];
    for (let i = 0; i < 4; i++)
      codes.push(
        (
          await app.inject({
            method: 'POST',
            url: `/api/appeals/${id}/attachments`,
            payload: png,
            headers: { 'content-type': 'image/png', 'idempotency-key': randomUUID() },
          })
        ).statusCode,
      );
    expect(codes).toEqual([201, 201, 201, 400]);
  });
  it('пошук адреси з текстом не кешується', async () => {
    expect(
      (await app.inject('/api/addresses?q=%D0%9B%D1%8C%D0%B2%D1%96%D0%B2')).headers[
        'cache-control'
      ],
    ).toBe('no-store');
  });
});

describe('довідкові дані', () => {
  const beyond = `('Хмельницький', 'Сміла')`;
  it('30–50 пунктів кожного типу в області', () => {
    const rows = db
      .prepare(`SELECT type, COUNT(*) n FROM points WHERE settlement NOT IN ${beyond} GROUP BY type`)
      .all() as { n: number }[];
    expect(rows).toHaveLength(7);
    for (const r of rows) {
      expect(r.n).toBeGreaterThanOrEqual(30);
      expect(r.n).toBeLessThanOrEqual(50);
    }
  });

  it('міста поза областю мають адреси й пункти всіх видів', () => {
    const rows = db
      .prepare(
        `SELECT settlement, COUNT(DISTINCT type) kinds,
           (SELECT COUNT(*) FROM addresses a WHERE a.settlement = p.settlement) addresses
         FROM points p WHERE settlement IN ${beyond} GROUP BY settlement`,
      )
      .all() as { kinds: number; addresses: number }[];
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.kinds).toBe(7);
      expect(r.addresses).toBeGreaterThanOrEqual(6);
    }
  });

  it('ETag дає 304, fields обмежує поля, near сортує', async () => {
    const r = await app.inject('/api/outages?queue=3.1');
    const again = await app.inject({
      url: '/api/outages?queue=3.1',
      headers: { 'if-none-match': String(r.headers.etag) },
    });
    expect(again.statusCode).toBe(304);
    const p = (
      await app.inject('/api/points?type=water&near=49.84,24.03&fields=id,distanceKm&limit=5')
    ).json();
    expect(Object.keys(p.items[0])).toEqual(['id', 'distanceKm']);
    const d: number[] = p.items.map((x: { distanceKm: number }) => x.distanceKm);
    expect(d).toEqual([...d].sort((a, b) => a - b));
  });

  it('полегшений стартовий пакет менший за повний', async () => {
    const lite = await app.inject('/api/bootstrap?mode=lite&queue=3.1&near=49.84,24.03');
    const full = await app.inject('/api/bootstrap?mode=full&queue=3.1&near=49.84,24.03');
    expect(lite.body.length).toBeLessThan(full.body.length / 2);
  });

  it('невідома черга та недозволені поля відхиляються', async () => {
    expect((await app.inject('/api/outages?queue=9.9')).statusCode).toBe(400);
    expect((await app.inject('/api/points?fields=id,contact')).statusCode).toBe(400);
  });

  it('інтервали графіка не перетинаються й лежать у межах доби', async () => {
    for (const q of ['1.1', '2.2', '4.1', '6.2']) {
      const { days } = (await app.inject(`/api/outages?queue=${q}`)).json();
      for (const day of days) {
        let prev = 0;
        for (const i of day.intervals) {
          expect(i.from).toBeGreaterThanOrEqual(prev);
          expect(i.to).toBeGreaterThan(i.from);
          expect(i.to).toBeLessThanOrEqual(1440);
          prev = i.to;
        }
      }
    }
  });
});

describe('обмеження частоти', () => {
  it('429 + Retry-After після вичерпання відра', async () => {
    await app.close();
    app = await buildApp({ db, sim: simFromEnv({}), writeRate: 1, writeBurst: 2 });
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await post(randomUUID())).statusCode);
    expect(codes).toEqual([201, 201, 429]);
    expect((await post(randomUUID())).headers['retry-after']).toBe('1');
  });

  it('відро поповнюється з часом', () => {
    let t = 0;
    const b = new TokenBucket(2, 1, () => t);
    expect(b.take()).toBe(0);
    expect(b.take()).toBe(1);
    t = 600;
    expect(b.take()).toBe(0);
  });
});

describe('відповідь на звернення', () => {
  const later = (ms: number) => (clock = new Date(clock.getTime() + ms));
  const status = async (id: string) =>
    (await app.inject(`/api/appeals/${id}`)).json<AppealStatus>();
  const feedback = (id: string, payload: object, key = randomUUID()) =>
    post(key, payload, `/api/appeals/${id}/feedback`);

  it('стан «Відповідь надано» завжди має текст відповіді, до нього тексту немає', async () => {
    const { id } = (await post(randomUUID())).json<AppealReceipt>();
    expect((await status(id)).answers).toEqual([]);
    later(601_000);
    const s = await status(id);
    expect(s.state).toBe('answered');
    expect(s.answers).toHaveLength(1);
    expect(s.answers[0]!.text.length).toBeGreaterThan(20);
    expect(s.answers[0]!.solved).toBeNull();
    expect(Date.parse(s.dueAt) - Date.parse(s.acceptedAt)).toBe(30 * 86_400_000);
  });

  it('«Вирішено» фіксується, «Не вирішено» повертає на розгляд і зберігає першу відповідь', async () => {
    const { id } = (await post(randomUUID())).json<AppealReceipt>();
    later(601_000);
    const a = await status(id);
    const no = await feedback(id, {
      version: a.version,
      solved: false,
      comment: 'Батареї холодні',
    });
    expect(no.statusCode).toBe(200);
    const b = no.json<AppealStatus>();
    expect(b.state).toBe('in_review');
    expect(b.version).toBeGreaterThan(a.version);
    expect(b.answers.map((x) => x.solved)).toEqual([false]);
    expect(b.supplement).toBe('Не вирішено: Батареї холодні');
    later(601_000);
    const c = await status(id);
    expect(c.state).toBe('answered');
    expect(c.version).toBeGreaterThan(b.version);
    expect(c.answers.map((x) => x.solved)).toEqual([false, null]);
    const yes = (await feedback(id, { version: c.version, solved: true })).json<AppealStatus>();
    expect(yes.answers.map((x) => x.solved)).toEqual([false, true]);
    expect(yes.version).toBeGreaterThan(c.version);
  });

  it('оцінка до відповіді й за застарілою версією дає 409, повтор ключа не подвоює', async () => {
    const { id } = (await post(randomUUID())).json<AppealReceipt>();
    expect((await feedback(id, { version: 1, solved: true })).statusCode).toBe(409);
    later(601_000);
    const { version } = await status(id);
    expect((await feedback(id, { version: version - 1, solved: true })).statusCode).toBe(409);
    const k = randomUUID();
    const one = await feedback(id, { version, solved: false, comment: 'ні' }, k);
    const two = await feedback(id, { version, solved: false, comment: 'ні' }, k);
    expect(two.json()).toEqual(one.json());
    expect((await status(id)).supplement).toBe('Не вирішено: ні');
  });

  const lookup = (number: string, code: string) =>
    app.inject({ method: 'POST', url: '/api/appeals/lookup', payload: { number, code } });

  it('номер і код відкривають звернення, контакту й тексту у відповіді немає', async () => {
    const { id, number, code } = (await post(randomUUID())).json<AppealReceipt>();
    expect(code).toMatch(/^\d{10}$/);
    const r = await lookup(number.toLowerCase(), `${code.slice(0, 3)} ${code.slice(3)}`);
    expect(r.json<AppealStatus>().id).toBe(id);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).not.toContain('demo@example.test');
    expect(r.body).not.toContain(body.description);
    expect((await app.inject(`/api/appeals/${id}`)).body).not.toContain(code);
  });

  it('хибний код і невідомий номер не розрізняються', async () => {
    const { number, code } = (await post(randomUUID())).json<AppealReceipt>();
    const wrong = code === '0000000000' ? '1111111111' : '0000000000';
    const a = await lookup(number, wrong);
    const b = await lookup('ЗВ-2026-999999', code);
    expect([a.statusCode, b.statusCode]).toEqual([404, 404]);
    expect(a.body).toBe(b.body);
  });

  it('перебір коду обмежено', async () => {
    const codes = [];
    for (let i = 0; i < 12; i++)
      codes.push((await lookup('ЗВ-2026-000001', '0000000000')).statusCode);
    expect(codes.filter((c) => c === 404)).toHaveLength(10);
    expect(codes.at(-1)).toBe(429);
  });
});

describe('запит на допомогу до кінця', () => {
  const need = {
    kind: 'need',
    category: 'power',
    title: 'Потрібна зарядна станція',
    text: 'На дві години для концентратора.',
    settlement: 'стрий',
    contact: 'author@demo.test',
    urgent: false,
  };
  const reply = { message: 'Привезу о сьомій.', contact: 'helper@demo.test' };
  const create = async () =>
    (await post(randomUUID(), need, '/api/help-requests')).json<HelpReceipt>();
  const list = async () =>
    (await app.inject('/api/help-requests?limit=100')).json<HelpPage>().items;
  const respond = (id: string, key = randomUUID()) =>
    post(key, reply, `/api/help-requests/${id}/responses`);
  const mine = (id: string, secret: string) =>
    app.inject({ url: `/api/help-requests/${id}`, headers: { 'x-secret': secret } });
  const act = (id: string, payload: object) =>
    app.inject({
      method: 'PATCH',
      url: `/api/help-requests/${id}`,
      payload,
      headers: { 'idempotency-key': randomUUID() },
    });
  const myResponse = (id: string, secret: string) =>
    app.inject({ url: `/api/help-responses/${id}`, headers: { 'x-secret': secret } });

  it('відгук доходить до автора, домовленість доходить до волонтера, закриття стирає контакти', async () => {
    const h = await create();
    const r = (await respond(h.id)).json<ResponseReceipt>();
    expect(r.number).toMatch(/^ВГ-\d{5}$/);
    const seen = (await mine(h.id, h.secret)).json<MyHelp>();
    expect(seen.number).toBe(h.number);
    expect(seen.responses[0]).toMatchObject({ ...reply, state: 'sent' });
    await act(h.id, { secret: h.secret, response: seen.responses[0]!.id, decision: 'agreed' });
    expect((await myResponse(r.id, r.secret)).json<MyResponse>().state).toBe('agreed');
    expect((await act(h.id, { secret: h.secret, state: 'done' })).statusCode).toBe(200);
    expect((await list()).some((x) => x.id === h.id)).toBe(false);
    const closed = (await mine(h.id, h.secret)).json<MyHelp>();
    expect(closed.state).toBe('done');
    expect(closed.responses[0]).toMatchObject({ message: '', contact: '', state: 'agreed' });
    const left = db.prepare(`SELECT contact FROM help_requests WHERE id = ?`).get(h.id);
    expect(left).toEqual({ contact: '' });
    // Сховище повторних відповідей теж не має пам'ятати контактів.
    const kept = db.prepare('SELECT response FROM idempotency_keys').all();
    expect(JSON.stringify(kept)).not.toMatch(/author@demo|helper@demo|Привезу/);
    expect((await respond(h.id)).statusCode).toBe(410);
    expect((await myResponse(r.id, r.secret)).json<MyResponse>().requestState).toBe('done');
  });

  it('чужі контакти, відгуки й секрети назовні не потрапляють', async () => {
    const h = await create();
    const r = (await respond(h.id)).json<ResponseReceipt>();
    const open = (await app.inject('/api/help-requests?limit=100')).body;
    const boot = (await app.inject('/api/bootstrap?mode=full')).body;
    for (const s of ['author@demo.test', 'helper@demo.test', reply.message, h.secret, r.secret]) {
      expect(open).not.toContain(s);
      expect(boot).not.toContain(s);
    }
    expect((await mine(h.id, randomUUID())).statusCode).toBe(404);
    expect((await app.inject(`/api/help-requests/${h.id}`)).statusCode).toBe(404);
    expect((await act(h.id, { secret: randomUUID(), state: 'done' })).statusCode).toBe(404);
    expect((await myResponse(r.id, randomUUID())).statusCode).toBe(404);
    expect((await mine(h.id, h.secret)).headers['cache-control']).toBe('no-store');
  });

  it('у переліку є кількість відгуків, строк і місце з точністю до міста', async () => {
    const h = await create();
    await respond(h.id);
    const x = (await list()).find((i) => i.id === h.id)!;
    expect(x).toMatchObject({ responses: 1, seeded: false, expiresAt: h.expiresAt, lat: 49.2627 });
  });

  it('повтор ключа не створює другого відгуку й повертає той самий секрет', async () => {
    const h = await create();
    const k = randomUUID();
    expect((await respond(h.id, k)).json()).toEqual((await respond(h.id, k)).json());
    expect((await mine(h.id, h.secret)).json<MyHelp>().responses).toHaveLength(1);
  });

  it('після строку запит зникає, контакти стираються', async () => {
    const h = await create();
    await respond(h.id);
    clock = new Date(clock.getTime() + 8 * 86_400_000);
    expect((await list()).some((x) => x.id === h.id)).toBe(false);
    expect((await respond(h.id)).statusCode).toBe(410);
    const m = (await mine(h.id, h.secret)).json<MyHelp>();
    expect(m.state).toBe('expired');
    expect(m.responses[0]!.contact).toBe('');
  });

  it('демо-запит позначено, контакт відгуку не зберігається, домовленість імітується', async () => {
    const x = (await list()).find((i) => i.seeded)!;
    const r = (await respond(x.id)).json<ResponseReceipt>();
    expect(
      db.prepare('SELECT contact, message FROM help_responses WHERE id = ?').get(r.id),
    ).toEqual({
      contact: '',
      message: '',
    });
    expect((await myResponse(r.id, r.secret)).json<MyResponse>().state).toBe('sent');
    clock = new Date(clock.getTime() + 61_000);
    expect((await myResponse(r.id, r.secret)).json<MyResponse>()).toMatchObject({
      state: 'agreed',
      seeded: true,
    });
    seed(db, clock);
    expect((await myResponse(r.id, r.secret)).statusCode).toBe(200);
  });

  it('не більше двадцяти чинних відгуків на запит; відхилені й демо-запити не рахуються', async () => {
    const h = await create();
    const codes = [];
    for (let i = 0; i < 21; i++) codes.push((await respond(h.id)).statusCode);
    expect(codes.filter((c) => c === 201)).toHaveLength(20);
    expect(codes.at(-1)).toBe(410);
    const first = (await mine(h.id, h.secret)).json<MyHelp>().responses[0]!;
    await act(h.id, { secret: h.secret, response: first.id, decision: 'declined' });
    expect((await respond(h.id)).statusCode).toBe(201);
    const demo = (await list()).find((x) => x.seeded)!;
    for (let i = 0; i < 21; i++) expect((await respond(demo.id)).statusCode).toBe(201);
  });

  it('строк стирає контакти й тоді, коли відкривають лише перелік', async () => {
    const h = await create();
    await respond(h.id);
    clock = new Date(clock.getTime() + 8 * 86_400_000);
    await list();
    expect(db.prepare('SELECT contact, state FROM help_requests WHERE id = ?').get(h.id)).toEqual({
      contact: '',
      state: 'expired',
    });
    expect(db.prepare('SELECT contact FROM help_responses WHERE request_id = ?').get(h.id)).toEqual(
      {
        contact: '',
      },
    );
  });

  it('запит людини з попередньої версії не вдає демо-запит і не збирає контактів', async () => {
    const id = randomUUID();
    db.prepare(
      `INSERT INTO help_requests(id, seq, kind, category, title, text, settlement, contact, urgent, created_at)
       VALUES (?, 999, 'need', 'food', 'Давній запит', 'текст', 'Львів', 'old@demo.test', 0, ?)`,
    ).run(id, clock.toISOString());
    expect((await list()).find((x) => x.id === id)!.seeded).toBe(false);
    expect((await respond(id)).statusCode).toBe(410);
  });
});

describe('база попередньої версії', () => {
  it('отримує нові стовпці, звернення й запити не змінюються', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vp-old-'));
    const file = join(dir, 'old.sqlite');
    const old = new Database(file);
    old.exec(`
      CREATE TABLE appeals (id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, number TEXT NOT NULL UNIQUE, category TEXT NOT NULL,
        description TEXT NOT NULL, address TEXT NOT NULL, contact TEXT NOT NULL, attachment_expected INTEGER NOT NULL,
        supplement TEXT, edits INTEGER NOT NULL DEFAULT 0, accepted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO appeals VALUES ('a',1,'ЗВ-2026-000001','power','опис','адреса','контакт',0,NULL,0,'2026-11-01T00:00:00Z','2026-11-01T00:00:00Z');
      CREATE TABLE help_requests (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, kind TEXT NOT NULL, category TEXT NOT NULL, title TEXT NOT NULL,
        text TEXT NOT NULL, settlement TEXT NOT NULL, contact TEXT NOT NULL, urgent INTEGER NOT NULL, photo TEXT, lat REAL, lng REAL, created_at TEXT NOT NULL);
      INSERT INTO help_requests VALUES ('h',1,'need','food','т','т','Львів','к',0,NULL,NULL,NULL,'2026-11-01T00:00:00Z');
    `);
    old.close();
    const d = openDb(file);
    expect(d.prepare('SELECT number, code, answers, rounds FROM appeals').get()).toEqual({
      number: 'ЗВ-2026-000001',
      code: null,
      answers: '[]',
      rounds: 0,
    });
    expect(d.prepare('SELECT contact, state, expires_at FROM help_requests').get()).toEqual({
      contact: 'к',
      state: 'open',
      expires_at: '2026-11-08T00:00:00.000Z',
    });
    d.close();
    // Друге відкриття нічого не додає вдруге.
    openDb(file).close();
    rmSync(dir, { recursive: true });
  });
});

describe('пошук адреси й приватність запитів', () => {
  it('шукає за словами, без «вул.» і розділових знаків', async () => {
    const { matchesAddress } = await import('../src/address-search.ts');
    expect(matchesAddress('Львів, вул. Калинова, 12', 'львів калинова')).toBe(true);
    expect(matchesAddress('Львів, вул. Калинова, 12', 'вулиця Калинова 12')).toBe(true);
    expect(matchesAddress('Львів, вул. Калинова, 12', 'Калин')).toBe(true);
    expect(matchesAddress('Львів, вул. Калинова, 12', 'Стрий Калинова')).toBe(false);
  });
  it('запит із точними координатами не кешується', async () => {
    expect((await app.inject('/api/points?near=49.83039,24.02047&limit=1')).headers['cache-control']).toBe('no-store');
    expect((await app.inject('/api/bootstrap?near=49.83039,24.02047')).headers['cache-control']).toBe('no-store');
    expect((await app.inject('/api/points?limit=1')).headers['cache-control']).toMatch(/public/);
  });
});

describe('керування стендом', () => {
  it('приймає запит лише з цього комп’ютера', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/_sim', payload: {} })).statusCode).toBe(200);
  });

  it('не пускає через локальний тунель і закодований шлях', async () => {
    const far = { 'x-forwarded-for': '203.0.113.5' };
    for (const url of ['/api/_sim', '/api/%5Fsim', '/api/_sim?x=1'])
      for (const method of ['GET', 'POST'] as const)
        expect((await app.inject({ method, url, payload: method === 'POST' ? {} : undefined, headers: far })).statusCode, `${method} ${url}`).toBe(404);
  });
});

describe('вигадані волонтери', () => {
  type Row = { id: string; title: string; settlement: string; kind: string; category: string; seq: number };
  const row = (id: string) => db.prepare('SELECT id, title, settlement, kind, category, seq FROM help_requests WHERE id = ?').get(id) as Row | undefined;

  it('Ірина зі Сміли є серед пропозицій допомоги', async () => {
    const items = (await app.inject('/api/help-requests?limit=100')).json<HelpPage>().items;
    const irina = items.find((h) => h.id === 'help-37');
    expect(irina).toMatchObject({ kind: 'offer', category: 'power', settlement: 'Сміла' });
    expect(irina?.title).toMatch(/^Ірина/);
  });

  it('topUp дописує її в базу, наповнену раніше, один раз і без змін наявного', () => {
    const before = row('help-01');
    db.prepare("DELETE FROM help_requests WHERE id = 'help-37'").run();
    topUp(db);
    topUp(db);
    expect((db.prepare("SELECT COUNT(*) n FROM help_requests WHERE id = 'help-37'").get() as { n: number }).n).toBe(1);
    expect(row('help-37')?.settlement).toBe('Сміла');
    expect(row('help-01')).toEqual(before);
  });
});

describe('справжні адреси', () => {
  const id = 'adr-smila-paskhalina-43a';
  it('Сміла, Пасхаліна 43А знаходиться пошуком', async () => {
    const r = await app.inject(`/api/addresses?q=${encodeURIComponent('пасхаліна 43а')}`);
    const items = r.json<{ items: { id: string; settlement: string }[] }>().items;
    expect(items.map((a) => a.id)).toContain(id);
  });

  it('topUp дописує її в базу, наповнену раніше', () => {
    db.prepare('DELETE FROM addresses WHERE id = ?').run(id);
    topUp(db);
    const a = db.prepare('SELECT label, settlement, lat, lng FROM addresses WHERE id = ?').get(id);
    expect(a).toMatchObject({ label: 'Сміла, вул. Юрія Пасхаліна, 43А', settlement: 'Сміла' });
  });
});

describe('справжні пункти', () => {
  const id = 'resilience-smila-paskhalina-44b';
  it('пункт незламності на Пасхаліна 44Б найближчий до Пасхаліна 43А', async () => {
    const r = await app.inject('/api/points?type=resilience&near=49.20061,31.88463&limit=3');
    const items = r.json<PointsPage>().items;
    expect(items[0]).toMatchObject({ id, settlement: 'Сміла', address: 'вул. Юрія Пасхаліна, 44Б' });
    expect(items[0]!.distanceKm).toBeLessThan(0.1);
  });

  it('topUp дописує його в базу, наповнену раніше', () => {
    db.prepare('DELETE FROM points WHERE id = ?').run(id);
    topUp(db);
    expect(db.prepare('SELECT type, settlement FROM points WHERE id = ?').get(id)).toEqual({ type: 'resilience', settlement: 'Сміла' });
  });
});
