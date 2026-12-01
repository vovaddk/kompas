import { CONFIG } from './config.ts';
import { operationResources, usesLiteApi } from './manifest.ts';
import { objective } from './optimize.ts';
import { estimateSuccess, priorSuccess, statKey, type SuccessTable } from './success.ts';
import type { Candidate, Evaluation, Operation, Resource, StateVector, Weights } from './types.ts';

export type EvalContext = {
  op: Operation;
  x: StateVector;
  G: number | null;
  /** cᵢ(t): частка ресурсу, доступна локально, за реальним станом Cache API. */
  cached: Readonly<Record<string, number>>;
  stats: SuccessTable;
  weights: Weights;
  current: Candidate | null;
  /** Завантажені ресурси поточної сторінки: повторно мережею не підуть. */
  resources?: readonly Resource[];
};

const c = (ctx: Pick<EvalContext, 'cached'>, id: string) =>
  Math.min(1, Math.max(0, ctx.cached[id] ?? 0));

const apiBytes = (cand: Candidate, op: Operation) =>
  cand.mode === 'offline'
    ? 0
    : op.apiRequests.reduce((sum, q) => {
        const one = usesLiteApi(cand.mode) ? q.liteBytes : q.fullBytes;
        return sum + one * (1 + (q.polled ? CONFIG.pollsPer10Min[cand.mode] * 0.25 : 0));
      }, 0);

/** D(u,t) = Σ dᵢ·vᵢ(u)·[1 − cᵢ(t)] + D_API(u,t), формула (5). */
export function traffic(
  cand: Candidate,
  ctx: EvalContext,
  rs: readonly Resource[] = operationResources(ctx.op),
): number {
  if (cand.mode === 'offline') return 0;
  return (
    rs.reduce((s, r) => s + r.sizeBytes * (cand.v[r.id] ?? 0) * (1 - c(ctx, r.id)), 0) +
    apiBytes(cand, ctx.op)
  );
}

/**
 * F(u,oⱼ) = Σ ρᵢ·Iᵢ(u) / Σ ρᵢ, формула (12), і окремо частка критичних функцій F_крит.
 * Функція доступна, якщо її ресурси ввімкнено і є звідки їх узяти.
 */
export function functionality(
  cand: Candidate,
  ctx: EvalContext,
): { F: number; Fcrit: number; missing: string[] } {
  let sum = 0;
  let got = 0;
  let crit = 0;
  let critGot = 0;
  const missing: string[] = [];
  for (const f of ctx.op.functions) {
    const available =
      f.needs.every((id) => cand.v[id] === 1 && (cand.mode !== 'offline' || c(ctx, id) > 0)) &&
      !(f.online && (cand.mode === 'offline' || ctx.x.C.value === false));
    const I = available ? (f.byMode?.[cand.mode] ?? 1) : 0;
    sum += f.weight;
    got += f.weight * I;
    if (f.critical) {
      crit += 1;
      if (I > 0) critGot += 1;
      else missing.push(f.title);
    }
  }
  return { F: sum ? got / sum : 1, Fcrit: crit ? critGot / crit : 1, missing };
}

/** Глибина ресурсу в графі залежностей: ресурси однієї глибини завантажуються паралельно. */
function depth(id: string, byId: Map<string, Resource>): number {
  const deps = byId.get(id)?.dependsOn ?? [];
  return deps.length ? 1 + Math.max(...deps.map((d) => depth(d, byId))) : 0;
}

/**
 * T(u,t) ≈ D_кр/B + N_посл·L + T_кл + T_сер, формула (13).
 * За політики π = standard другорядні ресурси конкурують за канал із критичними,
 * тому входять до D_кр; за critical-first — ні.
 */
export function time(
  cand: Candidate,
  ctx: EvalContext,
  rs: readonly Resource[] = operationResources(ctx.op),
) {
  const B = ctx.x.B.value ?? CONFIG.planning.B;
  const L = ctx.x.L.value ?? CONFIG.planning.L;
  const H = ctx.x.H.value ?? CONFIG.planning.H;
  const byId = new Map(rs.map((r) => [r.id, r]));
  const onlineCand = cand.mode !== 'offline';

  const blocking = rs.filter(
    (r) =>
      cand.v[r.id] === 1 && (r.mandatory || (cand.priority === 'standard' && r.type !== 'img')),
  );
  const missing = blocking.filter((r) => c(ctx, r.id) < 1);
  const mandatoryApi = onlineCand ? ctx.op.apiRequests.filter((q) => q.mandatory) : [];
  const criticalBytes = onlineCand
    ? missing.reduce((s, r) => s + r.sizeBytes * (1 - c(ctx, r.id)), 0) +
      mandatoryApi.reduce((s, q) => s + (usesLiteApi(cand.mode) ? q.liteBytes : q.fullBytes), 0)
    : 0;
  const levels = new Set(missing.filter((r) => r.mandatory).map((r) => depth(r.id, byId)));
  const sequential = onlineCand ? levels.size + mandatoryApi.length : 0;
  const jsKb = rs
    .filter((r) => r.type === 'js' && cand.v[r.id] === 1)
    .reduce((s, r) => s + r.sizeBytes / 1024, 0);
  const client = CONFIG.clientBaseMs[cand.mode] / (0.5 + H) + jsKb * CONFIG.parseMsPerKb;
  const network = onlineCand
    ? (criticalBytes * 8) / (Math.max(B, 0.01) * 1000) + sequential * L
    : 0;
  return {
    ms: network + client + (mandatoryApi.length ? CONFIG.serverMs : 0),
    criticalBytes,
    sequential,
    assumed: onlineCand && (ctx.x.B.value === null || ctx.x.L.value === null),
  };
}

