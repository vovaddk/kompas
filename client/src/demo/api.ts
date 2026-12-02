import type {
  AppealAnswer, AppealCategory, AppealStatus, DemoAddress, HelpRequest, HelpState, LatLng, MyHelp, MyResponse, Point,
  PointType, ResponseState,
} from '../../../server/src/contract.ts';
import { matchesAddress } from '../../../server/src/address-search.ts';
import { demoAnswer } from '../../../server/src/answers.ts';
import { DemoOutageProvider } from '../../../server/src/outages.ts';
import { makeAddresses, makeHelp, makePoints, SETTLEMENTS, type HelpSeed } from '../../../server/src/seed-data.ts';
import {
  appealSchema, bootstrapQuery, feedbackSchema, fieldErrors, helpActionSchema, helpQuery, helpSchema, idempotencyKey,
  lookupSchema, pointsQuery, responseSchema, supplementSchema,
} from '../../../server/src/validation.ts';
import { db } from '../core/db.ts';

/**
 * Імітація API для GitHub Pages, де сервера немає. Правила й перевірки ті самі, що в server/src/app.ts,
 * схеми та демо-дані імпортовано звідти. Нічого не залишає браузера.
 * Описи й контакти не зберігаються: для показу статусів вони не потрібні.
 */
type Reply = { status: number; body: unknown };
type Appeal = {
  id: string; number: string; code: string; category: AppealCategory; expected: boolean; attachments: number;
  acceptedAt: string; updatedAt: string; supplement: string | null; edits: number; rounds: number;
  solved: boolean | null; reopenedAt: string | null; answers: AppealAnswer[];
};
type Help = HelpRequest & { seq: number; secret: string | null; state: HelpState };
type Resp = { id: string; seq: number; requestId: string; message: string; secret: string; createdAt: string; state: ResponseState };
type State = {
  seededAt: string;
  seq: Record<'appeal' | 'help' | 'response', number>;
  appeals: Appeal[];
  help: Help[];
  responses: Resp[];
  keys: Record<string, { hash: string; reply: Reply }>;
};

const KEY = 'demo-api';
const DAY = 86_400_000;
const outages = new DemoOutageProvider();
const points = makePoints().sort((a, b) => (a.settlement + a.name + a.id).localeCompare(b.settlement + b.name + b.id, 'uk'));
const addresses: DemoAddress[] = makeAddresses().sort((a, b) => a.label.localeCompare(b.label, 'uk'));
const err = (status: number, error: string, message: string, extra: object = {}): Reply => ({ status, body: { error, message, ...extra } });
const bad = (fields: Record<string, string>) => err(400, 'validation', 'Перевірте поля форми.', { fields });
const pad = (n: number, w: number) => String(n).padStart(w, '0');
const helpNumber = (n: number) => `ДП-${pad(n, 5)}`;
const responseNumber = (n: number) => `ВГ-${pad(n, 5)}`;

function km(a: LatLng, b: LatLng): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return Math.round(12742 * Math.asin(Math.sqrt(h)) * 10) / 10;
}

const seededHelp = (h: HelpSeed, seq: number): Help => ({
  id: h.id, kind: h.kind, category: h.category, title: h.title, text: h.text, settlement: h.settlement, urgent: h.urgent,
  photo: h.photo, createdAt: h.createdAt, lat: h.lat, lng: h.lng, seeded: true, responses: 0, expiresAt: null,
  seq, secret: null, state: 'open',
});

/** Як topUp на сервері: у збережений раніше стан дописуються нові вигадані записи, наявні не змінюються. */
function topUp(s: State): State {
  for (const h of makeHelp(new Date())) if (!s.help.some((x) => x.id === h.id)) s.help.push(seededHelp(h, ++s.seq.help));
  return s;
}

