/** Підкаталог, у якому живе сайт: порожній для власного сервера, «/kompas» на GitHub Pages. */
export const BASE = import.meta.env.BASE_URL.replace(/\/$/, '');
/** Шлях маршруту без підкаталогу й навпаки. */
export const toRoute = (pathname: string) => (BASE && pathname.startsWith(BASE) ? pathname.slice(BASE.length) || '/' : pathname);
export const toUrl = (route: string) => (BASE && !route.startsWith(`${BASE}/`) ? BASE + route : route);
