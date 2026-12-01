import { z } from 'zod';

const text = (min: number, max: number, what: string) =>
  z
    .string({ error: `${what}: заповніть поле.` })
    .trim()
    .min(min, `${what}: щонайменше ${min} символів.`)
    .max(max, `${what}: щонайбільше ${max} символів.`);

export const appealSchema = z
  .object({
    category: z.enum(['power', 'heating', 'water', 'roads', 'social', 'damage', 'other'], {
      error: 'Оберіть категорію.',
    }),
    description: text(20, 4000, 'Опис'),
    address: text(5, 300, 'Адреса'),
    contact: text(5, 120, 'Контакт'),
    attachmentExpected: z.boolean().default(false),
  })
  .strict();

export const helpSchema = z
  .object({
    kind: z.enum(['need', 'offer'], { error: 'Оберіть тип запиту.' }),
    category: z.enum(['transport', 'food', 'medicine', 'power', 'shelter', 'repair', 'other'], {
      error: 'Оберіть категорію.',
    }),
    title: text(8, 120, 'Заголовок'),
    text: text(10, 2000, 'Текст'),
    settlement: text(2, 80, 'Населений пункт'),
    contact: text(5, 120, 'Контакт'),
    urgent: z.boolean().default(false),
  })
  .strict();

export const supplementSchema = z
  .object({ version: z.number().int().positive(), supplement: text(5, 2000, 'Доповнення') })
  .strict();

export const feedbackSchema = z
  .object({
    version: z.number().int().positive(),
    solved: z.boolean(),
    comment: z.string().trim().max(1000, 'Пояснення: щонайбільше 1000 символів.').default(''),
  })
  .strict();

export const lookupSchema = z
  .object({
    number: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^ЗВ-\d{4}-\d{6}$/, 'Номер має вигляд ЗВ-2026-000001.'),
    code: z
      .string()
      .transform((s) => s.replace(/\D/g, ''))
      .refine((s) => s.length === 10, 'Код складається з десяти цифр.'),
  })
  .strict();

export const responseSchema = z
  .object({ message: text(5, 500, 'Повідомлення'), contact: text(5, 120, 'Контакт') })
  .strict();

const secret = z.uuid('Запит створено на іншому пристрої.');
export const helpActionSchema = z.union([
  z.object({ secret, state: z.enum(['done', 'withdrawn']) }).strict(),
  z.object({ secret, response: z.uuid(), decision: z.enum(['agreed', 'declined']) }).strict(),
]);

export const idempotencyKey = z.uuid('Потрібен заголовок Idempotency-Key у форматі UUID.');

const latLng = z
  .string()
  .regex(/^-?\d{1,3}(\.\d+)?,-?\d{1,3}(\.\d+)?$/)
  .transform((s) => {
    const [lat, lng] = s.split(',').map(Number) as [number, number];
    return { lat, lng };
  })
  .refine((p) => Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180);

const POINT_FIELDS = [
  'id',
  'type',
  'name',
  'settlement',
  'address',
  'hours',
  'is24x7',
  'phone',
  'services',
  'note',
  'lat',
  'lng',
  'distanceKm',
] as const;
const csv = <T extends string>(allowed: readonly [T, ...T[]]) =>
  z
    .string()
    .transform((s) => s.split(',').filter(Boolean))
    .pipe(z.array(z.enum(allowed)));

export const pointsQuery = z.object({
  type: csv(['shelter', 'resilience', 'aid', 'water', 'pharmacy', 'hospital', 'trauma']).optional(),
  near: latLng.optional(),
  fields: csv(POINT_FIELDS).optional(),
  open24: z.enum(['1']).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(60),
  offset: z.coerce.number().int().min(0).default(0),
});

export const helpQuery = z.object({
  kind: z.enum(['need', 'offer']).optional(),
  photos: z.enum(['0', '1']).default('1'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const bootstrapQuery = z.object({
  mode: z.enum(['lite', 'full']).default('lite'),
  queue: z.string().max(8).optional(),
  near: latLng.optional(),
});

/** Помилки zod → { поле: повідомлення } для форми. */
export function fieldErrors(e: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of e.issues) {
    const k = String(i.path[0] ?? '_');
    if (!(k in out)) out[k] = i.message;
  }
  return out;
}