/** Ê(u,t) = E₀(m,H) + Σ vᵢ·eᵢ + E_API, формула (14). Відносні одиниці: проксі, а не джоулі. */
export function energy(
  cand: Candidate,
  ctx: EvalContext,
  rs: readonly Resource[] = operationResources(ctx.op),
): number {
  const H = ctx.x.H.value ?? CONFIG.planning.H;
  const requests =
    cand.mode === 'offline'
      ? 0
      : ctx.op.apiRequests.reduce(
          (n, q) => n + 1 + (q.polled ? CONFIG.pollsPer10Min[cand.mode] : 0),
          0,
        );
  // Слабший пристрій працює довше над тим самим обсягом.
  return (
    CONFIG.energyBase[cand.mode] * (1.15 - 0.3 * H) +
    rs.reduce((s, r) => s + (cand.v[r.id] ?? 0) * (r.energyCost ?? 0), 0) +
    requests * CONFIG.energyPerRequest
  );
}

/** R(u,t) = 1 − P̂_усп(u, x(t)), формула (15). */
export function risk(cand: Candidate, ctx: EvalContext, sequential: number): number {
  const net = ctx.op.resources.some((id) => cand.v[id] === 1 && c(ctx, id) < 1);
  const apis = ctx.op.apiRequests.filter((q) => q.mandatory).length;
  const requests =
    cand.mode === 'offline' ? 1 : apis + (net ? Math.max(1, sequential - apis) * 0.5 : 0);
  if (cand.mode === 'offline') return ctx.op.needsServerConfirmation ? 1 : 0.2;
  const prior = priorSuccess(ctx.x.P.value, requests, CONFIG.attempts[cand.sync]);
  return 1 - estimateSuccess(ctx.stats[statKey(ctx.G, cand.mode)], prior);
}

export function evaluate(cand: Candidate, ctx: EvalContext): Evaluation {
  const rs = ctx.resources ?? operationResources(ctx.op);
  const { op } = ctx;
  const bytes = traffic(cand, ctx, rs);
  const f = functionality(cand, ctx);
  const t = time(cand, ctx, rs);
  const E = energy(cand, ctx, rs);
  const Rk = risk(cand, ctx, t.sequential);
  const cur = ctx.current;
  const switchCost =
    !cur || cur.id === cand.id
      ? 0
      : cur.mode === cand.mode
        ? CONFIG.switchCost.variant
        : CONFIG.switchCost.mode;

  // Ỹ = Y / Y_оп, формула (17): нормування на бюджет саме цієї операції.
  const scores = {
    T: t.ms / op.tMaxMs,
    D: bytes / op.budgetBytes,
    E: E / op.budgetEnergy,
    R: Rk,
    F: f.F,
    switchCost,
  };

  // Обмеження U_доп, формула (16).
  const reasons: string[] = [];
  if (cand.mode === 'offline') {
    if (ctx.x.C.value === true) reasons.push('API доступний, офлайн-сценарій не потрібен');
  } else {
    if (ctx.x.C.value === false) reasons.push('API недоступний (C = 0)');
    if (f.Fcrit < 1) reasons.push(`F_крит < 1: ${f.missing.join(', ')}`);
    if (1 - Rk < op.minSuccess) reasons.push(`P̂_усп ${(1 - Rk).toFixed(2)} < ${op.minSuccess}`);
    if (t.ms > op.tMaxMs) reasons.push(`T ${(t.ms / 1000).toFixed(1)} с > ${op.tMaxMs / 1000} с`);
    if (bytes > op.budgetBytes)
      reasons.push(`D ${Math.round(bytes / 1024)} КБ > ${Math.round(op.budgetBytes / 1024)} КБ`);
    if (E > op.budgetEnergy) reasons.push(`Ê ${E.toFixed(2)} > ${op.budgetEnergy}`);
    // Політика даних: операція з підтвердженням не може мати синхронізацію «немає».
    if (op.needsServerConfirmation && cand.sync === 'none')
      reasons.push('політика даних: потрібне підтвердження');
  }
  return {
    candidate: cand,
    bytes,
    criticalBytes: t.criticalBytes,
    timeMs: t.ms,
    energy: E,
    risk: Rk,
    F: f.F,
    Fcrit: f.Fcrit,
    scores,
    J: objective(scores, ctx.weights),
    feasible: reasons.length === 0,
    reasons,
    assumed: t.assumed,
  };
}
