import type { HelpCategory, PointType } from '../../../server/src/contract.ts';

export const POINT_ICON: Record<PointType, string> = {
  resilience: 'fire',
  shelter: 'shield',
  aid: 'box',
  water: 'drop',
  pharmacy: 'pill',
  hospital: 'hospital',
  trauma: 'pulse',
};
export const HELP_ICON: Record<HelpCategory, string> = {
  transport: 'car',
  food: 'drop',
  medicine: 'pill',
  power: 'plug',
  shelter: 'shield',
  repair: 'wrench',
  other: 'hands',
};
