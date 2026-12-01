import { describe, expect, it } from 'vitest';
import { makePoints } from '../../server/src/seed-data.ts';
import { openLabel, openState } from '../src/core/hours.ts';
import { kyivNow } from '../src/core/time.ts';

const at = (hours: string | undefined, hm: string, is24x7?: boolean) => {
  const [h, m] = hm.split(':').map(Number);
  return openLabel(openState(hours, is24x7, h! * 60 + m!));
};

describe('години роботи пунктів', () => {
  it('межі денного інтервалу: початок входить, кінець ні', () => {
    expect(at('09:00–18:00', '08:59', false)).toBe('зачинено, з 09:00');
    expect(at('09:00–18:00', '09:00', false)).toBe('відкрито до 18:00');
    expect(at('09:00–18:00', '17:59', false)).toBe('відкрито до 18:00');
    expect(at('09:00–18:00', '18:00', false)).toBe('зачинено, з 09:00');
    expect(at('07:30–21:00', '00:00', false)).toBe('зачинено, з 07:30');
  });
  it('перехід через північ', () => {
    expect(at('20:00–08:00', '19:59')).toBe('зачинено, з 20:00');
    expect(at('20:00–08:00', '20:00')).toBe('відкрито до 08:00');
    expect(at('20:00–08:00', '23:59')).toBe('відкрито до 08:00');
    expect(at('20:00–08:00', '00:00')).toBe('відкрито до 08:00');
    expect(at('20:00–08:00', '07:59')).toBe('відкрито до 08:00');
    expect(at('20:00–08:00', '08:00')).toBe('зачинено, з 20:00');
  });
  it('північ як кінець: 24:00 і 00:00', () => {
    for (const end of ['24:00', '00:00']) {
      expect(at(`16:00–${end}`, '23:59')).toBe(`відкрито до ${end}`);
      expect(at(`16:00–${end}`, '00:00')).toBe('зачинено, з 16:00');
    }
    expect(at('00:00–06:00', '00:00')).toBe('відкрито до 06:00');
    expect(at('00:00–06:00', '06:00')).toBe('зачинено, з 00:00');
  });
  it('цілодобово: текстом, позначкою, повною добою', () => {
    const all = 'відкрито цілодобово';
    expect(at('цілодобово', '03:00', true)).toBe(all);
    expect(at(' Цілодобово ', '03:00')).toBe(all);
    expect(at('', '03:00', true)).toBe(all);
    expect(at(undefined, '03:00', true)).toBe(all);
    expect(at('00:00–24:00', '23:59', false)).toBe(all);
  });
  it('різні тире, пробіли, година без нуля', () => {
    for (const h of ['8:00-20:00', '08:00 – 20:00', '08:00—20:00', '  08:00–20:00 ']) expect(at(h, '12:00')).toBe('відкрито до 20:00');
  });
  it('невідоме не вгадується', () => {
    const odd = ['', 'за домовленістю', 'Пн–Пт 09:00–18:00', '08:00–12:00, 13:00–18:00', '08:00', '25:00–26:00', '08:60–20:00', '24:00–08:00', '08:00–24:30', '08:00–08:00', '00:00–00:00', 'цілодобово, крім неділі'];
    for (const h of odd) expect(openState(h, undefined, 720), h).toBeNull();
    expect(openState(undefined, undefined, 720)).toBeNull();
    expect(openState('', false, 720)).toBeNull();
  });
  it('суперечність між годинами й позначкою: стан невідомий', () => {
    expect(openState('09:00–18:00', true, 720)).toBeNull();
    expect(openState('цілодобово', false, 720)).toBeNull();
  });
  it('київський час: літній, зимовий і день переведення годинника', () => {
    const label = (iso: string) => openLabel(openState('09:00–18:00', false, kyivNow(Date.parse(iso)).minute));
    // Влітку UTC+3, взимку UTC+2.
    expect(label('2026-07-01T05:59:00Z')).toBe('зачинено, з 09:00');
    expect(label('2026-07-01T06:00:00Z')).toBe('відкрито до 18:00');
    expect(label('2026-12-01T06:59:00Z')).toBe('зачинено, з 09:00');
    expect(label('2026-12-01T07:00:00Z')).toBe('відкрито до 18:00');
    expect(label('2026-10-25T06:59:00Z')).toBe('зачинено, з 09:00');
    expect(label('2026-10-25T07:00:00Z')).toBe('відкрито до 18:00');
    // Північ у Києві ще належить попередній добі UTC.
    expect(kyivNow(Date.parse('2026-12-01T22:00:00Z')).minute).toBe(0);
  });
  it('усі пункти демо-даних мають відомий стан щохвилини', () => {
    for (const p of makePoints()) for (const m of [0, 450, 540, 720, 1080, 1259, 1439]) expect(openState(p.hours, p.is24x7, m), p.id).not.toBeNull();
  });
});
