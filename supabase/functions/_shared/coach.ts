/* De coach: hints bij vaste vragen, en het nakijken van een uitleg die het kind zelf schreef.

   Hints:  het kind tikt op 'Hint'. AI-vragen hebben hun hints al (gemaakt en nagekeken met de vraag).
           Voor een vraag uit het lesmateriaal maakt Claude twee hints, een tweede ronde kijkt ze na, en daarna
           worden ze bewaard voor iedereen. Er gaat niets over het kind mee: alleen de vraag.
   Nakijken: het kind schrijft een uitleg in een paar zinnen. Dat is de enige plek waar tekst van het kind naar
           Claude gaat. Daarom: ingekort, e-mailadressen, telefoonnummers en links eruit, als gegevens gemarkeerd,
           en alles komt in het logboek dat de ouder kan lezen. */
import { callJson, type JsonCall } from './ai.ts';
import { fixedItem, skillInfo } from './catalog.ts';
import { admin, must } from './db.ts';
import { cleanReview, HINT_CHECK_SCHEMA, HINT_SCHEMA, REVIEW_SCHEMA, type Review, scrub } from './clean.ts';
import { type AppItem, cleanHints } from './items.ts';
import { eurPerUsd, jobsToday, maxEur, runJob } from './job.ts';
import { hintCheckPrompt, hintPrompt, reviewPrompt, SYSTEM_CHECKER, SYSTEM_COACH, SYSTEM_REVIEWER } from './prompts.ts';

/** Hooguit zoveel nieuwe hints (niet uit de bewaarde) en nagekeken antwoorden per kind per dag. */
export const MAX_HINTS_PER_DAY = 25;
export const MAX_REVIEWS_PER_DAY = 30;

const HINT_MAKER = { effort: 'low', maxTokens: 4_000 } as const;
const HINT_CHECKER = { effort: 'low', maxTokens: 3_000 } as const;
const REVIEWER = { effort: 'low', maxTokens: 4_000 } as const;

/** De antwoorden die een hint niet mag noemen. */
function answersOf(item: { type: string; correct?: string; answers?: string[] }): string[] {
  if (item.type === 'choice') return item.correct ? [item.correct] : [];
  if (item.type === 'type') return item.answers || [];
  return [];
}

export type { Review };

const withUsd = (err: unknown, usd: number) => Object.assign(err as object, { usd: usd + (Number((err as { usd?: number }).usd) || 0) });

// ------------------------------------------------------------------ hints

/**
 * Twee hints bij een vaste vraag: uit de bewaarde hints, of nieuw gemaakt en nagekeken.
 * null als de vraag niet bestaat of geen hints kan hebben (uitlegvragen).
 */
export async function hintsFor(o: { parentId: string; childId: string; itemId: string }): Promise<string[] | null> {
  const item = fixedItem(o.itemId);
  if (!item || !['choice', 'truefalse', 'type'].includes(item.type)) return null;

  const db = admin();
  const saved = must(await db.from('item_hints').select('hints').eq('item_id', o.itemId).maybeSingle(), 'hints ophalen') as { hints: string[] } | null;
  if (saved) return saved.hints;

  if ((await jobsToday(o.childId, 'hint')) >= MAX_HINTS_PER_DAY) throw Object.assign(new Error('Genoeg hints voor vandaag'), { limit: true });

  const skill = skillInfo(item.skill);
  const make: JsonCall = { task: 'hint', system: SYSTEM_COACH, user: hintPrompt(skill, item), schema: HINT_SCHEMA, ...HINT_MAKER };
  const checkShape = { system: SYSTEM_CHECKER, user: hintCheckPrompt(item, ['x'.repeat(300), 'x'.repeat(300)]), maxTokens: HINT_CHECKER.maxTokens };
  const limit = maxEur([make, checkShape], await eurPerUsd());

  return runJob({ parentId: o.parentId, childId: o.childId, kind: 'hint', skill: item.skill, log: { item_id: o.itemId }, maxEur: limit }, async () => {
    let usd = 0;
    try {
      const made = await callJson<{ hints: string[] }>(make);
      usd += made.usd;
      const hints = cleanHints(made.data.hints, answersOf(item));
      if (hints.length < 2) throw new Error('Geen twee bruikbare hints');
      const checked = await callJson<{ ok: boolean; problem: string }>({
        task: 'hint-check', system: SYSTEM_CHECKER, user: hintCheckPrompt(item, hints), schema: HINT_CHECK_SCHEMA, ...HINT_CHECKER,
      });
      usd += checked.usd;
      if (checked.data.ok !== true) throw new Error(`Nakijker keurde de hints af: ${String(checked.data.problem || '').slice(0, 200)}`);
      // Twee kinderen tegelijk? Dan wint de eerste; de hints zijn even goed.
      must(await db.from('item_hints').upsert({ item_id: o.itemId, hints }, { onConflict: 'item_id', ignoreDuplicates: true }), 'hints bewaren');
      return { result: hints, usd, log: { hints } };
    } catch (err) {
      throw withUsd(err, usd);
    }
  });
}

// ------------------------------------------------------------------ uitleg nakijken

interface SentenceItem { id: string; skill: string; question: string; model: string; points: string[] }

/** Zoekt een uitlegvraag: uit het lesmateriaal, of uit de AI-oefenstof van dit kind. */
async function sentenceItem(childId: string, itemId: string): Promise<SentenceItem | null> {
  const fixed = fixedItem(itemId) as unknown as (SentenceItem & { type: string }) | undefined;
  if (fixed) return fixed.type === 'sentence' && fixed.model && fixed.points ? fixed : null;
  if (!/^a[iw]-/.test(itemId)) return null;
  const sets = must(
    await admin().from('ai_sets').select('items').eq('child_id', childId).in('kind', ['practice', 'challenge', 'week'])
      .filter('items', 'cs', JSON.stringify([{ id: itemId }])).limit(1),
    'vraag zoeken',
  ) as { items: AppItem[] }[];
  const item = sets[0]?.items.find(i => i.id === itemId);
  return item && item.type === 'sentence' && item.model && item.points ? (item as SentenceItem) : null;
}

/** Laat een uitleg van het kind nakijken. null als de vraag niet bestaat of geen uitlegvraag is. */
export async function reviewAnswer(o: { parentId: string; childId: string; itemId: string; text: string }): Promise<Review | null> {
  const item = await sentenceItem(o.childId, o.itemId);
  if (!item) return null;
  const answer = scrub(o.text);
  if (answer.replace(/[^\p{L}\p{N}]/gu, '').length < 3) {
    return { verdict: 'wrong', feedback: 'Schrijf eerst een paar woorden op. Wat weet je er al van?', points_found: [] };
  }
  if ((await jobsToday(o.childId, 'review')) >= MAX_REVIEWS_PER_DAY) throw Object.assign(new Error('Genoeg nagekeken voor vandaag'), { limit: true });

  const call: JsonCall = { task: 'review', system: SYSTEM_REVIEWER, user: reviewPrompt(item, answer), schema: REVIEW_SCHEMA, ...REVIEWER };
  const limit = maxEur([call], await eurPerUsd());
  return runJob({
    parentId: o.parentId, childId: o.childId, kind: 'review', skill: item.skill,
    log: { item_id: item.id, question: item.question, answer }, maxEur: limit,
  }, async () => {
    const res = await callJson(call);
    const review = cleanReview(res.data, item.points);
    const { concern, ...forKid } = review;
    return { result: forKid, usd: res.usd, log: { ...forKid, concern } };
  });
}

