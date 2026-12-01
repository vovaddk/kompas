import { BASE, toRoute, toUrl } from './base.ts';
import { createStore } from './store.ts';

export const route = createStore(toRoute(location.pathname));

export function navigate(to: string, replace = false) {
  const u = new URL(toUrl(to), location.origin);
  if (u.pathname + u.search === location.pathname + location.search) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', u.pathname + u.search);
  route.set(toRoute(u.pathname));
  // Шлях той самий, змінився лише запит: сторінка, якій це важливо, слухає подію.
  dispatchEvent(new Event('vp-nav'));
  scrollTo(0, 0);
}

export function startRouter() {
  addEventListener('popstate', () => route.set(toRoute(location.pathname)));
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element).closest?.('a');
    if (!a || a.target || a.hasAttribute('download') || a.origin !== location.origin || !a.pathname.startsWith(`${BASE}/`)) return;
    if (a.pathname === location.pathname && a.hash) return;
    e.preventDefault();
    navigate(a.pathname + a.search);
  });
}
