import { useEffect, useState } from 'preact/hooks';
import { caps } from '../core/params.ts';
import { Icon } from './icons.tsx';

/** Чи справді копія лежить на пристрої: стверджуємо лише те, що прочитали зі сховища. */
export function OnDevice({ url, fetchedAt, count, whole }: { url: string; fetchedAt: number | null; count: number; whole: boolean }) {
  const [has, setHas] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const look = () =>
      caches.match(url, { ignoreVary: true }).then(
        (r) => live && setHas(!!r),
        () => live && setHas(null),
      );
    if (!caps.serviceWorker || !('caches' in globalThis)) return;
    void look();
    // Перше відвідування: воркер зберігає копію трохи згодом.
    const t = setTimeout(() => void look(), 5000);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [url, fetchedAt]);
  if (!fetchedAt || has === null) return null;
  return (
    <p class="off-note">
      <Icon name={has ? 'device' : 'info'} />
      <span>
        {has ? `Довідник на пристрої, записів: ${count}. Відкриється й без зв’язку.` : 'На пристрої ще не збережено.'}
        {!whole && ' Перелік неповний: сервер має більше записів.'}
      </span>
    </p>
  );
}
