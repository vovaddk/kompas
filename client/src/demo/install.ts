import { options, type VNode } from 'preact';
import { categorize } from '../sw/policy.ts';
import { handle } from './api.ts';
import './demo.css';

/** Вмикається лише у збірці для GitHub Pages (npm run build:pages). */
const BASE = import.meta.env.BASE_URL.replace(/\/$/, '');
const DATA = 'vp-data-v1';

// Посилання й зображення в коді абсолютні: на Pages сайт живе в підкаталозі.
const prefix = (v: unknown) => (typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') && BASE && v !== BASE && !v.startsWith(`${BASE}/`) ? BASE + v : v);
const prev = options.vnode;
options.vnode = (v: VNode) => {
  if (typeof v.type === 'string') {
    const p = v.props as { href?: unknown; src?: unknown };
    if (p.href) p.href = prefix(p.href);
    if (p.src) p.src = prefix(p.src);
  }
  prev?.(v);
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const real = window.fetch.bind(window);

window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const req = new Request(input instanceof URL ? input.href : input, init);
  const url = new URL(req.url);
  if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return real(input, init);
  const reference = categorize({ url: req.url, method: req.method }, location.origin).kind === 'reference';
  const cache = reference && 'caches' in window ? await caches.open(DATA).catch(() => null) : null;

  if (!navigator.onLine) {
    const hit = await cache?.match(req.url);
    if (!hit) throw new TypeError('Failed to fetch');
    const h = new Headers(hit.headers);
    h.set('x-from-cache', '1');
    return new Response(hit.body, { status: hit.status, headers: h });
  }
  const body = req.method === 'GET' ? new ArrayBuffer(0) : await req.arrayBuffer();
  await sleep(120 + Math.random() * 80);
  const r = await handle({ method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers, body });
  const res = new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), {
    status: r.status,
    headers: { 'content-type': 'application/json', 'x-fetched-at': String(Date.now()) },
  });
  if (cache && r.status === 200) await cache.put(req.url, res.clone()).catch(() => undefined);
  return res;
};

const strip = document.createElement('p');
strip.className = 'demo-strip';
strip.setAttribute('role', 'note');
strip.textContent = 'Демонстрація без сервера: звернення нікуди не надсилаються, номери видає імітація у вашому браузері.';
document.body.prepend(strip);
