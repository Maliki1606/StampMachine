/* Een AI-oefenronde maken voor één vaardigheid:
   - 'practice': het kind loopt vast, dus gerichte oefening op precies die fouten (op het niveau waar het aan werkt);
   - 'challenge': het kind beheerst een niveau, dus een uitdaging een stap hoger (zilver, goud, pro).
   Het leerprofiel uit het weekrapport gaat mee, zodat de oefenstof op dit kind aansluit.

   queued → (budget vastleggen) working → Claude maakt items → controle → tweede Claude kijkt na → ready
   Lukt het niet, dan failed met de reden; de kosten die al gemaakt zijn tellen altijd mee. */
import { callJson, RefusalError, worstCaseUsd } from './ai.ts';
import { examplesFor, expectedOf, fixedItem, skillInfo } from './catalog.ts';
import { admin, must } from './db.ts';
import { type AppItem, CHECK_SCHEMA, keepApproved, normalizeItems, PRACTICE_SCHEMA, type RawItem } from './items.ts';
import { challengePrompt, checkPrompt, type Mistake, practicePrompt, SYSTEM_CHECKER, SYSTEM_MAKER } from './prompts.ts';
import { learnerProfile } from './report.ts';

export const PRACTICE_COUNT = 8;
const MIN_ITEMS = 4;
const MAKER = { effort: 'medium', maxTokens: 16_000 } as const;
const CHECKER = { effort: 'medium', maxTokens: 8_000 } as const;
/** Ruime schatting van de lengte van de items in de nakijkopdracht. */
const CHECK_INPUT_CHARS = 9_000;

interface SetRow { id: string; child_id: string; skill: string; round: number; kind: string; status: string; level: number }

/** De fouten van het kind op deze vaardigheid, met de vraag erbij (vaste vraag of eerder AI-item). */
async function recentMistakes(childId: string, skill: string): Promise<Mistake[]> {
  const db = admin();
  const rows = must(
    await db.from('attempts').select('item_id, given, outcome')
      .eq('child_id', childId).eq('skill', skill).neq('outcome', 'right')
      .order('answered_at', { ascending: false }).limit(8),
    'fouten ophalen',
  ) as { item_id: string; given: string | null }[];

  const aiIds = rows.map(r => r.item_id).filter(id => id.startsWith('ai-'));
  const aiItems = new Map<string, AppItem>();
  if (aiIds.length) {
    const sets = must(
      await db.from('ai_sets').select('items').eq('child_id', childId).eq('skill', skill)
        .order('created_at', { ascending: false }).limit(10),
      'eerdere sets ophalen',
    ) as { items: AppItem[] }[];
    for (const s of sets) for (const it of s.items) aiItems.set(it.id, it);
  }

  const out: Mistake[] = [];
  for (const r of rows.reverse()) {
    const item = fixedItem(r.item_id) || aiItems.get(r.item_id);
    if (!item) continue;
    out.push({ question: item.question, given: r.given || '', expected: expectedOf(item) });
  }
  return out;
}

function makerCall(user: string, kind: string) {
  return { task: kind === 'challenge' ? 'challenge' as const : 'practice' as const, system: SYSTEM_MAKER, user, schema: PRACTICE_SCHEMA, ...MAKER };
}

/** Bovengrens van de kosten van één oefenronde in euro, voor de budgetreservering. */
export function practiceMaxEur(makerUser: string, eurPerUsd: number): number {
  const maker = worstCaseUsd({ system: SYSTEM_MAKER, user: makerUser, maxTokens: MAKER.maxTokens });
  const checker = worstCaseUsd({ system: SYSTEM_CHECKER, user: 'x'.repeat(CHECK_INPUT_CHARS), maxTokens: CHECKER.maxTokens });
  return Math.ceil((maker + checker) * eurPerUsd * 10_000) / 10_000;
}

