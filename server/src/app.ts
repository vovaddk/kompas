import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import compress from '@fastify/compress';
import etag from '@fastify/etag';
import fastifyStatic from '@fastify/static';
import { constants as zlib } from 'node:zlib';
import { randomInt, randomUUID, createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Socket } from 'node:net';
import { demoAnswer } from './answers.ts';
import type {
  AppealAnswer,
  AppealReceipt,
  AppealState,
  AppealStatus,
  AttachmentReceipt,
  Bootstrap,
  DemoAddress,
  HelpActionReceipt,
  HelpPage,
  HelpReceipt,
  HelpRequest,
  HelpState,
  LatLng,
  MyHelp,
  MyResponse,
  Point,
  PointsPage,
  PointType,
  ResponseReceipt,
  ResponseState,
} from './contract.ts';
import { matchesAddress } from './address-search.ts';
import { nextSeq, type DB } from './db.ts';
import { canonical, requestHash, withIdempotency, type Stored } from './idempotency.ts';
import { KeyedLimiter, TokenBucket } from './limits.ts';
import { DemoOutageProvider, type OutageProvider } from './outages.ts';
import { SETTLEMENTS } from './seed-data.ts';
import { Sim, type SimConfig } from './sim.ts';
import {
  appealSchema,
  bootstrapQuery,
  feedbackSchema,
  fieldErrors,
  helpActionSchema,
  helpQuery,
  helpSchema,
  idempotencyKey,
  lookupSchema,
  pointsQuery,
  responseSchema,
  supplementSchema,
} from './validation.ts';

export type AppOptions = {
  db: DB;
  sim: SimConfig;
  /** Дозволяє керувати імітацією через /api/_sim. Лише для стенда. */
  simControl?: boolean;
  outages?: OutageProvider;
  distDir?: string;
  now?: () => Date;
  /** Загальна місткість запису, запитів/с (0 — без обмеження). */
  writeRate?: number;
  writeBurst?: number;
  /** Обмеження на одну адресу, запитів/с (0 — без обмеження). */
  clientRate?: number;
  clientBurst?: number;
  /** Спроб відкрити звернення за номером і кодом на одну адресу, за секунду (0 — без обмеження). */
  lookupRate?: number;
  logger?: boolean;
};

const DAY_MS = 86_400_000;
/** Загальний строк розгляду звернення. */
const DUE_MS = 30 * DAY_MS;
/** Запит на допомогу, про який автор забув, не висить вічно. */
const HELP_TTL_MS = 7 * DAY_MS;
const RESPONSES_PER_REQUEST = 20;
const LOOKUP_BURST = 10;
const newCode = () => String(randomInt(10 ** 10)).padStart(10, '0');
const helpNumber = (seq: number) => `ДП-${String(seq).padStart(5, '0')}`;
const responseNumber = (seq: number) => `ВГ-${String(seq).padStart(5, '0')}`;
/** Демо-запити з seed; решту створили люди, навіть якщо секрету вони не мають. */
const isSeeded = (id: string) => id.startsWith('help-');
/** Точнішого місця, ніж назва населеного пункту, автор не дає: на мапі це його осередок. */
const townCenter = (name: string): LatLng | null => {
  const t = SETTLEMENTS.find((s) => s[0].toLowerCase() === name.trim().toLowerCase());
  return t ? { lat: t[1], lng: t[2] } : null;
};
const ATTACHMENT_MAX = 8 * 1024 * 1024;
const ATTACHMENTS_PER_APPEAL = 3;
/** Межа для JSON-запитів: найдовше звернення значно менше. */
const JSON_MAX = 64 * 1024;
const MIME_OK = ['image/webp', 'image/jpeg', 'image/png', 'application/pdf'];

/** Вміст має відповідати заявленому типу: заголовку Content-Type не віримо. */
function sniff(b: Buffer): string | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP')
    return 'image/webp';
  if (b.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

function km(a: LatLng, b: LatLng): number {
  const r = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * r) / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return Math.round(12742 * Math.asin(Math.sqrt(h)) * 10) / 10;
}

