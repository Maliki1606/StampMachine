/* Themaweken: vijf dagen met een korte les en oefenstof, gemaakt via de Batches-API (helft van de prijs).

   queued → (budget vastleggen) working/make → batch klaar → controle → working/check → batch klaar → ready
   Batches duren minuten tot uren. Er is geen klok: elke keer dat een kind synchroniseert of een ouder
   kijkt, wordt gekeken of een lopende batch klaar is. Mislukt een dag, dan gaat de week door met de rest. */
import { anthropic, BATCH_DISCOUNT, batchParams, costOf, type JsonCall, mockMode, readJson, worstCaseUsd } from './ai.ts';
import type { Usage } from './cost.ts';
import { skillInfo, theme as themeById, themes, themeSkill } from './catalog.ts';
import { admin, must } from './db.ts';
import { type AppItem, keepApproved, type Lesson, normalizeItems, normalizeLesson, type RawItem, WEEK_CHECK_SCHEMA, WEEK_DAY_SCHEMA } from './items.ts';
import { mockResponse } from './mock.ts';
import { runPracticeSet } from './practice.ts';
import { type LearnerProfile, type SkillInfo, SYSTEM_CHECKER, SYSTEM_MAKER, weekCheckPrompt, weekDayPrompt, type WeekTheme, weekTopic } from './prompts.ts';
import { learnerProfile, runReport } from './report.ts';

export const WEEK_DAYS = 5;
const ITEMS_PER_DAY = 10;
const MIN_DAYS = 3;
const MIN_ITEMS_PER_DAY = 4;
const EXTRA_SKILLS = 3;
const MAKER = { effort: 'medium', maxTokens: 20_000 } as const;
const CHECKER = { effort: 'medium', maxTokens: 8_000 } as const;
const CHECK_INPUT_CHARS = 14_000;
/** Zo vaak (hooguit) kijken of een batch klaar is. */
const POLL_EVERY_MS = Number(Deno.env.get('WEEK_POLL_MS') ?? 60_000);

export interface WeekDay extends Lesson { day: number; topic: string; items: AppItem[] }
interface Plan { skills: string[]; profile?: LearnerProfile | null }
interface WeekSet {
  id: string; child_id: string; theme: string; status: string; step: 'make' | 'check' | null;
  batch_id: string | null; lesson: { plan?: Plan; draft?: WeekDay[] } | null; cost_eur: number; updated_at: string;
}

const now = () => new Date().toISOString();

// ------------------------------------------------------------------ starten

/** Het volgende thema voor een kind: het eerste dat het nog niet heeft gehad (zonder vaste wereld). */
export async function nextTheme(childId: string): Promise<string | null> {
  const had = must(
    await admin().from('ai_sets').select('theme, created_at').eq('child_id', childId).eq('kind', 'week').neq('status', 'failed'),
    'eerdere weken ophalen',
  ) as { theme: string; created_at: string }[];
  const seen = new Set(had.map(h => h.theme));
  const open = themes().filter(t => !t.world);
  const fresh = open.find(t => !seen.has(t.id));
  if (fresh) return fresh.id;
  // Alles gehad: begin opnieuw bij het thema dat het langst geleden is.
  const last = new Map(had.map(h => [h.theme, h.created_at]));
  return open.sort((a, b) => (last.get(a.id) || '').localeCompare(last.get(b.id) || ''))[0]?.id || null;
}

export async function createWeek(parentId: string, childId: string, themeId: string): Promise<string> {
  if (!themeById(themeId)) throw new Error('Onbekend thema');
  const row = must(
    await admin().from('ai_sets').insert({ parent_id: parentId, child_id: childId, kind: 'week', theme: themeId, skill: themeSkill(themeId) })
      .select('id').single(),
    'week aanmaken',
  ) as { id: string };
  return row.id;
}

