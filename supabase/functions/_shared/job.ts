/* Een klein AI-klusje meteen uitvoeren (een hint, het nakijken van één antwoord), met budget en logboek.

   Elk klusje krijgt een rij in ai_sets: zo telt het mee in het maandbudget en ziet de ouder het terug.
   Past het niet in het budget, dan wordt de rij weer weggehaald en krijgt de aanroeper 'budget' terug. */
import { worstCaseUsd } from './ai.ts';
import { admin, must } from './db.ts';

export type JobKind = 'hint' | 'review';

export class BudgetError extends Error {
  constructor(public reason: 'budget' | 'disabled') {
    super(reason === 'disabled' ? 'De AI staat uit' : 'Het AI-budget van deze maand is op');
  }
}

/** De wisselkoers uit de instellingen (1 als die ontbreekt). */
export async function eurPerUsd(): Promise<number> {
  const budget = must(await admin().rpc('ai_budget'), 'budget ophalen') as { eur_per_usd: number };
  return Number(budget.eur_per_usd) || 1;
}

/** Bovengrens van een reeks aanroepen in euro. */
export function maxEur(calls: { system: string; user: string; maxTokens: number }[], rate: number): number {
  return Math.ceil(calls.reduce((s, c) => s + worstCaseUsd(c), 0) * rate * 10_000) / 10_000;
}

export interface JobResult<R> { result: R; usd: number; log: Record<string, unknown> }

/**
 * Voert een klusje uit. `work` krijgt geen database-rechten mee; het geeft het resultaat, de kosten
 * en wat er in het logboek moet terug. Een fout in `work` mag een `usd`-veld hebben: die kosten tellen dan ook.
 */
export async function runJob<R>(
  o: { parentId: string; childId: string; kind: JobKind; skill: string | null; log: Record<string, unknown>; maxEur: number },
  work: () => Promise<JobResult<R>>,
): Promise<R> {
  const db = admin();
  const row = must(
    await db.from('ai_sets').insert({ parent_id: o.parentId, child_id: o.childId, kind: o.kind, skill: o.skill, lesson: o.log })
      .select('id').single(),
    'klusje aanmaken',
  ) as { id: string };
  const claim = must(await db.rpc('ai_claim', { p_set: row.id, p_max_eur: o.maxEur }), 'budget vastleggen') as string;
  if (claim !== 'ok') {
    await db.from('ai_sets').delete().eq('id', row.id);
    throw new BudgetError(claim === 'disabled' ? 'disabled' : 'budget');
  }

  const rate = await eurPerUsd();
  try {
    const done = await work();
    must(await db.from('ai_sets').update({
      status: 'done', lesson: { ...o.log, ...done.log }, cost_eur: done.usd * rate, reserved_eur: 0, updated_at: new Date().toISOString(),
    }).eq('id', row.id), 'klusje opslaan');
    return done.result;
  } catch (err) {
    const usd = Number((err as { usd?: number }).usd) || 0;
    await db.from('ai_sets').update({
      status: 'failed', error: String((err as Error).message).slice(0, 300), cost_eur: usd * rate, reserved_eur: 0,
      updated_at: new Date().toISOString(),
    }).eq('id', row.id);
    throw err;
  }
}

/** Hoeveel klusjes van deze soort dit kind de afgelopen 24 uur liet doen. */
export async function jobsToday(childId: string, kind: JobKind): Promise<number> {
  const { count } = await admin().from('ai_sets').select('id', { count: 'exact', head: true })
    .eq('child_id', childId).eq('kind', kind).gte('created_at', new Date(Date.now() - 86_400_000).toISOString());
  return count ?? 0;
}