function fresh(): State {
  const now = new Date();
  const help = makeHelp(now).map((h, i) => seededHelp(h, i + 1));
  return {
    seededAt: now.toISOString(),
    seq: { appeal: 0, help: help.length, response: 0 },
    appeals: [],
    help,
    responses: [],
    keys: {},
  };
}

let memory: State | null = null;
async function load(): Promise<State> {
  // kv очищає «Видалити локальні дані»: після цього імітація починає з чистого стану.
  const saved = (await (await db()).get('kv', KEY).catch(() => undefined)) as State | undefined;
  return (memory = saved ? topUp(saved) : memory && !memory.appeals.length && !memory.responses.length ? memory : fresh());
}
const save = async (s: State) => void (await (await db()).put('kv', s, KEY).catch(() => undefined));

const sha = async (b: BufferSource) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((x) => x.toString(16).padStart(2, '0')).join('');
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

async function idempotent(s: State, h: Headers, path: string, method: string, body: BufferSource, run: () => Reply): Promise<Reply> {
  const key = idempotencyKey.safeParse(h.get('idempotency-key') ?? undefined);
  if (!key.success) return err(400, 'idempotency_key_required', key.error.issues[0]!.message);
  const hash = `${method} ${path} ${await sha(body)}`;
  const prev = s.keys[key.data];
  if (prev) return prev.hash === hash ? prev.reply : err(422, 'idempotency_mismatch', 'Цей Idempotency-Key уже використано для іншого вмісту.');
  const reply = run();
  if (reply.status < 400) s.keys[key.data] = { hash, reply };
  await save(s);
  return reply;
}

const prov = (s: State) => ({ demo: true as const, source: 'Вигадані дані прототипу', updatedAt: s.seededAt });
const near = (items: Point[], at?: LatLng): Point[] =>
  at ? items.map((p) => ({ ...p, distanceKm: km(at, p) })).sort((a, b) => a.distanceKm - b.distanceKm) : items;
const project = (p: Point, f?: readonly string[]) => (f?.length ? Object.fromEntries(f.map((k) => [k, p[k as keyof Point]])) : p);

function helpList(s: State, kind: string | undefined, rich: boolean, limit: number, offset: number) {
  const now = new Date().toISOString();
  for (const h of s.help) if (h.state === 'open' && h.expiresAt && h.expiresAt <= now) h.state = 'expired';
  const all = s.help
    .filter((h) => h.state === 'open' && (!kind || h.kind === kind))
    .sort((a, b) => Number(b.urgent) - Number(a.urgent) || b.createdAt.localeCompare(a.createdAt));
  return {
    total: all.length,
    items: all.slice(offset, offset + limit).map(({ secret: _s, state: _t, seq: _q, lat, lng, ...h }) => ({
      ...h,
      photo: rich ? h.photo : null,
      responses: s.responses.filter((r) => r.requestId === h.id && r.state !== 'declined').length,
      ...(rich && lat !== undefined && lng !== undefined ? { lat, lng } : {}),
    })),
  };
}

function status(a: Appeal): AppealStatus {
  const from = Date.parse(a.reopenedAt ?? a.acceptedAt);
  const age = Date.now() - from;
  const stage = age >= 600_000 ? 2 : age >= 60_000 || a.rounds > 0 ? 1 : 0;
  const stageAt = from + [0, a.rounds > 0 ? 0 : 60_000, 600_000][stage]!;
  const answers = [...a.answers];
  if (stage === 2) answers.push({ text: demoAnswer(a.category, a.rounds), at: new Date(stageAt).toISOString(), solved: a.solved });
  return {
    id: a.id,
    number: a.number,
    state: (['received', 'in_review', 'answered'] as const)[stage]!,
    version: 1 + stage + a.edits + 2 * a.rounds,
    acceptedAt: a.acceptedAt,
    updatedAt: new Date(Math.max(stageAt, Date.parse(a.updatedAt))).toISOString(),
    category: a.category,
    attachment: a.attachments ? 'received' : a.expected ? 'expected' : 'none',
    supplement: a.supplement,
    dueAt: new Date(from + 30 * DAY).toISOString(),
    answers,
  };
}

