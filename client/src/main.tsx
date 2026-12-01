import { render } from 'preact';
import './styles/core.css';
import { collectMetrics } from './core/params.ts';
import { setupServiceWorker } from './core/pwa.ts';
import { startRouter } from './core/router.ts';
import { startRuntime } from './core/runtime.ts';
import { startSync } from './core/sync-runtime.ts';
import { App } from './ui/App.tsx';

startRouter();
startRuntime();
const root = document.getElementById('app')!;
root.textContent = '';
render(<App />, root);
startSync();

// Попереднє кешування починається після завантаження, щоб не забирати канал у критичного шляху.
const later = () => setTimeout(() => void setupServiceWorker().catch((e) => console.warn('Service Worker', e)), 800);
if (document.readyState === 'complete') later();
else addEventListener('load', later, { once: true });

// Нагадування: без збереженої згоди модуль не завантажується, дозвіл браузера тут не запитується.
const remind = () => setTimeout(() => void import('./core/reminders.ts').then((m) => m.startReminders()).catch(() => undefined), 800);
if (localStorage.getItem('vp.reminders')) document.readyState === 'complete' ? remind() : addEventListener('load', remind, { once: true });

if (collectMetrics) void import('./core/metrics.ts').then((m) => m.startMetrics());
