import { operationResources } from './manifest.ts';
import type { Candidate, ModeId, Operation, Resource } from './types.ts';

type Template = Pick<Candidate, 'mode' | 'cache' | 'priority' | 'sync'> & {
  id: string;
  /** Які необов'язкові ресурси вмикає варіант. */
  optional: (r: Resource) => boolean;
};

const HEAVY = new Set(['map-js', 'map-css', 'photos']);

/** U₀: п'ять підготовлених режимів, для повного — два варіанти складу ресурсів. */
const TEMPLATES: Template[] = [
  {
    id: 'full',
    mode: 'full',
    cache: 'swr',
    priority: 'standard',
    sync: 'immediate',
    optional: () => true,
  },
  {
    id: 'full/no-heavy',
    mode: 'full',
    cache: 'swr',
    priority: 'critical-first',
    sync: 'immediate',
    optional: (r) => !HEAVY.has(r.id),
  },
  {
    id: 'lite',
    mode: 'lite',
    cache: 'swr',
    priority: 'critical-first',
    sync: 'batched',
    optional: () => false,
  },
  {
    id: 'economy',
    mode: 'economy',
    cache: 'cache-first',
    priority: 'critical-first',
    sync: 'batched',
    optional: () => false,
  },
  {
    id: 'combined',
    mode: 'combined',
    cache: 'cache-first',
    priority: 'critical-first',
    sync: 'deferred',
    optional: () => false,
  },
  {
    id: 'offline',
    mode: 'offline',
    cache: 'cache-first',
    priority: 'critical-first',
    sync: 'none',
    optional: () => false,
  },
];

export function violations(v: Record<string, 0 | 1>, resources: readonly Resource[]): string[] {
  const out: string[] = [];
  for (const r of resources) {
    const vi = v[r.id] ?? 0;
    if (r.mandatory && vi < 1) out.push(`${r.id}: порушено vᵢ ≥ mᵢ`);
    for (const h of r.dependsOn ?? [])
      if (vi > (v[h] ?? 0)) out.push(`${r.id}: порушено vᵢ ≤ vₕ (${h})`);
  }
  return out;
}

/** Множина U₀ для операції без кандидатів, що порушують vᵢ ≥ mᵢ або vᵢ ≤ vₕ (формули 9–11). */
export function buildCandidates(
  op: Operation,
  resources: readonly Resource[] = operationResources(op),
): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const t of TEMPLATES) {
    const v = Object.fromEntries(
      resources.map((r) => [r.id, r.mandatory || t.optional(r) ? 1 : 0]),
    ) as Record<string, 0 | 1>;
    if (violations(v, resources).length) continue;
    // Однаковий склад у межах одного режиму не дублюємо.
    const key = `${t.mode}:${resources.map((r) => v[r.id]).join('')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: t.id, mode: t.mode, v, cache: t.cache, priority: t.priority, sync: t.sync });
  }
  return out;
}

export const MODES: ModeId[] = ['full', 'lite', 'economy', 'combined', 'offline'];
