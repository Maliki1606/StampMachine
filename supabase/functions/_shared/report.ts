/* Leerprofiel en weekrapport.

   Eén keer per week (als het kind genoeg heeft gedaan) bekijkt Claude alle leergegevens en maakt:
   - een leerprofiel (sterk in, werkt aan, denkfouten, volgende stappen) dat in elke volgende opdracht meegaat,
     zodat oefenstof, uitdagingen en themaweken op dit kind aansluiten;
   - een rapport voor de ouder, in gewone taal, met één tip voor thuis.
   Er gaan geen persoonsgegevens mee: geen naam, alleen vaardigheden, antwoorden en de interesses die de ouder invulde.

   Er is geen klok: bij het synchroniseren van een kind (en als een ouder erom vraagt) wordt gekeken of het tijd is. */
import { callJson, type JsonCall, RefusalError } from './ai.ts';
import { expectedOf, fixedItem, skillInfo } from './catalog.ts';
import { admin, must } from './db.ts';
import { type AppItem } from './items.ts';
import { cleanReport, REPORT_SCHEMA } from './clean.ts';
import { maxEur } from './job.ts';
import { type LearnerProfile, LEVEL_TEXT, type ReportInput, reportPrompt, SYSTEM_REPORTER } from './prompts.ts';

export const REPORT_EVERY_MS = 7 * 86_400_000;
/** Zo vaak mag een ouder zelf om een nieuw rapport vragen. */
export const REPORT_ON_REQUEST_MS = 20 * 3_600_000;
/** Zoveel antwoorden sinds het vorige rapport, anders valt er niets nieuws te zeggen. */
export const REPORT_MIN_ATTEMPTS = 15;
const REPORTER = { effort: 'medium', maxTokens: 12_000 } as const;
/** Ruime schatting van de lengte van de gegevens in de opdracht. */
const REPORT_INPUT_CHARS = 16_000;

export interface Report { profile: LearnerProfile; report: string; tip: string; since: string }

const now = () => new Date().toISOString();

/** Het leerprofiel van een kind voor in een opdracht: het laatste rapport plus de interesses. null als er niets is. */
export async function learnerProfile(childId: string): Promise<LearnerProfile | null> {
  const db = admin();
  const [last, child] = await Promise.all([
    db.from('ai_sets').select('lesson').eq('child_id', childId).eq('kind', 'report').eq('status', 'ready')
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('children').select('interests').eq('id', childId).maybeSingle(),
  ]);
  const profile = (last.data?.lesson as { profile?: LearnerProfile } | null)?.profile || null;
  const interests = String((child.data as { interests?: string } | null)?.interests || '').trim();
  if (!profile && !interests) return null;
  return { strengths: [], working_on: [], misconceptions: [], next_steps: [], ...(profile || {}), ...(interests ? { interests } : {}) };
}

/**
 * Zet een rapport in de wachtrij als het tijd is. Met `request` vraagt de ouder er zelf om:
 * dan mag het eerder (maar niet vaker dan eens per 20 uur) en is één antwoord genoeg.
 * Geeft het id van de nieuwe set, of null.
 */
export async function maybeQueueReport(parentId: string, childId: string, request = false): Promise<string | null> {
  const db = admin();
  const last = must(
    await db.from('ai_sets').select('created_at, status').eq('child_id', childId).eq('kind', 'report')
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
    'vorig rapport',
  ) as { created_at: string; status: string } | null;
  if (last && ['queued', 'working'].includes(last.status)) return null;
  const gap = request ? REPORT_ON_REQUEST_MS : REPORT_EVERY_MS;
  if (last && Date.now() - Date.parse(last.created_at) < gap) return null;

  let q = db.from('attempts').select('id', { count: 'exact', head: true }).eq('child_id', childId);
  if (last) q = q.gte('created_at', last.created_at);
  const { count } = await q;
  if ((count ?? 0) < (request ? 1 : REPORT_MIN_ATTEMPTS)) return null;

  const row = must(
    await db.from('ai_sets').insert({ parent_id: parentId, child_id: childId, kind: 'report' }).select('id').single(),
    'rapport aanmaken',
  ) as { id: string };
  return row.id;
}

