import { useEffect, useState } from 'preact/hooks';
import type { AppealCategory, DemoAddress } from '../../../server/src/contract.ts';
import { searchAddresses } from '../core/addresses.ts';
import { Note } from '../ui/parts.tsx';

export { Art as BlockArt } from './art.tsx';

const HINTS: Record<AppealCategory, string> = {
  power: 'Вкажіть, чи є світло в сусідніх будинках, коли зникло й чи збігається це з графіком черги.',
  heating: 'Вкажіть температуру в кімнаті та чи холодні батареї в усьому під’їзді.',
  water: 'Вкажіть, чи немає лише гарячої води, який тиск і на яких поверхах.',
  roads: 'Вкажіть орієнтир: номер будинку, зупинку, перехрестя. Додайте фото, якщо воно є.',
  social: 'Вкажіть, яка саме допомога потрібна і скількох людей це стосується.',
  damage: 'Вкажіть, що пошкоджено, коли й чи є загроза. Якщо є, телефонуйте 112.',
  other: 'Почніть з головного: що сталося, де й коли.',
};
export const CategoryHints = ({ category }: { category: AppealCategory }) => <Note kind="info">{HINTS[category]}</Note>;

/** Автопідказка адрес у повному режимі. Шукає на пристрої: набраний текст звернення нікуди не йде. */
export function AddressSuggest({ value, onPick }: { value: string; onPick: (v: string) => void }) {
  const [items, setItems] = useState<DemoAddress[]>([]);
  useEffect(() => {
    const q = value.trim();
    if (q.length < 3) return setItems([]);
    let live = true;
    const t = setTimeout(() => {
      searchAddresses(q, 5).then(
        (r) => live && setItems(r.filter((a) => a.label !== value).slice(0, 4)),
        () => live && setItems([]),
      );
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [value]);
  if (!items.length) return null;
  return (
    <div class="chips" role="group" aria-label="Підказки адреси">
      {items.map((a) => (
        <button key={a.id} class="chip" type="button" onClick={() => onPick(a.label)}>
          {a.label}
        </button>
      ))}
    </div>
  );
}
