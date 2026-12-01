import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/core/db.ts';
import { drain, listOps } from '../src/sync/engine.ts';
import {
  cancel,
  enqueueAppeal,
  enqueueFeedback,
  enqueueHelp,
  enqueueHelpAction,
  enqueueResponse,
  enqueueSupplement,
  pruneAccepted,
  release,
  resolveConflict,
} from '../src/sync/outbox.ts';
import {
  backoffMs,
  classify,
  nextWake,
  parseRetryAfter,
  pauseDelayMs,
  planBatch,
  queueBalance,
  retryDelayMs,
  SYNC,
} from '../src/sync/policy.ts';
import { saveStatus } from '../src/sync/appeal-status.ts';
import { isFinal, listMine, newMine } from '../src/sync/my-help.ts';
import type { OutboxOp } from '../src/sync/types.ts';
import { cacheWeight, categorize } from '../src/sw/policy.ts';

const op = (o: Partial<OutboxOp>): OutboxOp => ({
  id: 'a',
  kind: 'appeal',
  method: 'POST',
  path: '/api/appeals',
  body: {},
  status: 'queued',
  createdAt: 0,
  attempts: 0,
  nextAttemptAt: 0,
  priority: 0,
  ...o,
});
const input = {
  category: 'power' as const,
  description: 'Немає світла третю добу.',
  address: 'Львів',
  contact: 'p@demo.test',
};
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
const ok = async () => json(201, { id: 'srv', number: 'ЗВ-1', acceptedAt: 'T' });
const hooks = { policy: () => 'immediate' as const };
const keyOf = (i: RequestInit) => (i.headers as Record<string, string>)['Idempotency-Key']!;
const accepted = op({ id: 'p', status: 'accepted', receipt: { id: 'x', acceptedAt: '' } });

describe('правила черги', () => {
  it('backoff зростає експоненційно, обмежений і розсіяний', () => {
    expect(backoffMs(1, () => 1)).toBe(2000);
    expect(backoffMs(3, () => 1)).toBe(8000);
    expect(backoffMs(3, () => 0)).toBe(4000);
    expect(backoffMs(60, () => 1)).toBe(SYNC.maxDelayMs);
  });
  it('Retry-After: секунди, дата, сміття; вказівка сервера не скорочується', () => {
    expect(parseRetryAfter('7', 0)).toBe(7000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4000)).toBe(6000);
    expect(parseRetryAfter('нісенітниця', 0)).toBeNull();
    expect(parseRetryAfter(null, 0)).toBeNull();
    expect(retryDelayMs(1, 5000, () => 0)).toBe(5000);
    expect(retryDelayMs(4, 5000, () => 1)).toBeGreaterThan(5000);
  });
  it('пауза розсіяна', () => {
    expect(pauseDelayMs(() => 0)).toBe(SYNC.pauseMs / 2);
    expect(pauseDelayMs(() => 1)).toBe(SYNC.pauseMs);
  });
  it('класифікація відповідей', () => {
    expect([201, 409, 400, 422, 429, 500, 503, 408].map((s) => classify(s).kind)).toEqual([
      'accepted',
      'conflict',
      'action',
      'action',
      'retry',
      'retry',
      'retry',
      'retry',
    ]);
  });
  it('текст перед вкладенням, вкладення чекає на батьківський номер', () => {
    const att = op({ id: 'att', kind: 'attachment', dependsOn: 'p', priority: 5 });
    expect(planBatch([att, op({ id: 'p' })], 1, 'immediate').map((o) => o.id)).toEqual(['p']);
    expect(planBatch([att, accepted], 1, 'immediate').map((o) => o.id)).toEqual(['att']);
  });
  it('за слабкого зв’язку вкладення поступається всім текстовим операціям', () => {
    const att = op({ id: 'att', kind: 'attachment', dependsOn: 'p', priority: 5 });
    const ops = [accepted, att, op({ id: 'later', nextAttemptAt: 99 })];
    expect(planBatch(ops, 1, 'batched')).toEqual([]);
    expect(planBatch(ops, 1, 'immediate').map((o) => o.id)).toEqual(['att']);
  });
  it('політика «немає» нічого не надсилає; nextWake рахує очікування', () => {
    expect(planBatch([op({})], 1, 'none')).toEqual([]);
    expect(nextWake([op({ nextAttemptAt: 500 })], 100)).toBe(400);
    expect(nextWake([], 0)).toBeNull();
    const att = op({ id: 'att', kind: 'attachment', dependsOn: 'p' });
    expect(nextWake([op({ id: 'p', nextAttemptAt: 900 }), att], 100)).toBe(800);
    expect(nextWake([op({ id: 'p', status: 'error' }), att], 100)).toBeNull();
  });
  it('формула (25): баланс черги', () => {
    expect(queueBalance(3, 4, 2, 1)).toBe(4);
  });
});