/** De vaardigheden waar het kind nu aan werkt (moeilijk eerst), om in het thema mee te oefenen. */
async function practiceSkills(childId: string): Promise<SkillInfo[]> {
  const rows = must(
    await admin().from('skill_state').select('skill, status, updated_at').eq('child_id', childId).in('status', ['moeilijk', 'oefenen'])
      .order('updated_at', { ascending: false }).limit(20),
    'vaardigheden ophalen',
  ) as { skill: string; status: string }[];
  const sorted = [...rows.filter(r => r.status === 'moeilijk'), ...rows.filter(r => r.status === 'oefenen')];
  return sorted.map(r => r.skill).filter(s => !s.startsWith('th.')).map(skillInfo).filter((s): s is SkillInfo => !!s).slice(0, EXTRA_SKILLS);
}

function dayCall(t: WeekTheme, day: number, skills: SkillInfo[], profile?: LearnerProfile | null): JsonCall {
  return {
    task: 'week', system: SYSTEM_MAKER, schema: WEEK_DAY_SCHEMA, ...MAKER,
    user: weekDayPrompt({ theme: t, day, themeSkill: themeSkill(t.id), skills, count: ITEMS_PER_DAY, profile }),
  };
}

export function weekMaxEur(makerUsers: string[], eurPerUsd: number): number {
  const makers = makerUsers.reduce((sum, user) => sum + worstCaseUsd({ system: SYSTEM_MAKER, user, maxTokens: MAKER.maxTokens }), 0);
  const checkers = makerUsers.length * worstCaseUsd({ system: SYSTEM_CHECKER, user: 'x'.repeat(CHECK_INPUT_CHARS), maxTokens: CHECKER.maxTokens });
  return Math.ceil((makers + checkers) * BATCH_DISCOUNT * eurPerUsd * 10_000) / 10_000;
}

/** Een batch indienen, of in testmodus een nep-batch die meteen klaar is. */
async function submit(calls: { id: string; call: JsonCall }[]): Promise<string> {
  if (mockMode()) return `mock:${crypto.randomUUID()}`;
  const batch = await anthropic().messages.batches.create({
    requests: calls.map(c => ({ custom_id: c.id, params: batchParams(c.call) })),
  });
  return batch.id;
}

/** Zet een week in de wachtrij om in een batch. */
export async function submitWeek(setId: string): Promise<'submitted' | 'budget' | 'skipped' | 'failed'> {
  const db = admin();
  const set = must(await db.from('ai_sets').select('id, child_id, theme, kind, status').eq('id', setId).single(), 'week ophalen') as
    { id: string; child_id: string; theme: string; kind: string; status: string };
  if (set.kind !== 'week' || set.status !== 'queued') return 'skipped';
  const t = themeById(set.theme);
  if (!t) {
    must(await db.from('ai_sets').update({ status: 'failed', error: 'Onbekend thema', updated_at: now() }).eq('id', setId), 'week afkeuren');
    return 'failed';
  }
  const skills = await practiceSkills(set.child_id);
  const profile = await learnerProfile(set.child_id);
  const calls = Array.from({ length: WEEK_DAYS }, (_, i) => ({ id: `day-${i + 1}`, call: dayCall(t, i + 1, skills, profile) }));

  const budget = must(await db.rpc('ai_budget'), 'budget ophalen') as { eur_per_usd: number };
  const eurPerUsd = Number(budget.eur_per_usd) || 1;
  const claim = must(await db.rpc('ai_claim', { p_set: setId, p_max_eur: weekMaxEur(calls.map(c => c.call.user), eurPerUsd) }), 'budget vastleggen');
  if (claim === 'budget') return 'budget';
  if (claim !== 'ok') return 'skipped';

  try {
    const batchId = await submit(calls);
    const plan: Plan = { skills: skills.map(s => s.id), profile };
    must(await db.from('ai_sets').update({ batch_id: batchId, step: 'make', lesson: { plan }, updated_at: now() }).eq('id', setId), 'batch bewaren');
    return 'submitted';
  } catch (err) {
    console.error('week indienen mislukt', setId, err);
    await db.from('ai_sets').update({ status: 'failed', error: 'Indienen bij Anthropic mislukt', reserved_eur: 0, updated_at: now() }).eq('id', setId);
    return 'failed';
  }
}