export type DemoRequest = { method: string; path: string; query: URLSearchParams; headers: Headers; body: ArrayBuffer };

async function route(s: State, r: DemoRequest): Promise<Reply> {
  const q = Object.fromEntries(r.query);
  const seg = r.path.split('/').slice(2);
  const [res, id, sub] = seg;
  const is = (m: string, pattern: string) => r.method === m && pattern.split('/').length === seg.length && pattern.split('/').every((x, i) => x === ':id' || x === seg[i]);
  const json = (): unknown => {
    try {
      return JSON.parse(new TextDecoder().decode(r.body));
    } catch {
      return null;
    }
  };
  const bytes = (v: unknown) => new TextEncoder().encode(canonical(v));
  const now = new Date();
  const at = now.toISOString();
  const missing = (what: string) => err(404, 'not_found', what);

  if (is('GET', 'ping')) return { status: 200, body: 'ok' };
  if (is('GET', 'outages')) {
    const o = outages.schedule(q.queue ?? '', now);
    return o ? { status: 200, body: o } : bad({ queue: 'Невідома черга.' });
  }
  if (is('GET', 'addresses')) {
    const t = (q.q ?? '').trim().slice(0, 80).toLowerCase();
    return { status: 200, body: { ...prov(s), source: 'Вигадані адреси', items: addresses.filter((a) => matchesAddress(a.label, t)).slice(0, t ? 12 : 100) } };
  }
  if (is('GET', 'points')) {
    const v = pointsQuery.safeParse(q);
    if (!v.success) return bad(fieldErrors(v.error));
    const d = v.data;
    const items = near(points.filter((p) => (!d.type?.length || d.type.includes(p.type as PointType)) && (!d.open24 || p.is24x7)), d.near);
    return { status: 200, body: { ...prov(s), total: items.length, limit: d.limit, offset: d.offset, items: items.slice(d.offset, d.offset + d.limit).map((p) => project(p, d.fields)) } };
  }
  if (is('GET', 'bootstrap')) {
    const v = bootstrapQuery.safeParse(q);
    if (!v.success) return bad(fieldErrors(v.error));
    const lite = v.data.mode === 'lite';
    const f = ['id', 'type', 'name', 'settlement', 'address', 'hours', ...(lite ? [] : ['is24x7', 'services', 'lat', 'lng']), ...(v.data.near ? ['distanceKm'] : [])];
    const list = near(points.filter((p) => p.type === 'resilience'), v.data.near).slice(0, lite ? 3 : 12);
    return {
      status: 200,
      body: { ...prov(s), queues: outages.queues(), outage: v.data.queue ? outages.schedule(v.data.queue, now) : null, points: list.map((p) => project(p, f)), help: helpList(s, 'need', !lite, lite ? 3 : 6, 0).items },
    };
  }

  if (is('GET', 'help-requests')) {
    const v = helpQuery.safeParse(q);
    if (!v.success) return bad(fieldErrors(v.error));
    const d = v.data;
    return { status: 200, body: { ...prov(s), ...helpList(s, d.kind, d.photos === '1', d.limit, d.offset), limit: d.limit, offset: d.offset } };
  }
  if (is('POST', 'help-requests')) {
    const v = helpSchema.safeParse(json());
    if (!v.success) return bad(fieldErrors(v.error));
    return idempotent(s, r.headers, r.path, r.method, bytes(v.data), () => {
      const { kind, category, title, text, settlement, urgent } = v.data;
      const seq = ++s.seq.help;
      const t = SETTLEMENTS.find((x) => x[0].toLowerCase() === settlement.trim().toLowerCase());
      const h: Help = {
        kind, category, title, text, settlement, urgent, id: crypto.randomUUID(), seq, secret: crypto.randomUUID(), state: 'open', photo: null, createdAt: at, responses: 0,
        seeded: false, expiresAt: new Date(now.getTime() + 7 * DAY).toISOString(), ...(t ? { lat: t[1], lng: t[2] } : {}),
      };
      s.help.push(h);
      return { status: 201, body: { id: h.id, number: helpNumber(seq), acceptedAt: at, expiresAt: h.expiresAt, secret: h.secret } };
    });
  }
  const help = res === 'help-requests' ? s.help.find((h) => h.id === id) : undefined;
  if (is('GET', 'help-requests/:id')) {
    if (!help?.secret || help.secret !== r.headers.get('x-secret')) return missing('Запит не знайдено.');
    const body: MyHelp = {
      id: help.id, number: helpNumber(help.seq), state: help.state, acceptedAt: help.createdAt, expiresAt: help.expiresAt ?? null,
      responses: s.responses.filter((x) => x.requestId === help.id).map((x) => ({ id: x.id, number: responseNumber(x.seq), message: x.message, contact: '', createdAt: x.createdAt, state: x.state })),
    };
    return { status: 200, body };
  }
  if (is('PATCH', 'help-requests/:id')) {
    const v = helpActionSchema.safeParse(json());
    if (!v.success) return bad(fieldErrors(v.error));
    return idempotent(s, r.headers, r.path, r.method, bytes(v.data), () => {
      const d = v.data;
      if (!help?.secret || help.secret !== d.secret) return missing('Запит не знайдено.');
      if (help.state !== 'open') return err(410, 'closed', 'Запит уже закрито.');
      if ('state' in d) help.state = d.state;
      else {
        const x = s.responses.find((y) => y.id === d.response && y.requestId === help.id);
        if (!x) return missing('Відгук не знайдено.');
        x.state = d.decision;
      }
      return { status: 200, body: { id: help.id, number: helpNumber(help.seq), acceptedAt: at, state: help.state } };
    });
  }
  if (is('POST', 'help-requests/:id/responses')) {
    const v = responseSchema.safeParse(json());
    if (!v.success) return bad(fieldErrors(v.error));
    return idempotent(s, r.headers, r.path, r.method, bytes(v.data), () => {
      if (!help) return missing('Запит не знайдено.');
      if (help.state !== 'open') return err(410, 'closed', 'Запит уже закрито, відгук не потрібен.');
      const seq = ++s.seq.response;
      const x: Resp = { id: crypto.randomUUID(), seq, requestId: help.id, message: help.seeded ? '' : v.data.message, secret: crypto.randomUUID(), createdAt: at, state: 'sent' };
      s.responses.push(x);
      return { status: 201, body: { id: x.id, number: responseNumber(seq), acceptedAt: at, secret: x.secret } };
    });
  }
  if (is('GET', 'help-responses/:id')) {
    const x = s.responses.find((y) => y.id === id);
    if (!x || x.secret !== r.headers.get('x-secret')) return missing('Відгук не знайдено.');
    const of = s.help.find((h) => h.id === x.requestId);
    const body: MyResponse = {
      id: x.id, number: responseNumber(x.seq), acceptedAt: x.createdAt, requestState: of?.state ?? 'withdrawn', seeded: !!of?.seeded,
      state: of?.seeded && Date.now() - Date.parse(x.createdAt) >= 60_000 ? 'agreed' : x.state,
    };
    return { status: 200, body };
  }

  if (is('POST', 'appeals')) {
    const v = appealSchema.safeParse(json());
    if (!v.success) return bad(fieldErrors(v.error));
    return idempotent(s, r.headers, r.path, r.method, bytes(v.data), () => {
      const seq = ++s.seq.appeal;
      const a: Appeal = {
        id: crypto.randomUUID(), number: `ЗВ-${now.getUTCFullYear()}-${pad(seq, 6)}`,
        code: [...crypto.getRandomValues(new Uint32Array(10))].map((x) => x % 10).join(''),
        category: v.data.category, expected: v.data.attachmentExpected, attachments: 0, acceptedAt: at, updatedAt: at,
        supplement: null, edits: 0, rounds: 0, solved: null, reopenedAt: null, answers: [],
      };
      s.appeals.push(a);
      return { status: 201, body: { id: a.id, number: a.number, acceptedAt: at, version: 1, code: a.code } };
    });
  }
  if (is('POST', 'appeals/lookup')) {
    const v = lookupSchema.safeParse(json());
    if (!v.success) return bad(fieldErrors(v.error));
    const a = s.appeals.find((x) => x.number === v.data.number && x.code === v.data.code);
    return a ? { status: 200, body: status(a) } : missing('Звернення з таким номером і кодом немає. Перевірте обидва.');
  }
  const appeal = res === 'appeals' ? s.appeals.find((a) => a.id === id) : undefined;
  const conflict = (cur: AppealStatus) => err(409, 'version_conflict', 'Звернення змінилося на сервері після того, як ви його відкрили.', { current: cur });
  if (is('GET', 'appeals/:id')) return appeal ? { status: 200, body: status(appeal) } : missing('Звернення не знайдено.');
  if (is('POST', 'appeals/:id/feedback')) {
    const v = feedbackSchema.safeParse(json());
    if (!v.success) return bad(fieldErrors(v.error));
    return idempotent(s, r.headers, r.path, r.method, bytes(v.data), () => {
      if (!appeal) return missing('Звернення не знайдено.');
      const cur = status(appeal);
      if (cur.version !== v.data.version || cur.state !== 'answered') return conflict(cur);
      if (v.data.solved) appeal.solved = true;
      else {
        appeal.answers = cur.answers.map((x, i) => (i === cur.answers.length - 1 ? { ...x, solved: false } : x));
        appeal.solved = null;
        appeal.rounds++;
        appeal.reopenedAt = at;
        appeal.supplement = [appeal.supplement, v.data.comment && `Не вирішено: ${v.data.comment}`].filter(Boolean).join('\n\n') || null;
      }
      appeal.edits++;
      appeal.updatedAt = at;
      return { status: 200, body: status(appeal) };
    });
  }
  if (is('PATCH', 'appeals/:id')) {
    const v = supplementSchema.safeParse(json());
    if (!v.success) return bad(fieldErrors(v.error));
    return idempotent(s, r.headers, r.path, r.method, bytes(v.data), () => {
      if (!appeal) return missing('Звернення не знайдено.');
      const cur = status(appeal);
      if (cur.version !== v.data.version) return conflict(cur);
      appeal.supplement = [cur.supplement, v.data.supplement].filter(Boolean).join('\n\n');
      appeal.edits++;
      appeal.updatedAt = at;
      return { status: 200, body: status(appeal) };
    });
  }
  if (is('POST', 'appeals/:id/attachments')) {
    if (r.body.byteLength > 8 * 1024 * 1024) return bad({ attachment: 'Файл завеликий: щонайбільше 8 МБ.' });
    return idempotent(s, r.headers, r.path, r.method, r.body, () => {
      if (!appeal) return missing('Звернення не знайдено.');
      if (appeal.attachments >= 3) return err(400, 'validation', 'До звернення вже додано 3 вкладення.');
      appeal.attachments++;
      return { status: 201, body: { appealId: appeal.id, attachmentId: crypto.randomUUID(), bytes: r.body.byteLength, acceptedAt: at } };
    });
  }
  void sub;
  return missing('Не знайдено.');
}

/** Запити виконуються по одному: стан не розходиться між паралельними записами. */
let chain: Promise<unknown> = Promise.resolve();
export function handle(r: DemoRequest): Promise<Reply> {
  const next = chain.then(async () => route(await load(), r));
  chain = next.catch(() => undefined);
  return next;
}