describe('двигун синхронізації', () => {
  beforeEach(async () => {
    const d = await db();
    for (const s of ['outbox', 'appeals', 'drafts', 'journal', 'kv'] as const) await d.clear(s);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('підтвердження: номер записано, персональні дані з черги прибрано', async () => {
    const id = await enqueueAppeal(input, null);
    vi.stubGlobal('fetch', vi.fn(ok));
    await drain(hooks);
    expect((await listOps())[0]).toMatchObject({
      id,
      status: 'accepted',
      body: null,
      receipt: { number: 'ЗВ-1' },
    });
    expect((await (await db()).get('appeals', id))?.receipt?.number).toBe('ЗВ-1');
  });

  it('обрив: повтор іде з тим самим Idempotency-Key', async () => {
    const id = await enqueueAppeal(input, null);
    const keys: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_u: string, i: RequestInit) => {
        keys.push(keyOf(i));
        if (keys.length === 1) throw new TypeError('network');
        return ok();
      }),
    );
    await drain(hooks);
    const [a] = await listOps();
    expect(a).toMatchObject({ status: 'queued', attempts: 1 });
    expect(a!.nextAttemptAt).toBeGreaterThan(Date.now());
    await drain(hooks, true);
    expect(keys).toEqual([id, id]);
    expect((await listOps())[0]!.status).toBe('accepted');
  });

  it('обірване тіло відповіді не вважається підтвердженням', async () => {
    await enqueueAppeal(input, null);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"id":', { status: 201 })),
    );
    await drain(hooks);
    expect((await listOps())[0]!.status).toBe('queued');
  });

  it('400 — потрібна дія, автоматичних повторів немає', async () => {
    await enqueueAppeal(input, null);
    const f = vi.fn(async () =>
      json(400, {
        error: 'validation',
        message: 'Перевірте поля форми.',
        fields: { contact: 'x' },
      }),
    );
    vi.stubGlobal('fetch', f);
    await drain(hooks);
    await drain(hooks, true);
    expect(f).toHaveBeenCalledTimes(1);
    expect((await listOps())[0]).toMatchObject({ status: 'error', fields: { contact: 'x' } });
  });

  it('конфлікт 409: «моє» створює нову операцію з новим ключем і актуальною версією', async () => {
    const id = await enqueueSupplement('srv', 1, 'моє доповнення');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(409, {
          error: 'version_conflict',
          message: 'm',
          current: { id: 'srv', version: 4, state: 'received' },
        }),
      ),
    );
    await drain(hooks);
    expect((await listOps())[0]!.status).toBe('conflict');
    await resolveConflict(id, 'mine');
    const [o] = await listOps();
    expect(o!.id).not.toBe(id);
    expect(o!.body).toEqual({ version: 4, supplement: 'моє доповнення' });
  });

  it('429 із Retry-After: примусова синхронізація не порушує вказівки сервера', async () => {
    await enqueueAppeal(input, null);
    const f = vi.fn(async () =>
      json(429, { error: 'rate_limited', message: 'm' }, { 'retry-after': '30' }),
    );
    vi.stubGlobal('fetch', f);
    await drain(hooks);
    expect((await listOps())[0]!.nextAttemptAt - Date.now()).toBeGreaterThan(29_000);
    await drain(hooks, true);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('серія невдач зупиняє пакет паузою', async () => {
    for (let i = 0; i < 8; i++) await enqueueAppeal(input, null);
    const f = vi.fn(async () => json(503, { error: 'x', message: 'm' }));
    vi.stubGlobal('fetch', f);
    expect((await drain(hooks))?.stoppedBy).toBe('pause');
    expect(f).toHaveBeenCalledTimes(SYNC.pauseAfter);
  });

  it('перерване надсилання повертається в чергу після перезапуску', async () => {
    await enqueueAppeal(input, null);
    const [o] = await listOps();
    await (await db()).put('outbox', { ...o!, status: 'sending' });
    vi.stubGlobal('fetch', vi.fn(ok));
    await drain(hooks);
    expect((await listOps())[0]!.status).toBe('accepted');
  });

  it('вкладення має власний ключ і йде на адресу підтвердженого звернення', async () => {
    const id = await enqueueAppeal(input, {
      blob: new Blob(['x'], { type: 'image/png' }),
      name: 'ф.png',
    });
    const calls: [string, string][] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: string, i: RequestInit) => {
        calls.push([u, keyOf(i)]);
        return u.endsWith('attachments')
          ? json(201, { attachmentId: 'at', acceptedAt: 'T' })
          : ok();
      }),
    );
    await drain(hooks);
    expect(calls.map((c) => c[0])).toEqual(['/api/appeals', '/api/appeals/srv/attachments']);
    expect(calls[0]![1]).toBe(id);
    expect(calls[1]![1]).not.toBe(id);
  });

  it('«зберегти на пристрої» не надсилається, доки користувач не дозволить', async () => {
    const id = await enqueueAppeal(input, null, { hold: true });
    const f = vi.fn(ok);
    vi.stubGlobal('fetch', f);
    await drain(hooks, true);
    expect(f).not.toHaveBeenCalled();
    await release(id);
    await drain(hooks);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('скасування прибирає операцію з вкладенням, але не підтверджену', async () => {
    const id = await enqueueAppeal(input, {
      blob: new Blob(['x'], { type: 'image/png' }),
      name: 'a',
    });
    expect(await cancel(id)).toBe(true);
    expect(await listOps()).toEqual([]);
    const id2 = await enqueueAppeal(input, null);
    vi.stubGlobal('fetch', vi.fn(ok));
    await drain(hooks);
    expect(await cancel(id2)).toBe(false);
  });

  it('скасована під час пакета операція не надсилається і не відроджується', async () => {
    const ids = [await enqueueAppeal(input, null), await enqueueAppeal(input, null)];
    let other = '';
    // Порядок у межах однієї мілісекунди довільний, тому скасовуємо ту, що ще не надсилається.
    const f = vi.fn(async (_u: string, i: RequestInit) => {
      other = ids.find((x) => x !== keyOf(i))!;
      expect(await cancel(other)).toBe(true);
      return ok();
    });
    vi.stubGlobal('fetch', f);
    await drain(hooks, true);
    expect(f).toHaveBeenCalledTimes(1);
    expect((await listOps()).map((o) => o.id)).not.toContain(other);
  });

  it('«подати пізніше» з вкладенням: після дозволу йдуть обидві операції', async () => {
    const id = await enqueueAppeal(
      input,
      { blob: new Blob(['x'], { type: 'image/png' }), name: 'a' },
      { hold: true },
    );
    await release(id);
    expect((await listOps()).map((o) => o.status)).toEqual(['queued', 'queued']);
  });

  it('2xx без номера не є підтвердженням', async () => {
    await enqueueAppeal(input, null);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(200, {})),
    );
    await drain(hooks);
    expect((await listOps())[0]).toMatchObject({ status: 'queued' });
  });

  it('429 зупиняє всю чергу, а не одну операцію', async () => {
    for (let i = 0; i < 3; i++) await enqueueAppeal(input, null);
    const f = vi.fn(async () => json(429, { error: 'x', message: 'm' }, { 'retry-after': '5' }));
    vi.stubGlobal('fetch', f);
    expect((await drain(hooks))?.stoppedBy).toBe('limited');
    await drain(hooks, true);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('прибирання чіпає лише старі підтверджені', async () => {
    await enqueueAppeal(input, null);
    await pruneAccepted(Date.now() + 10 * 86_400_000);
    expect(await listOps()).toHaveLength(1);
  });
});

