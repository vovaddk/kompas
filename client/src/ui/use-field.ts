import { useEffect } from 'preact/hooks';

/** `none` синє поле без відповіді, `wait` нейтральне, доки графік у дорозі. */
export type PowerState = 'on' | 'off' | 'maybe' | 'none' | 'wait';

/** Поле сторінки: смуга стану й шапка беруть його колір. */
export function useField(state: PowerState): void {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.power = state;
    return () => void delete root.dataset.power;
  }, [state]);
}