// ------------------------------------------------------------------ ophalen

interface Outcome { id: string; data?: unknown; usd: number; error?: string }

/** Resultaten van een batch, of null als hij nog bezig is. */
async function results(set: WeekSet, mockCalls: () => { id: string; call: JsonCall }[]): Promise<Outcome[] | null> {
  if (set.batch_id!.startsWith('mock:')) {
    return mockCalls().map(c => ({ id: c.id, data: mockResponse(c.call.task, c.call.user), usd: 0.005 }));
  }
  const client = anthropic();
  const batch = await client.messages.batches.retrieve(set.batch_id!);
  if (batch.processing_status !== 'ended') return null;
  const out: Outcome[] = [];
  for await (const r of await client.messages.batches.results(set.batch_id!)) {
    if (r.result.type !== 'succeeded') {
      out.push({ id: r.custom_id, usd: 0, error: `Batch: ${r.result.type}` });
      continue;
    }
    const msg = r.result.message;
    try {
      const data = readJson(msg, BATCH_DISCOUNT);
      out.push({ id: r.custom_id, data, usd: costOf(msg.model, msg.usage as Usage) * BATCH_DISCOUNT });
    } catch (err) {
      out.push({ id: r.custom_id, usd: Number((err as { usd?: number }).usd) || 0, error: (err as Error).message });
    }
  }
  return out;
}

const dayOf = (customId: string) => Number(customId.replace('day-', ''));

function makeCalls(t: WeekTheme, plan: Plan) {
  const skills = plan.skills.map(skillInfo).filter((s): s is SkillInfo => !!s);
  return Array.from({ length: WEEK_DAYS }, (_, i) => ({ id: `day-${i + 1}`, call: dayCall(t, i + 1, skills, plan.profile) }));
}

function checkCalls(t: WeekTheme, days: WeekDay[]) {
  return days.map(d => {
    const { items, day: _day, topic: _topic, ...lesson } = d;
    const forCheck = items.map(({ id: _id, ai: _ai, ...rest }) => rest);
    return {
      id: `day-${d.day}`,
      call: { task: 'week-check', system: SYSTEM_CHECKER, schema: WEEK_CHECK_SCHEMA, ...CHECKER, user: weekCheckPrompt(t, lesson, forCheck) } as JsonCall,
    };
  });
}

async function fail(set: WeekSet, extraEur: number, reason: string) {
  await admin().from('ai_sets').update({
    status: 'failed', error: reason.slice(0, 300), cost_eur: Number(set.cost_eur) + extraEur, reserved_eur: 0, batch_id: null, updated_at: now(),
  }).eq('id', set.id);
}

