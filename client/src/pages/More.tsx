import { NAV } from '../ui/Nav.tsx';
import { Icon } from '../ui/icons.tsx';

export default function More() {
  const items = [...NAV.filter((i) => i.at === 'wide'), { href: '/minimum', label: 'Мінімум: лише текст', icon: 'device' }, { href: '/test', label: 'Користувацьке тестування', icon: 'test' }];
  return (
    <div class="stack-l">
      <h1 tabIndex={-1}>Ще</h1>
      <ul class="more-list">
        {items.map((i) => (
          <li key={i.href}>
            <a href={i.href}>
              <span class="glyph"><Icon name={i.icon} /></span> {i.label} <Icon name="next" />
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
