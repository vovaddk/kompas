import { APP_NAME } from '../core/app-name.ts';
import { route } from '../core/router.ts';
import { settings } from '../core/settings.ts';
import { useStore } from '../core/store.ts';
import { editAddress } from './edit-address.ts';
import { Icon } from './icons.tsx';

/** `desk`: короткий підпис у верхньому меню; `ico`: там лише піктограма з прихованою назвою. */
type Item = { href: string; label: string; short?: string; desk?: string; icon: string; at: 'both' | 'wide' | 'narrow'; ico?: boolean };
export const NAV: Item[] = [
  { href: '/', label: 'Головна', icon: 'home', at: 'narrow' },
  { href: '/svitlo', label: 'Світло', icon: 'bulb', at: 'both' },
  { href: '/punkty', label: 'Пункти допомоги', short: 'Пункти', desk: 'Пункти', icon: 'pin', at: 'both' },
  { href: '/karta', label: 'Карта', icon: 'map', at: 'wide' },
  { href: '/medytsyna', label: 'Медицина', icon: 'med', at: 'wide' },
  { href: '/dopomoha', label: 'Допомога й волонтери', desk: 'Допомога', icon: 'hands', at: 'wide' },
  { href: '/zvernennia/nove', label: 'Подати звернення', short: 'Звернення', desk: 'Звернення', icon: 'doc', at: 'both' },
  { href: '/zvernennia', label: 'Мої звернення', icon: 'list', at: 'wide', ico: true },
  { href: '/dovidka', label: 'Довідка', icon: 'book', at: 'wide' },
  { href: '/nalashtuvannia', label: 'Налаштування', icon: 'gear', at: 'wide', ico: true },
  { href: '/diagnostyka', label: 'Діагностика методу', icon: 'gauge', at: 'wide', ico: true },
  { href: '/shche', label: 'Ще', icon: 'more', at: 'narrow' },
];

/** Шапка плаката: назва, адреса з «змінити адресу», меню. На телефоні меню стоїть унизу екрана. */
export function Masthead() {
  const path = useStore(route).replace(/(.)\/$/, '$1');
  const s = useStore(settings);
  const open = useStore(editAddress);
  return (
    <header class="mast hd">
      <a class="brand" href="/">{APP_NAME}</a>
      <div class="mast-addr">
        {s.queue && (
          <>
            <span>{s.address ? s.address.label : `Черга ${s.queue}`}</span>
            {(path === '/' || path === '/svitlo') && (
              <button class="btn quiet" type="button" aria-expanded={open} onClick={() => editAddress.set(!open)}>змінити адресу</button>
            )}
          </>
        )}
      </div>
      <Nav path={path} />
    </header>
  );
}

function Nav({ path }: { path: string }) {
  const inMore = NAV.some((i) => i.at === 'wide' && i.href === path);
  return (
    <nav class="nav" aria-label="Основна навігація">
      <ul>
        {NAV.map((i) => (
          <li key={i.href} class={`${i.at === 'wide' ? 'wide-only' : i.at === 'narrow' ? 'narrow-only' : ''}${i.ico ? ' ico' : ''}`}>
            <a href={i.href} title={i.ico ? i.label : undefined} aria-current={path === i.href || (i.href === '/shche' && inMore) ? 'page' : undefined}>
              <Icon name={i.icon} />
              {i.ico ? (
                <span class="vh">{i.label}</span>
              ) : i.short ? (
                <>
                  <span class="wide-only">{i.desk ?? i.label}</span>
                  <span class="narrow-only">{i.short}</span>
                </>
              ) : (
                (i.desk ?? i.label)
              )}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