/** Verzamelt de leergegevens sinds het vorige rapport (hooguit 30 dagen terug). */
async function gather(childId: string): Promise<ReportInput> {
  const db = admin();
  const prev = must(
    await db.from('ai_sets').select('created_at, lesson').eq('child_id', childId).eq('kind', 'report').eq('status', 'ready')
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
    'vorig rapport',
  ) as { created_at: string; lesson: { profile?: LearnerProfile } } | null;
  const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const since = prev && prev.created_at > monthAgo ? prev.created_at : monthAgo;

  const [states, attempts, sets, child] = await Promise.all([
    db.from('skill_state').select('skill, attempts, status, level, recent, diagnosis').eq('child_id', childId),
    db.from('attempts').select('item_id, skill, outcome, given, hints').eq('child_id', childId).gte('answered_at', since)
      .order('answered_at', { ascending: false }).limit(600),
    db.from('ai_sets').select('id, kind, items, lesson, status, created_at').eq('child_id', childId)
      .in('kind', ['practice', 'challenge', 'week', 'review']).gte('created_at', monthAgo).order('created_at', { ascending: false }).limit(60),
    db.from('children').select('interests').eq('id', childId).maybeSingle(),
  ]);
  const st = must(states, 'stand') as { skill: string; attempts: number; status: string; level: number; recent: { c: boolean }[]; diagnosis: string | null }[];
  const att = must(attempts, 'antwoorden') as { item_id: string; skill: string; outcome: string; given: string | null; hints: number }[];
  const ai = must(sets, 'sets') as { id: string; kind: string; items: AppItem[]; lesson: Record<string, unknown> | null; status: string; created_at: string }[];

  const aiItems = new Map<string, AppItem>();
  for (const s of ai) for (const it of s.items || []) aiItems.set(it.id, it);
  const hintsBySkill = new Map<string, number>();
  for (const a of att) if (a.hints > 0) hintsBySkill.set(a.skill, (hintsBySkill.get(a.skill) || 0) + 1);
  const title = (id: string) => skillInfo(id)?.title || id;

  const mistakes: ReportInput['mistakes'] = [];
  for (const a of att) {
    if (a.outcome === 'right' || mistakes.length >= 25) continue;
    const item = fixedItem(a.item_id) || aiItems.get(a.item_id);
    if (!item || item.type === 'sentence') continue;
    mistakes.push({ skill: title(a.skill), question: item.question, given: a.given || '', expected: expectedOf(item) });
  }

  const weeks = ai.filter(s => s.kind === 'week' && s.lesson && Array.isArray((s.lesson as { days?: unknown[] }).days)).map(s => {
    const prefix = `aw-${s.id.slice(0, 8)}-d`;
    const days = new Set(att.filter(a => a.item_id.startsWith(prefix)).map(a => a.item_id.slice(prefix.length).split('-')[0]));
    return { title: String((s.lesson as { title?: string }).title || ''), daysDone: days.size, days: ((s.lesson as { days: unknown[] }).days).length };
  });

  return {
    since: since.slice(0, 10),
    skills: st.filter(s => s.attempts > 0).sort((a, b) => b.attempts - a.attempts).slice(0, 30).map(s => ({
      title: title(s.skill), status: s.status, level: LEVEL_TEXT[s.level] || '', attempts: s.attempts,
      recentCorrect: `${(s.recent || []).filter(r => r.c).length}/${(s.recent || []).length}`,
      hintsUsed: hintsBySkill.get(s.skill) || 0, diagnosis: s.diagnosis,
    })),
    mistakes,
    reviews: ai.filter(s => s.kind === 'review' && s.status === 'done' && s.created_at >= since)
      .map(s => ({ question: String(s.lesson?.question || ''), verdict: String(s.lesson?.verdict || '') })),
    weeks,
    previous: prev?.lesson?.profile || null,
    interests: String((child.data as { interests?: string } | null)?.interests || ''),
  };
}

/** Maakt het rapport voor een set in de wachtrij. */
export async function runReport(setId: string): Promise<'ready' | 'failed' | 'budget' | 'skipped'> {
  const db = admin();
  const set = must(await db.from('ai_sets').select('id, child_id, kind, status').eq('id', setId).single(), 'rapport ophalen') as
    { id: string; child_id: string; kind: string; status: string };
  if (set.kind !== 'report' || set.status !== 'queued') return 'skipped';

  const input = await gather(set.child_id);
  const call: JsonCall = { task: 'report', system: SYSTEM_REPORTER, user: reportPrompt(input), schema: REPORT_SCHEMA, ...REPORTER };
  const budget = must(await db.rpc('ai_budget'), 'budget ophalen') as { eur_per_usd: number };
  const rate = Number(budget.eur_per_usd) || 1;
  const limit = maxEur([{ ...call, user: call.user.length > REPORT_INPUT_CHARS ? call.user : 'x'.repeat(REPORT_INPUT_CHARS) }], rate);
  const claim = must(await db.rpc('ai_claim', { p_set: setId, p_max_eur: limit }), 'budget vastleggen') as string;
  if (claim === 'budget') return 'budget';
  if (claim !== 'ok') return 'skipped';

  let usd = 0;
  try {
    const res = await callJson(call);
    usd = res.usd;
    const clean = cleanReport(res.data);
    if (!clean) throw new Error('Het rapport was niet bruikbaar');
    must(await db.from('ai_sets').update({
      status: 'ready', lesson: { ...clean, since: input.since }, cost_eur: usd * rate, reserved_eur: 0, error: null, updated_at: now(),
    }).eq('id', setId), 'rapport opslaan');
    return 'ready';
  } catch (err) {
    usd += Number((err as { usd?: number }).usd) || 0;
    const reason = err instanceof RefusalError ? 'Claude wilde dit rapport niet maken' : (err as Error).message;
    console.error('rapport mislukt', setId, reason);
    await db.from('ai_sets').update({ status: 'failed', error: reason.slice(0, 300), cost_eur: usd * rate, reserved_eur: 0, updated_at: now() }).eq('id', setId);
    return 'failed';
  }
}