type AppealRow = {
  id: string;
  number: string;
  category: AppealStatus['category'];
  attachment_expected: number;
  supplement: string | null;
  edits: number;
  accepted_at: string;
  updated_at: string;
  has_attachment: number;
  code: string | null;
  answers: string;
  solved: number | null;
  rounds: number;
  reopened_at: string | null;
};
type ResponseRow = {
  id: string;
  seq: number;
  request_id: string;
  message: string;
  contact: string;
  secret: string;
  state: ResponseState;
  created_at: string;
};
type HelpRow = {
  id: string;
  kind: HelpRequest['kind'];
  category: HelpRequest['category'];
  title: string;
  text: string;
  settlement: string;
  urgent: number;
  photo: string | null;
  lat: number | null;
  lng: number | null;
  created_at: string;
  seq: number;
  state: HelpState;
  secret: string | null;
  expires_at: string | null;
  n: number;
};
type PointRow = Omit<Point, 'is24x7' | 'services'> & { is24x7: number; services: string };

export async function buildApp(o: AppOptions): Promise<FastifyInstance & { sim: Sim }> {
  const app = Fastify({ logger: o.logger ?? false, bodyLimit: JSON_MAX, trustProxy: 'loopback' });
  const { db } = o;
  const now = o.now ?? (() => new Date());
  const outages = o.outages ?? new DemoOutageProvider();
  const sim = new Sim(o.sim);
  const seededAt = () =>
    (
      db.prepare(`SELECT value FROM meta WHERE key = 'seeded_at'`).get() as
        { value: string } | undefined
    )?.value ?? now().toISOString();

  // --- Лічильник байтів на сокетах: незалежна звірка показника D для стенда ---
  const sockets = new Set<Socket>();
  /** З'єднання самого стенда: його службові відповіді не належать до трафіку користувача. */
  const control = new WeakSet<Socket>();
  const closed = { out: 0 };
  let baseline = { out: 0, requests: 0, writes: 0 };
  let requests = 0;
  let writes = 0;
  app.server.on('connection', (s: Socket) => {
    sockets.add(s);
    s.on('close', () => {
      if (!control.has(s)) closed.out += s.bytesWritten;
      sockets.delete(s);
    });
  });
  const bytesOut = () =>
    closed.out + [...sockets].reduce((n, s) => n + (control.has(s) ? 0 : s.bytesWritten), 0);

  app.addHook('onRequest', async (req) => {
    if (req.url.startsWith('/api/_')) return void control.add(req.raw.socket);
    requests++;
    if (req.method === 'POST' || req.method === 'PATCH') writes++;
    (req as { t0?: number }).t0 = performance.now();
  });
  sim.register(app);
  app.addHook('onSend', async (req, reply, payload) => {
    // Клієнт віднімає час обробки від TTFB, щоб отримати чисту мережеву затримку L.
    const t0 = (req as { t0?: number }).t0;
    if (t0 !== undefined)
      reply.header('server-timing', `app;dur=${(performance.now() - t0).toFixed(1)}`);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'same-origin');
    reply.header('x-frame-options', 'DENY');
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=(self)');
    reply.header(
      'content-security-policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; " +
        "font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; " +
        "base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    );
    return payload;
  });

  await app.register(etag);
  await app.register(compress, {
    threshold: 512,
    encodings: ['br', 'gzip'],
    brotliOptions: { params: { [zlib.BROTLI_PARAM_QUALITY]: 5 } },
  });
  app.addContentTypeParser(MIME_OK, { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  const writeBucket = o.writeRate
    ? new TokenBucket(o.writeRate, o.writeBurst ?? o.writeRate)
    : null;
  const perClient = o.clientRate
    ? new KeyedLimiter(o.clientRate, o.clientBurst ?? o.clientRate)
    : null;
  const lookups = o.lookupRate === 0 ? null : new KeyedLimiter(o.lookupRate ?? 0.1, LOOKUP_BURST);
  /** true, якщо відповідь 429 уже надіслано. */
  const limited = (req: FastifyRequest, reply: FastifyReply, guess = false): boolean => {
    // Спершу загальна місткість: відмова через неї не має коштувати клієнтові власного маркера.
    const wait =
      writeBucket?.take() || perClient?.take(req.ip) || (guess ? lookups?.take(req.ip) : 0) || 0;
    if (!wait) return false;
    void reply
      .code(429)
      .header('retry-after', String(wait))
      .header('cache-control', 'no-store')
      .send({ error: 'rate_limited', message: `Забагато запитів. Повторіть через ${wait} с.` });
    return true;
  };

  const bad = (reply: FastifyReply, fields: Record<string, string>) =>
    reply
      .code(400)
      .header('cache-control', 'no-store')
      .send({ error: 'validation', message: 'Перевірте поля форми.', fields });

  // Довідкові дані можна перевіряти через ETag; транзакційні не зберігаються ніде.
  const reference = (reply: FastifyReply, maxAge: number) =>
    reply.header('cache-control', `public, max-age=${maxAge}, must-revalidate`);
  const priv = (reply: FastifyReply) => reply.header('cache-control', 'no-store');

  /** Спільний шлях для всіх записів: ключ → робота → одна транзакція. */
  async function idempotent(
    req: FastifyRequest,
    reply: FastifyReply,
    hashBody: string | Buffer,
    run: () => Stored,
  ) {
    priv(reply);
    const key = idempotencyKey.safeParse(req.headers['idempotency-key']);
    if (!key.success)
      return reply
        .code(400)
        .send({ error: 'idempotency_key_required', message: key.error.issues[0]!.message });
    await sim.work();
    const path = req.url.split('?')[0]!;
    const res = withIdempotency(db, key.data, requestHash(req.method, path, hashBody), run);
    if (res.kind === 'mismatch')
      return reply.code(422).send({
        error: 'idempotency_mismatch',
        message: 'Цей Idempotency-Key уже використано для іншого вмісту.',
      });
    if (res.kind === 'replay') reply.header('idempotent-replayed', 'true');
    return reply.code(res.result.status).send(res.result.body);
  }

  // ------------------------------------------------------------------ довідкові дані
  app.get('/api/ping', async (_q, reply) => {
    reply.header('cache-control', 'no-store').type('text/plain');
    return 'ok';
  });

  app.get('/api/outages', async (req, reply) => {
    const queue = String((req.query as { queue?: string }).queue ?? '');
    const s = outages.schedule(queue, now());
    if (!s) return bad(reply, { queue: 'Невідома черга.' });
    reference(reply, 0);
    return s;
  });

  app.get('/api/addresses', async (req, reply) => {
    const q = String((req.query as { q?: string }).q ?? '')
      .trim()
      .slice(0, 80)
      .toLowerCase();
    // Набраний текст не має лишатися в жодному кеші.
    if (q) priv(reply);
    else reference(reply, 3600);
    const all = db.prepare('SELECT * FROM addresses ORDER BY label').all() as DemoAddress[];
    return {
      demo: true,
      source: 'Вигадані адреси',
      updatedAt: seededAt(),
      items: all.filter((a) => matchesAddress(a.label, q)).slice(0, q ? 12 : 100),
    };
  });

  const loadPoints = (types?: PointType[], open24?: boolean): Point[] => {
    const where: string[] = [];
    if (types?.length) where.push(`type IN (${types.map(() => '?').join(',')})`);
    if (open24) where.push('is24x7 = 1');
    const rows = db
      .prepare(
        `SELECT * FROM points ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY settlement, name, id`,
      )
      .all(...(types ?? [])) as PointRow[];
    return rows.map((r) => ({
      ...r,
      is24x7: !!r.is24x7,
      services: JSON.parse(r.services) as Point['services'],
    }));
  };
  const sortNear = (items: Point[], near?: LatLng): Point[] =>
    near
      ? items
          .map((p) => ({ ...p, distanceKm: km(near, p) }))
          .sort((a, b) => a.distanceKm - b.distanceKm)
      : items;
  const project = (p: Point, fields?: readonly string[]): Partial<Point> =>
    fields?.length
      ? (Object.fromEntries(fields.map((f) => [f, p[f as keyof Point]])) as Partial<Point>)
      : p;

  app.get('/api/points', async (req, reply) => {
    const q = pointsQuery.safeParse(req.query);
    if (!q.success) return bad(reply, fieldErrors(q.error));
    const { type, near, fields, open24, limit, offset } = q.data;
    const items = sortNear(loadPoints(type, !!open24), near);
    // Точне місце людини не має осідати в жодному кеші, навіть у HTTP-кеші браузера.
    if (near) priv(reply);
    else reference(reply, 300);
    const page: PointsPage = {
      demo: true,
      source: 'Вигадані дані прототипу',
      updatedAt: seededAt(),
      total: items.length,
      limit,
      offset,
      items: items.slice(offset, offset + limit).map((p) => project(p, fields)),
    };
    return page;
  });

  /** Строк минув або запит закрито: контакти людей більше не потрібні, і ми їх стираємо. */
  const purgeHelp = () => {
    db.prepare(
      `UPDATE help_requests SET state = 'expired', contact = ''
       WHERE state = 'open' AND expires_at IS NOT NULL AND expires_at <= ?`,
    ).run(now().toISOString());
    db.prepare(
      `UPDATE help_responses SET contact = '', message = ''
       WHERE (contact <> '' OR message <> '')
         AND request_id IN (SELECT id FROM help_requests WHERE state <> 'open')`,
    ).run();
  };

  const helpList = (kind: string | undefined, rich: boolean, limit: number, offset: number) => {
    // Контакт автора назовні не віддається.
    const cols = `id, kind, category, title, text, settlement, urgent, photo, lat, lng, created_at, secret, expires_at,
      (SELECT COUNT(*) FROM help_responses r WHERE r.request_id = help_requests.id AND r.state <> 'declined') n`;
    purgeHelp();
    const open = `state = 'open' AND (expires_at IS NULL OR expires_at > ?)`;
    const w = kind ? `WHERE ${open} AND kind = ?` : `WHERE ${open}`;
    const at = now().toISOString();
    const args = kind ? [at, kind] : [at];
    const total = (
      db.prepare(`SELECT COUNT(*) n FROM help_requests ${w}`).get(...args) as { n: number }
    ).n;
    const rows = db
      .prepare(
        `SELECT ${cols} FROM help_requests ${w} ORDER BY urgent DESC, created_at DESC LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, offset) as HelpRow[];
    const items: HelpRequest[] = rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      category: r.category,
      title: r.title,
      text: r.text,
      settlement: r.settlement,
      urgent: !!r.urgent,
      photo: rich ? r.photo : null,
      createdAt: r.created_at,
      responses: r.n,
      expiresAt: r.expires_at,
      seeded: isSeeded(r.id),
      ...(rich && r.lat !== null && r.lng !== null ? { lat: r.lat, lng: r.lng } : {}),
    }));
    return { total, items };
  };

  app.get('/api/help-requests', async (req, reply) => {
    const q = helpQuery.safeParse(req.query);
    if (!q.success) return bad(reply, fieldErrors(q.error));
    const r = helpList(q.data.kind, q.data.photos === '1', q.data.limit, q.data.offset);
    reference(reply, 0);
    const page: HelpPage = {
      demo: true,
      source: 'Вигадані дані прототипу',
      updatedAt: seededAt(),
      ...r,
      limit: q.data.limit,
      offset: q.data.offset,
    };
    return page;
  });

  app.get('/api/bootstrap', async (req, reply) => {
    const q = bootstrapQuery.safeParse(req.query);
    if (!q.success) return bad(reply, fieldErrors(q.error));
    const lite = q.data.mode === 'lite';
    let fields = lite
      ? ['id', 'type', 'name', 'settlement', 'address', 'hours']
      : [
          'id',
          'type',
          'name',
          'settlement',
          'address',
          'hours',
          'is24x7',
          'services',
          'lat',
          'lng',
        ];
    if (q.data.near) fields = [...fields, 'distanceKm'];
    const points = sortNear(loadPoints(['resilience']), q.data.near).slice(0, lite ? 3 : 12);
    if (q.data.near) priv(reply);
    else reference(reply, 0);
    const b: Bootstrap = {
      demo: true,
      source: 'Вигадані дані прототипу',
      updatedAt: seededAt(),
      queues: outages.queues(),
      outage: q.data.queue ? outages.schedule(q.data.queue, now()) : null,
      points: points.map((p) => project(p, fields)),
      help: helpList('need', !lite, lite ? 3 : 6, 0).items,
    };
    return b;
  });

  // ------------------------------------------------------------------ транзакційні дані
  app.post('/api/help-requests', async (req, reply) => {
    if (limited(req, reply)) return reply;
    const v = helpSchema.safeParse(req.body);
    if (!v.success) return bad(reply, fieldErrors(v.error));
    return idempotent(req, reply, canonical(v.data), () => {
      const d = v.data;
      const seq = nextSeq(db, 'help');
      const id = randomUUID();
      const at = now();
      const acceptedAt = at.toISOString();
      const expiresAt = new Date(at.getTime() + HELP_TTL_MS).toISOString();
      const secret = randomUUID();
      const spot = townCenter(d.settlement);
      db.prepare(
        `INSERT INTO help_requests(id, seq, kind, category, title, text, settlement, contact, urgent, photo, lat, lng, created_at, secret, expires_at)
         VALUES (?,?,?,?,?,?,?,?,?,NULL,?,?,?,?,?)`,
      ).run(
        id,
        seq,
        d.kind,
        d.category,
        d.title,
        d.text,
        d.settlement,
        d.contact,
        d.urgent ? 1 : 0,
        spot?.lat ?? null,
        spot?.lng ?? null,
        acceptedAt,
        secret,
        expiresAt,
      );
      const r: HelpReceipt = { id, number: helpNumber(seq), acceptedAt, expiresAt, secret };
      return { status: 201, body: r };
    });
  });

  purgeHelp();
  // На тихому сервері нікому нагадати про строк: стираємо й без запитів.
  const purging = setInterval(purgeHelp, 3_600_000);
  purging.unref();
  app.addHook('onClose', async () => clearInterval(purging));
  const helpRow = (id: string) =>
    db.prepare('SELECT * FROM help_requests WHERE id = ?').get(id) as HelpRow | undefined;
  const notFound = { error: 'not_found', message: 'Запит не знайдено.' };
  const myHelp = (r: HelpRow): MyHelp => ({
    id: r.id,
    number: helpNumber(r.seq),
    state: r.state,
    acceptedAt: r.created_at,
    expiresAt: r.expires_at,
    responses: (
      db
        .prepare('SELECT * FROM help_responses WHERE request_id = ? ORDER BY seq')
        .all(r.id) as ResponseRow[]
    ).map((x) => ({
      id: x.id,
      number: responseNumber(x.seq),
      message: x.message,
      contact: x.contact,
      createdAt: x.created_at,
      state: x.state,
    })),
  });

  // Секрет іде заголовком: у адресах і журналах його не лишається.
  app.get('/api/help-requests/:id', async (req, reply) => {
    priv(reply);
    purgeHelp();
    const r = helpRow((req.params as { id: string }).id);
    // Чужий секрет і невідомий запит не розрізняються.
    if (!r?.secret || r.secret !== req.headers['x-secret']) return reply.code(404).send(notFound);
    return myHelp(r);
  });

  app.patch('/api/help-requests/:id', async (req, reply) => {
    if (limited(req, reply)) return reply;
    const v = helpActionSchema.safeParse(req.body);
    if (!v.success) return bad(reply, fieldErrors(v.error));
    const { id } = req.params as { id: string };
    return idempotent(req, reply, canonical(v.data), () => {
      purgeHelp();
      const r = helpRow(id);
      const d = v.data;
      if (!r?.secret || r.secret !== d.secret) return { status: 404, body: notFound };
      if (r.state !== 'open')
        return { status: 410, body: { error: 'closed', message: 'Запит уже закрито.' } };
      if ('state' in d) {
        db.prepare(`UPDATE help_requests SET state = ?, contact = '' WHERE id = ?`).run(
          d.state,
          id,
        );
        purgeHelp();
      } else {
        const n = db
          .prepare('UPDATE help_responses SET state = ? WHERE id = ? AND request_id = ?')
          .run(d.decision, d.response, id).changes;
        if (!n)
          return { status: 404, body: { error: 'not_found', message: 'Відгук не знайдено.' } };
      }
      const done = helpRow(id)!;
      const out: HelpActionReceipt = {
        id,
        number: helpNumber(done.seq),
        acceptedAt: now().toISOString(),
        state: done.state,
      };
      return { status: 200, body: out };
    });
  });

  app.post('/api/help-requests/:id/responses', async (req, reply) => {
    if (limited(req, reply)) return reply;
    const v = responseSchema.safeParse(req.body);
    if (!v.success) return bad(reply, fieldErrors(v.error));
    const { id } = req.params as { id: string };
    return idempotent(req, reply, canonical(v.data), () => {
      purgeHelp();
      const r = helpRow(id);
      if (!r) return { status: 404, body: notFound };
      if (r.state !== 'open')
        return {
          status: 410,
          body: { error: 'closed', message: 'Запит уже закрито, відгук не потрібен.' },
        };
      const demo = isSeeded(id);
      // Запит, створений до появи секретів: автор відгуків не побачить, тож контактів не збираємо.
      if (!demo && !r.secret)
        return {
          status: 410,
          body: { error: 'closed', message: 'На цей запит відгукнутися вже не можна.' },
        };
      const have = (
        db
          .prepare(
            `SELECT COUNT(*) n FROM help_responses WHERE request_id = ? AND state <> 'declined'`,
          )
          .get(id) as { n: number }
      ).n;
      if (!demo && have >= RESPONSES_PER_REQUEST)
        return {
          status: 410,
          body: { error: 'enough', message: 'На цей запит уже відгукнулося достатньо людей.' },
        };
      const seq = nextSeq(db, 'response');
      const rid = randomUUID();
      const secret = randomUUID();
      const acceptedAt = now().toISOString();
      // У демо-запиту автора немає: контакт, якого ніхто не прочитає, не зберігаємо.
      const keep = !demo;
      db.prepare(
        `INSERT INTO help_responses(id, seq, request_id, message, contact, secret, created_at) VALUES (?,?,?,?,?,?,?)`,
      ).run(
        rid,
        seq,
        id,
        keep ? v.data.message : '',
        keep ? v.data.contact : '',
        secret,
        acceptedAt,
      );
      const out: ResponseReceipt = { id: rid, number: responseNumber(seq), acceptedAt, secret };
      return { status: 201, body: out };
    });
  });

  app.get('/api/help-responses/:id', async (req, reply) => {
    priv(reply);
    purgeHelp();
    const x = db
      .prepare('SELECT * FROM help_responses WHERE id = ?')
      .get((req.params as { id: string }).id) as ResponseRow | undefined;
    if (!x || x.secret !== req.headers['x-secret'])
      return reply.code(404).send({ error: 'not_found', message: 'Відгук не знайдено.' });
    const r = helpRow(x.request_id);
    const seeded = isSeeded(x.request_id);
    // Демонстраційний автор погоджується через хвилину, як і розгляд звернень.
    const state: ResponseState =
      seeded && now().getTime() - Date.parse(x.created_at) >= 60_000 ? 'agreed' : x.state;
    const out: MyResponse = {
      id: x.id,
      number: responseNumber(x.seq),
      acceptedAt: x.created_at,
      state,
      requestState: r?.state ?? 'withdrawn',
      seeded,
    };
    return out;
  });

  app.post('/api/appeals', async (req, reply) => {
    if (limited(req, reply)) return reply;
    const v = appealSchema.safeParse(req.body);
    if (!v.success) return bad(reply, fieldErrors(v.error));
    return idempotent(req, reply, canonical(v.data), () => {
      const d = v.data;
      const seq = nextSeq(db, 'appeal');
      const at = now();
      const acceptedAt = at.toISOString();
      const number = `ЗВ-${at.getUTCFullYear()}-${String(seq).padStart(6, '0')}`;
      // id непередбачуваний: статус читається без облікового запису, лише за цим ідентифікатором.
      const id = randomUUID();
      const code = newCode();
      db.prepare(
        `INSERT INTO appeals(id, seq, number, category, description, address, contact, attachment_expected, accepted_at, updated_at, code)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        id,
        seq,
        number,
        d.category,
        d.description,
        d.address,
        d.contact,
        d.attachmentExpected ? 1 : 0,
        acceptedAt,
        acceptedAt,
        code,
      );
      const r: AppealReceipt = { id, number, acceptedAt, version: 1, code };
      return { status: 201, body: r };
    });
  });

  const appealStatus = (id: string): AppealStatus | null => {
    const r = db
      .prepare(
        `SELECT a.*, EXISTS(SELECT 1 FROM attachments t WHERE t.appeal_id = a.id) has_attachment FROM appeals a WHERE id = ?`,
      )
      .get(id) as AppealRow | undefined;
    if (!r) return null;
    // Демонстраційний розгляд: «на розгляді» через 1 хв, «відповідь надано» через 10 хв.
    // Повернене на розгляд звернення проходить його знову, вже без реєстрації.
    const from = Date.parse(r.reopened_at ?? r.accepted_at);
    const age = now().getTime() - from;
    const stage = age >= 600_000 ? 2 : age >= 60_000 || r.rounds > 0 ? 1 : 0;
    const states: AppealState[] = ['received', 'in_review', 'answered'];
    const stageAt = from + [0, r.rounds > 0 ? 0 : 60_000, 600_000][stage]!;
    const answers = JSON.parse(r.answers) as AppealAnswer[];
    if (stage === 2)
      answers.push({
        text: demoAnswer(r.category, r.rounds),
        at: new Date(stageAt).toISOString(),
        solved: r.solved === null ? null : !!r.solved,
      });
    return {
      id: r.id,
      number: r.number,
      state: states[stage]!,
      // Повернення на розгляд зменшує stage на один: раунд додає два, тож версія лише зростає.
      version: 1 + stage + r.edits + 2 * r.rounds,
      acceptedAt: r.accepted_at,
      updatedAt: new Date(Math.max(stageAt, Date.parse(r.updated_at))).toISOString(),
      category: r.category,
      attachment: r.has_attachment ? 'received' : r.attachment_expected ? 'expected' : 'none',
      supplement: r.supplement,
      dueAt: new Date(from + DUE_MS).toISOString(),
      answers,
    };
  };

  // Звернення на іншому пристрої. POST: номер і код не потрапляють в адреси, журнали й кеш.
  app.post('/api/appeals/lookup', async (req, reply) => {
    priv(reply);
    if (limited(req, reply, true)) return reply;
    const v = lookupSchema.safeParse(req.body);
    if (!v.success) return bad(reply, fieldErrors(v.error));
    await sim.work();
    const row = db.prepare('SELECT id, code FROM appeals WHERE number = ?').get(v.data.number) as
      { id: string; code: string | null } | undefined;
    if (!row?.code || row.code !== v.data.code)
      return reply.code(404).send({
        error: 'not_found',
        message: 'Звернення з таким номером і кодом немає. Перевірте обидва.',
      });
    return appealStatus(row.id);
  });

  // «Вирішено» або «Не вирішено»: друге повертає звернення на розгляд.
  app.post('/api/appeals/:id/feedback', async (req, reply) => {
    if (limited(req, reply)) return reply;
    const v = feedbackSchema.safeParse(req.body);
    if (!v.success) return bad(reply, fieldErrors(v.error));
    const { id } = req.params as { id: string };
    return idempotent(req, reply, canonical(v.data), () => {
      const cur = appealStatus(id);
      if (!cur)
        return { status: 404, body: { error: 'not_found', message: 'Звернення не знайдено.' } };
      if (cur.version !== v.data.version || cur.state !== 'answered')
        return {
          status: 409,
          body: {
            error: 'version_conflict',
            message: 'Звернення змінилося на сервері після того, як ви його відкрили.',
            current: cur,
          },
        };
      const at = now().toISOString();
      const { solved, comment } = v.data;
      if (solved)
        db.prepare(
          'UPDATE appeals SET solved = 1, edits = edits + 1, updated_at = ? WHERE id = ?',
        ).run(at, id);
      else {
        const answers = cur.answers.map((a, i) =>
          i === cur.answers.length - 1 ? { ...a, solved: false } : a,
        );
        const note = comment ? `Не вирішено: ${comment}` : null;
        const supplement = [cur.supplement, note].filter(Boolean).join('\n\n') || null;
        db.prepare(
          `UPDATE appeals SET answers = ?, solved = NULL, rounds = rounds + 1, reopened_at = ?,
             edits = edits + 1, supplement = ?, updated_at = ? WHERE id = ?`,
        ).run(JSON.stringify(answers), at, supplement, at, id);
      }
      return { status: 200, body: appealStatus(id) };
    });
  });

  app.get('/api/appeals/:id', async (req, reply) => {
    priv(reply);
    const s = appealStatus((req.params as { id: string }).id);
    if (!s) return reply.code(404).send({ error: 'not_found', message: 'Звернення не знайдено.' });
    return s;
  });

  // Доповнення звернення з перевіркою версії: саме тут можливий конфлікт 409.
  app.patch('/api/appeals/:id', async (req, reply) => {
    if (limited(req, reply)) return reply;
    const v = supplementSchema.safeParse(req.body);
    if (!v.success) return bad(reply, fieldErrors(v.error));
    const { id } = req.params as { id: string };
    return idempotent(req, reply, canonical(v.data), () => {
      const cur = appealStatus(id);
      if (!cur)
        return { status: 404, body: { error: 'not_found', message: 'Звернення не знайдено.' } };
      if (cur.version !== v.data.version)
        return {
          status: 409,
          body: {
            error: 'version_conflict',
            message: 'Звернення змінилося на сервері після того, як ви його відкрили.',
            current: cur,
          },
        };
      const text = cur.supplement ? `${cur.supplement}\n\n${v.data.supplement}` : v.data.supplement;
      db.prepare(
        'UPDATE appeals SET supplement = ?, edits = edits + 1, updated_at = ? WHERE id = ?',
      ).run(text, now().toISOString(), id);
      return { status: 200, body: appealStatus(id) };
    });
  });

  app.post(
    '/api/appeals/:id/attachments',
    { bodyLimit: ATTACHMENT_MAX + 1024 },
    async (req, reply) => {
      if (limited(req, reply)) return reply;
      const { id } = req.params as { id: string };
      if (!Buffer.isBuffer(req.body))
        return bad(reply, { attachment: 'Дозволено WebP, JPEG, PNG або PDF.' });
      const body = req.body;
      if (body.length > ATTACHMENT_MAX)
        return bad(reply, { attachment: 'Файл завеликий: щонайбільше 8 МБ.' });
      const mime = sniff(body);
      if (!mime || mime !== req.headers['content-type']?.split(';')[0])
        return bad(reply, { attachment: 'Вміст файлу не відповідає його типу.' });
      let name = 'vkladennia';
      try {
        name = decodeURIComponent(String(req.headers['x-file-name'] ?? name))
          .replace(/[^\p{L}\p{N}._ -]/gu, '_')
          .slice(0, 120);
      } catch {
        /* некоректне кодування назви: лишається типова */
      }
      return idempotent(req, reply, createHash('sha256').update(body).digest(), () => {
        if (!appealStatus(id))
          return { status: 404, body: { error: 'not_found', message: 'Звернення не знайдено.' } };
        const have = (
          db.prepare('SELECT COUNT(*) n FROM attachments WHERE appeal_id = ?').get(id) as {
            n: number;
          }
        ).n;
        if (have >= ATTACHMENTS_PER_APPEAL)
          return {
            status: 400,
            body: {
              error: 'validation',
              message: `До звернення вже додано ${ATTACHMENTS_PER_APPEAL} вкладення.`,
            },
          };
        const attachmentId = randomUUID();
        const acceptedAt = now().toISOString();
        db.prepare(
          'INSERT INTO attachments(id, appeal_id, name, mime, bytes, data, accepted_at) VALUES (?,?,?,?,?,?,?)',
        ).run(attachmentId, id, name, mime, body.length, body, acceptedAt);
        const r: AttachmentReceipt = { appealId: id, attachmentId, bytes: body.length, acceptedAt };
        return { status: 201, body: r };
      });
    },
  );

  // ------------------------------------------------------------------ керування стендом
  if (o.simControl) {
    // Керування імітацією приймається лише з цього ж комп'ютера. Локальний тунель підключається
    // з 127.0.0.1, тому перевіряється й адреса клієнта з X-Forwarded-For (`req.ip`, trustProxy).
    // Маршрут береться знайдений маршрутизатором, а не сирий URL: `/api/%5Fsim` веде туди ж.
    const local = (a: string | undefined) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(a ?? '');
    app.addHook('onRequest', async (req, reply) => {
      if (req.routeOptions.url === '/api/_sim' && !(local(req.socket.remoteAddress) && local(req.ip)))
        return reply.code(404).send({ error: 'not_found', message: 'Не знайдено.' });
    });
    app.post('/api/_sim', async (req) => {
      const { resetStats, ...patch } = (req.body ?? {}) as Partial<SimConfig> & {
        resetStats?: boolean;
      };
      sim.set(patch);
      if (resetStats) baseline = { out: bytesOut(), requests, writes };
      return { sim: sim.cfg };
    });
    const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    app.get('/api/_sim', async () => ({
      sim: sim.cfg,
      bytesOut: bytesOut() - baseline.out,
      requests: requests - baseline.requests,
      writes: writes - baseline.writes,
      waiting: sim.queueLength(),
      appeals: count('SELECT COUNT(*) n FROM appeals'),
      duplicates: count(
        'SELECT COALESCE(SUM(c - 1), 0) n FROM (SELECT COUNT(*) c FROM appeals GROUP BY description)',
      ),
    }));
  }

  app.setErrorHandler((err: { statusCode?: number; message: string }, req, reply) => {
    const code =
      err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (code === 500) req.log.error(err);
    const message =
      code === 413
        ? 'Дані завеликі: файл щонайбільше 8 МБ.'
        : code === 415
          ? 'Непідтримуваний тип даних.'
          : code === 500
            ? 'Внутрішня помилка сервера.'
            : 'Некоректний запит.';
    return reply.code(code).send({ error: code === 500 ? 'internal' : 'bad_request', message });
  });

  // ------------------------------------------------------------------ статичні файли
  const dist = o.distDir;
  if (dist && existsSync(join(dist, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: dist,
      preCompressed: true,
      cacheControl: false,
      index: false,
      setHeaders(reply, path) {
        const hashed = /[\\/]assets[\\/]/.test(path);
        reply.header('cache-control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
    app.get('/', (_req, reply) => reply.sendFile('index.html'));
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split('?')[0]!;
      if (req.method !== 'GET' || path.startsWith('/api/') || /\.[a-z0-9]+$/i.test(path))
        return reply.code(404).send({ error: 'not_found', message: 'Не знайдено.' });
      return reply.sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((_req, reply) =>
      reply.code(404).send({ error: 'not_found', message: 'Не знайдено.' }),
    );
  }

  // Fastify — thenable: через await тип розгортається до голого екземпляра, хоча об'єкт той самий.
  return Object.assign(app, { sim }) as never;
}