describe('категорії Service Worker, п. 2.6', () => {
  const c = (url: string, method = 'GET', mode = 'cors') =>
    categorize({ url: `https://x${url}`, method, mode }, 'https://x').kind;
  it('персональне й транзакційне ніколи не кешується', () => {
    for (const u of [
      '/api/appeals',
      '/api/appeals/1',
      '/api/appeals/1/attachments',
      '/api/ping',
      '/api/_sim',
      '/api/nove',
    ])
      expect(c(u)).toBe('private');
    expect(c('/api/help-requests', 'POST')).toBe('private');
    expect(c('/api/addresses?q=%D0%9B%D1%8C%D0%B2')).toBe('private');
    expect(c('/api/points?near=49.84,24.03')).toBe('private');
    expect(c('/api/points?near=49.8,24')).toBe('reference');
    expect(categorize({ url: 'https://inshyi/api/points', method: 'GET' }, 'https://x').kind).toBe(
      'private',
    );
  });
  it('довідкове, статичне, навігація', () => {
    expect(c('/api/points?type=water')).toBe('reference');
    expect(c('/assets/a-1.js')).toBe('static');
    expect(c('/zvernennia/nove', 'GET', 'navigate')).toBe('navigation');
  });
  it('формула (24)', () => {
    const b = { stored: true, accessible: true, fetchedAt: 0, ttl: 100 };
    expect(cacheWeight({ ...b, now: 100 })).toBe(1);
    expect(cacheWeight({ ...b, now: 101 })).toBe(0);
    expect(cacheWeight({ ...b, now: 1, stored: false })).toBe(0);
    expect(cacheWeight({ ...b, now: 1, accessible: false })).toBe(0);
  });
});

