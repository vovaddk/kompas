import { useRef, useState } from 'preact/hooks';
import { emit } from './bus.ts';

export type Rules<K extends string> = Record<K, (v: string) => string | null>;

const text = (what: string, min: number, max: number) => (v: string) => {
  const n = v.trim().length;
  if (!n) return `${what}: заповніть поле.`;
  if (n < min) return `${what}: щонайменше ${min} символів, зараз ${n}.`;
  return n > max ? `${what}: щонайбільше ${max} символів, зараз ${n}.` : null;
};
export const rule = { text, choice: (msg: string) => (v: string) => (v ? null : msg) };

/** Перевірка на виході з поля, скидання помилки під час введення, фокус на першій помилці при поданні. */
export function useForm<K extends string>(name: string, initial: Record<K, string>, rules: Rules<K>) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Partial<Record<K, string>>>({});
  const touched = useRef(new Set<K>());
  const ref = useRef<HTMLFormElement>(null);
  const keys = Object.keys(rules) as K[];

  const set = (k: K, v: string) => {
    touched.current.add(k);
    setValues((o) => ({ ...o, [k]: v }));
    if (errors[k] && !rules[k](v)) setErrors(({ ...o }) => (delete o[k], o));
  };
  const blur = (k: K) => {
    if (!touched.current.has(k)) return;
    const e = rules[k](values[k]);
    setErrors(({ ...o }) => {
      if (e) o[k] = e;
      else delete o[k];
      return o;
    });
  };
  const focusFirst = (bad: K[]) => {
    const el = ref.current?.querySelector<HTMLElement>(bad.map((k) => `[name="${k}"]`).join(','));
    requestAnimationFrame(() => el?.focus());
  };
  const validate = (): boolean => {
    const found: Partial<Record<K, string>> = {};
    for (const k of keys) {
      const e = rules[k](values[k]);
      if (e) found[k] = e;
    }
    setErrors(found);
    const bad = Object.keys(found) as K[];
    if (bad.length) {
      emit('validation-error', { form: name, count: bad.length });
      focusFirst(bad);
    }
    return !bad.length;
  };
  const serverErrors = (f: Record<string, string>) => {
    const found = Object.fromEntries(Object.entries(f).filter(([k]) => keys.includes(k as K))) as Partial<Record<K, string>>;
    setErrors(found);
    emit('validation-error', { form: name, count: Object.keys(f).length });
    focusFirst(Object.keys(found) as K[]);
  };
  /** Атрибути поля: значення, помилка, зв'язок з описом. */
  const bind = (k: K, hintId?: string) => ({
    id: `${name}-${k}`,
    name: k,
    value: values[k],
    'aria-invalid': errors[k] ? ('true' as const) : ('false' as const),
    'aria-describedby': [hintId, errors[k] ? `${name}-${k}-e` : null].filter(Boolean).join(' ') || undefined,
    onInput: (e: { currentTarget: { value: string } }) => set(k, e.currentTarget.value),
    onBlur: () => blur(k),
  });
  const reset = (v: Record<K, string>) => {
    touched.current.clear();
    setErrors({});
    setValues(v);
  };
  return { values, errors, set, bind, validate, serverErrors, reset, ref, setValues, touched };
}