async function advance(set: WeekSet): Promise<void> {
  const db = admin();
  const t = themeById(set.theme)!;
  const plan = set.lesson?.plan || { skills: [] };
  const budget = must(await db.rpc('ai_budget'), 'budget ophalen') as { eur_per_usd: number };
  const eurPerUsd = Number(budget.eur_per_usd) || 1;

  if (set.step === 'make') {
    const res = await results(set, () => makeCalls(t, plan));
    if (!res) return;
    const eur = res.reduce((s, r) => s + r.usd, 0) * eurPerUsd;
    const allowed = new Set([themeSkill(t.id), ...plan.skills]);
    const days: WeekDay[] = [];
    for (const r of res.filter(r => r.data)) {
      const day = dayOf(r.id);
      const raw = r.data as { items: RawItem[] };
      const lesson = normalizeLesson(raw);
      const items = normalizeItems(raw.items, `aw-${set.id.slice(0, 8)}-d${day}`, it => (it.skill && allowed.has(it.skill) ? it.skill : null));
      if (lesson && items.length >= MIN_ITEMS_PER_DAY) days.push({ day, topic: weekTopic(t, day), ...lesson, items });
    }
    if (days.length < MIN_DAYS) return fail(set, eur, `Te weinig bruikbare dagen (${days.length})`);
    days.sort((a, b) => a.day - b.day);
    const batchId = await submit(checkCalls(t, days));
    must(await db.from('ai_sets').update({
      step: 'check', batch_id: batchId, lesson: { plan, draft: days }, cost_eur: Number(set.cost_eur) + eur, updated_at: now(),
    }).eq('id', set.id), 'nakijkbatch bewaren');
    return;
  }

  if (set.step === 'check') {
    const draft = set.lesson?.draft || [];
    const res = await results(set, () => checkCalls(t, draft));
    if (!res) return;
    const eur = res.reduce((s, r) => s + r.usd, 0) * eurPerUsd;
    const verdicts = new Map(res.map(r => [dayOf(r.id), r.data as { lesson_ok: boolean; results: { index: number; ok: boolean }[] } | undefined]));
    let dropped = 0;
    const days: WeekDay[] = [];
    for (const d of draft) {
      const v = verdicts.get(d.day);
      if (!v || v.lesson_ok !== true) { dropped += d.items.length; continue; }
      const items = keepApproved(d.items, v.results);
      dropped += d.items.length - items.length;
      if (items.length >= MIN_ITEMS_PER_DAY) days.push({ ...d, items });
    }
    if (days.length < MIN_DAYS) return fail(set, eur, `Nakijker keurde te veel af (${days.length} dagen over)`);
    must(await db.from('ai_sets').update({
      status: 'ready', step: null, batch_id: null, reserved_eur: 0, dropped, error: null,
      lesson: { theme: t.id, title: t.title, summary: t.summary, skills: plan.skills, days },
      items: days.flatMap(d => d.items),
      cost_eur: Number(set.cost_eur) + eur, updated_at: now(),
    }).eq('id', set.id), 'week opslaan');
  }
}

/** Kijkt of lopende weken verder kunnen. Voor één kind (bij synchroniseren) of één ouder (dashboard). */
export async function pollWeeks(scope: { childId?: string; parentId?: string }): Promise<void> {
  const db = admin();
  let q = db.from('ai_sets').select('id, child_id, theme, status, step, batch_id, lesson, cost_eur, updated_at')
    .eq('kind', 'week').eq('status', 'working').not('batch_id', 'is', null)
    .lt('updated_at', new Date(Date.now() - POLL_EVERY_MS).toISOString()).limit(3);
  if (scope.childId) q = q.eq('child_id', scope.childId);
  if (scope.parentId) q = q.eq('parent_id', scope.parentId);
  const sets = must(await q, 'lopende weken ophalen') as WeekSet[];
  for (const set of sets) {
    // Alleen verder als niemand anders deze set net heeft opgepakt (optimistische vergrendeling).
    const claimed = must(
      await db.from('ai_sets').update({ updated_at: now() }).eq('id', set.id).eq('updated_at', set.updated_at).select('id'),
      'week vergrendelen',
    ) as unknown[];
    if (!claimed.length) continue;
    try {
      await advance(set);
    } catch (err) {
      console.error('week bijwerken mislukt', set.id, err);
      // Laat de set staan: de volgende keer wordt het opnieuw geprobeerd.
    }
  }
}

// ------------------------------------------------------------------ alle soorten sets

/** Start het werk voor een set in de wachtrij, wat voor soort het ook is. */
export async function runSet(setId: string, kind: string): Promise<unknown> {
  if (kind === 'week') return submitWeek(setId);
  if (kind === 'report') return runReport(setId);
  if (kind === 'practice' || kind === 'challenge') return runPracticeSet(setId);
  return 'skipped'; // hints en nakijken lopen meteen, nooit via de wachtrij
}