/** Maakt de set. Veilig om vaker aan te roepen: alleen een set in de wachtrij wordt opgepakt. */
export async function runPracticeSet(setId: string): Promise<'ready' | 'failed' | 'budget' | 'skipped'> {
  const db = admin();
  const set = must(await db.from('ai_sets').select('id, child_id, skill, round, kind, status, level').eq('id', setId).single(), 'set ophalen') as SetRow;
  if ((set.kind !== 'practice' && set.kind !== 'challenge') || set.status !== 'queued') return 'skipped';
  const skill = skillInfo(set.skill);
  if (!skill) {
    must(await db.from('ai_sets').update({ status: 'failed', error: 'Onbekende vaardigheid', updated_at: new Date().toISOString() }).eq('id', setId), 'set afkeuren');
    return 'failed';
  }

  const state = must(
    await db.from('skill_state').select('diagnosis').eq('child_id', set.child_id).eq('skill', set.skill).maybeSingle(),
    'stand ophalen',
  ) as { diagnosis: string | null } | null;
  const profile = await learnerProfile(set.child_id);
  const user = set.kind === 'challenge'
    ? challengePrompt({ skill, examples: examplesFor(set.skill), level: set.level, round: set.round, count: PRACTICE_COUNT, profile })
    : practicePrompt({
      skill,
      examples: examplesFor(set.skill),
      mistakes: await recentMistakes(set.child_id, set.skill),
      round: set.round,
      previousDiagnosis: state?.diagnosis,
      count: PRACTICE_COUNT,
      level: set.level,
      profile,
    });

  const budget = must(await db.rpc('ai_budget'), 'budget ophalen') as { eur_per_usd: number };
  const eurPerUsd = Number(budget.eur_per_usd) || 1;
  const claim = must(await db.rpc('ai_claim', { p_set: setId, p_max_eur: practiceMaxEur(user, eurPerUsd) }), 'budget vastleggen') as string;
  if (claim === 'budget') return 'budget';
  if (claim !== 'ok') return 'skipped';

  let usd = 0;
  try {
    const made = await callJson<{ diagnosis: string; items: RawItem[] }>(makerCall(user, set.kind));
    usd += made.usd;
    const items = normalizeItems(made.data.items, `ai-${setId.slice(0, 8)}`, () => set.skill)
      .map(it => (set.level > 1 ? { ...it, level: set.level } : it));
    if (items.length < MIN_ITEMS) throw new Error(`Te weinig bruikbare items (${items.length})`);

    // De nakijker ziet de items zonder interne velden.
    const forCheck = items.map(({ id: _id, ai: _ai, skill: _skill, level: _level, ...rest }) => rest);
    const checked = await callJson<{ results: { index: number; ok: boolean; problem: string }[] }>({
      task: 'check', system: SYSTEM_CHECKER, user: checkPrompt(skill, forCheck), schema: CHECK_SCHEMA, ...CHECKER,
    });
    usd += checked.usd;
    const kept = keepApproved(items, checked.data.results);
    if (kept.length < MIN_ITEMS) throw new Error(`Nakijker keurde te veel af (${kept.length} over)`);

    const diagnosis = String(made.data.diagnosis || '').slice(0, 500);
    const now = new Date().toISOString();
    must(await db.from('ai_sets').update({
      status: 'ready', items: kept, diagnosis, dropped: items.length - kept.length,
      cost_eur: usd * eurPerUsd, reserved_eur: 0, error: null, updated_at: now,
    }).eq('id', setId), 'set opslaan');
    // De diagnose bij een vaardigheid gaat over wat het kind nog niet snapt; bij een uitdaging is er geen nieuwe.
    must(await db.from('skill_state').update(set.kind === 'practice' ? { rounds: set.round, diagnosis, updated_at: now } : { rounds: set.round, updated_at: now })
      .eq('child_id', set.child_id).eq('skill', set.skill), 'stand bijwerken');
    return 'ready';
  } catch (err) {
    usd += Number((err as { usd?: number }).usd) || 0;
    const reason = err instanceof RefusalError ? 'Claude wilde deze oefenstof niet maken' : (err as Error).message;
    console.error('oefenronde mislukt', setId, reason);
    await db.from('ai_sets').update({
      status: 'failed', error: reason.slice(0, 300), cost_eur: usd * eurPerUsd, reserved_eur: 0, updated_at: new Date().toISOString(),
    }).eq('id', setId);
    return 'failed';
  }
}
