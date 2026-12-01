import { CONFIG } from './config.ts';
import type { UserProfile, Weights } from './types.ts';

export function normalize(a: Weights): Weights {
  const sum = a.T + a.D + a.E + a.R + a.F + a.S;
  if (!(sum > 0)) throw new Error('Сума ваг має бути додатною');
  return { T: a.T / sum, D: a.D / sum, E: a.E / sum, R: a.R / sum, F: a.F / sum, S: a.S / sum };
}

/**
 * Адаптація ваг, формули (20)–(22):
 *   aE(t) = aE₀ + κE·max[0, (b_кр − b)/b_кр]
 *   aD(t) = aD₀ + κD·Ĝ(t+1)
 *   aR(t) = aR₀ + κR·Ĝ(t+1),  далі w = a / Σa.
 * Якщо заряд невідомий, доданок батареї дорівнює нулю; натомість діє лише явний профіль користувача.
 */
export function adaptWeights(
  Ghat: number | null,
  battery: number | null,
  profile: UserProfile = 'auto',
  base: Weights = CONFIG.base,
): Weights {
  const g = Ghat ?? 0;
  const bcr = CONFIG.criticalBattery;
  const low = battery === null ? 0 : Math.max(0, (bcr - battery) / bcr);
  const profileBoost = profile === 'economy' ? CONFIG.economyProfileBoost : 0;
  const E =
    profile === 'performance'
      ? base.E * 0.5 + CONFIG.kappaE * low
      : base.E + CONFIG.kappaE * low + profileBoost;
  return normalize({ ...base, E, D: base.D + CONFIG.kappaD * g, R: base.R + CONFIG.kappaR * g });
}