describe('запити на допомогу, відгуки й оцінки', () => {
  const help = {
    kind: 'need' as const,
    category: 'power' as const,
    title: 'Потрібна станція',
    text: 'На дві години.',
    settlement: 'Стрий',
    contact: 'p@demo.test',
    urgent: false,
  };
  const to = { id: 'req', title: 'Потрібна станція', kind: 'need' as const };
  const reply = { message: 'Привезу о сьомій', contact: 'h@demo.test' };
  const get = async (id: string) => (await db()).get('outbox', id);

  beforeEach(async () => {
    const d = await db();
    await Promise.all([d.clear('outbox'), d.clear('appeals'), d.clear('kv')]);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('секрет лягає лише у власний запис, у черзі його немає', async () => {
    vi.stubGlobal('fetch', async () =>
      json(201, { id: 'srv', number: 'ДП-00001', acceptedAt: 'T', secret: 'S3CR' }),
    );
    const id = await enqueueHelp(help);
    expect((await listMine())[0]).toMatchObject({ opId: id, role: 'author', receipt: null });
    await drain(hooks);
    expect((await listMine())[0]!.receipt).toEqual({
      id: 'srv',
      number: 'ДП-00001',
      acceptedAt: 'T',
      secret: 'S3CR',
    });
    const op = (await get(id))!;
    expect(op.status).toBe('accepted');
    expect(JSON.stringify(op)).not.toContain('S3CR');
    expect(JSON.stringify(op)).not.toContain('p@demo.test');
  });

  it('відповідь без секрета або номера підтвердженням не вважається', async () => {
    for (const body of [
      { id: 'srv', number: 'ВГ-00001', acceptedAt: 'T' },
      { id: 'srv', secret: 'x', acceptedAt: 'T' },
    ]) {
      vi.stubGlobal('fetch', async () => json(201, body));
      const id = await enqueueResponse(to, reply);
      await drain(hooks);
      expect((await get(id))!.status).toBe('queued');
      await (await db()).clear('outbox');
    }
  });

  it('відгук на закритий запит (410) потребує дії, а не повторів', async () => {
    vi.stubGlobal('fetch', async () =>
      json(410, { error: 'closed', message: 'Запит уже закрито.' }),
    );
    const id = await enqueueResponse(to, reply);
    await drain(hooks);
    expect(await get(id)).toMatchObject({ status: 'error', message: 'Запит уже закрито.' });
  });

  it('скасування ненадісланого прибирає і власний запис', async () => {
    const id = await enqueueResponse(to, reply);
    expect(await listMine()).toHaveLength(1);
    expect(await cancel(id)).toBe(true);
    expect(await listMine()).toHaveLength(0);
  });

  it('видалені локальні дані не повертаються з відповіддю сервера', async () => {
    vi.stubGlobal('fetch', async () => {
      const d = await db();
      await Promise.all([d.clear('kv'), d.clear('outbox')]);
      return json(201, { id: 'srv', number: 'ВГ-00001', acceptedAt: 'T', secret: 's' });
    });
    await enqueueResponse(to, reply);
    await drain(hooks);
    expect(await listMine()).toHaveLength(0);
  });

  it('запит із черги попередньої версії, без власного запису, секрету не губить', async () => {
    vi.stubGlobal('fetch', async () =>
      json(201, { id: 'srv', number: 'ДП-00001', acceptedAt: 'T', secret: 'S3CR' }),
    );
    const id = await enqueueHelp(help);
    await (await db()).clear('kv');
    await drain(hooks);
    expect((await listMine())[0]).toMatchObject({
      opId: id,
      role: 'author',
      title: help.title,
      receipt: { secret: 'S3CR' },
    });
  });

  it('прийнята оцінка одразу видна в збереженому стані, старіша відповідь його не перекриває', async () => {
    const d = await db();
    const status = (version: number) => ({
      id: 'ap',
      number: 'ЗВ-1',
      state: 'answered',
      version,
      updatedAt: 'T',
    });
    await d.put('appeals', {
      opId: 'o',
      category: 'power',
      summary: '',
      createdAt: 1,
      receipt: { id: 'ap', number: 'ЗВ-1', acceptedAt: 'T' },
      status: status(3) as never,
      statusFetchedAt: 1,
    });
    vi.stubGlobal('fetch', async () => json(200, status(4)));
    await enqueueFeedback('ap', 3, { solved: true, comment: '' });
    await drain(hooks);
    expect((await d.get('appeals', 'o'))!.status!.version).toBe(4);
    await saveStatus(status(2) as never);
    expect((await d.get('appeals', 'o'))!.status!.version).toBe(4);
    vi.stubGlobal('fetch', async () => json(409, { message: 'м', current: status(9) }));
    await enqueueFeedback('ap', 4, { solved: true, comment: '' });
    await drain(hooks);
    expect((await d.get('appeals', 'o'))!.status!.version).toBe(9);
  });

  it('після підтвердження дії автора секрету в черзі не лишається', async () => {
    vi.stubGlobal('fetch', async () =>
      json(200, {
        id: 'req',
        number: 'ДП-1',
        state: 'done',
        acceptedAt: 'T',
        expiresAt: null,
        responses: [],
      }),
    );
    const id = await enqueueHelpAction('req', { secret: 'S3CR', state: 'done' });
    await drain(hooks);
    expect((await get(id))!.status).toBe('accepted');
    expect(JSON.stringify(await get(id))).not.toContain('S3CR');
  });

  it('код звернення зберігається разом із номером', async () => {
    vi.stubGlobal('fetch', async () =>
      json(201, { id: 'srv', number: 'ЗВ-1', acceptedAt: 'T', version: 1, code: '0123456789' }),
    );
    const id = await enqueueAppeal(input, null);
    await drain(hooks);
    expect((await (await db()).get('appeals', id))!.receipt!.code).toBe('0123456789');
  });

  it('конфлікт оцінки: нову відповідь можна оцінити так само, розгляд оцінити не можна', async () => {
    const status = (state: string, version: number) => ({
      id: 'ap',
      number: 'ЗВ-1',
      state,
      version,
    });
    vi.stubGlobal('fetch', async () => json(409, { message: 'м', current: status('answered', 7) }));
    const a = await enqueueFeedback('ap', 3, { solved: true, comment: '' });
    await drain(hooks);
    await resolveConflict(a, 'mine');
    const next = (await listOps()).find((o) => o.kind === 'feedback')!;
    expect(next.id).not.toBe(a);
    expect(next.body).toEqual({ version: 7, solved: true, comment: '' });
    expect(next.path).toBe('/api/appeals/ap/feedback');
    vi.stubGlobal('fetch', async () =>
      json(409, { message: 'м', current: status('in_review', 8) }),
    );
    await drain(hooks);
    await resolveConflict(next.id, 'mine');
    expect((await get(next.id))!.status).toBe('error');
  });

  it('остаточний стан: закритий запит і відмова автора', () => {
    const h = newMine({ opId: 'x', role: 'author', requestId: null, kind: 'need', title: 't' });
    const base = { id: 'r', number: 'ДП-1', acceptedAt: 'T', expiresAt: null, responses: [] };
    expect(isFinal(h)).toBe(false);
    expect(isFinal({ ...h, status: { ...base, state: 'open' } })).toBe(false);
    expect(isFinal({ ...h, status: { ...base, state: 'expired' } })).toBe(true);
    const r = { id: 'v', number: 'ВГ-1', acceptedAt: 'T', seeded: false };
    expect(
      isFinal({ ...h, role: 'helper', status: { ...r, state: 'agreed', requestState: 'open' } }),
    ).toBe(false);
    expect(
      isFinal({ ...h, role: 'helper', status: { ...r, state: 'declined', requestState: 'open' } }),
    ).toBe(true);
    expect(isFinal({ ...h, gone: true })).toBe(true);
    const demo = { ...r, seeded: true, requestState: 'open' as const };
    expect(isFinal({ ...h, role: 'helper', status: { ...demo, state: 'sent' } })).toBe(false);
    expect(isFinal({ ...h, role: 'helper', status: { ...demo, state: 'agreed' } })).toBe(true);
  });
});
