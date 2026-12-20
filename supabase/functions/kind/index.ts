/* Serverfunctie voor het apparaat van een kind. Een kind heeft geen account:
   - het apparaat is door een ouder gekoppeld en stuurt zijn geheime token mee (kop x-device-token);
   - het kind kiest zijn naam (en tikt eventueel zijn plaatjescode) en krijgt een sessie van 12 uur;
   - met die sessie stuurt het apparaat antwoorden en haalt het nieuwe AI-oefenstof op.

   Acties (POST, JSON { action, ... }):
     profiles                         → de kinderen van deze ouder (naam, plaatje, of er een code is)
     login   { child, pin? }          → { session }
     sync    { session, attempts[], done_sets[] } → stand per vaardigheid, nieuwe niveaus en klaarstaande oefenstof
     hint    { session, item }        → { hints } twee hints bij een vraag uit het lesmateriaal
     review  { session, item, text }  → { verdict, feedback, points_found } de AI kijkt een uitleg van het kind na */
import { knownSkill } from '../_shared/catalog.ts';
import { hintsFor, reviewAnswer } from '../_shared/coach.ts';
import { admin, must } from '../_shared/db.ts';
import { background, HttpError, serve } from '../_shared/http.ts';
import { BudgetError } from '../_shared/job.ts';
import { type Answer, applyAttempts, emptyState, needsChallenge, needsPractice, type SkillState, targetLevel } from '../_shared/mastery.ts';
import { maybeQueueReport } from '../_shared/report.ts';
import { checkPin, KID_SESSION_MS, sha256Hex, signKidSession, verifyKidSession } from '../_shared/tokens.ts';
import { createWeek, nextTheme, pollWeeks, runSet } from '../_shared/week.ts';

const MAX_ATTEMPTS_PER_SYNC = 300;
/** Hooguit zoveel nieuwe AI-oefenrondes per kind per dag, wat er ook gebeurt. */
const MAX_SETS_PER_DAY = 6;
/** Hooguit zoveel nieuwe themaweken per kind per week. */
const MAX_WEEKS_PER_WEEK = 2;
const OPEN = ['queued', 'working', 'ready'];
/** De soorten AI-werk die het kind zelf speelt (hints, nakijken en rapporten niet). */
const PLAYABLE = ['practice', 'challenge', 'week'];

function secret(): string {
  const s = Deno.env.get('KID_SESSION_SECRET');
  if (!s || s.length < 32) throw new Error('KID_SESSION_SECRET ontbreekt of is te kort');
  return s;
}

interface Device { id: string; parent_id: string }

async function deviceFrom(req: Request): Promise<Device> {
  const token = req.headers.get('x-device-token') || '';
  if (token.length < 20 || token.length > 100) throw new HttpError(401, 'Dit apparaat is niet gekoppeld');
  const db = admin();
  const dev = must(
    await db.from('devices').select('id, parent_id').eq('token_hash', await sha256Hex(token)).is('revoked_at', null).maybeSingle(),
    'apparaat zoeken',
  ) as Device | null;
  if (!dev) throw new HttpError(401, 'Dit apparaat is niet (meer) gekoppeld');
  await db.from('devices').update({ last_seen_at: new Date().toISOString() }).eq('id', dev.id);
  return dev;
}

async function childOf(dev: Device, childId: unknown) {
  if (typeof childId !== 'string' || !/^[0-9a-f-]{36}$/.test(childId)) throw new HttpError(400, 'Onbekend kind');
  const child = must(
    await admin().from('children').select('id, pin_hash, auto_weeks').eq('id', childId).eq('parent_id', dev.parent_id).maybeSingle(),
    'kind zoeken',
  ) as { id: string; pin_hash: string | null; auto_weeks: boolean } | null;
  if (!child) throw new HttpError(404, 'Onbekend kind');
  return child;
}

// ------------------------------------------------------------------ profiles

async function profiles(dev: Device) {
  const rows = must(
    await admin().from('children').select('id, nickname, avatar, pin_hash').eq('parent_id', dev.parent_id).order('created_at'),
    'kinderen ophalen',
  ) as { id: string; nickname: string; avatar: string; pin_hash: string | null }[];
  return { children: rows.map(c => ({ id: c.id, nickname: c.nickname, avatar: c.avatar, hasPin: !!c.pin_hash })) };
}

// ------------------------------------------------------------------ login

async function login(dev: Device, body: Record<string, unknown>) {
  const child = await childOf(dev, body.child);
  if (child.pin_hash) {
    const pin = typeof body.pin === 'string' ? body.pin : '';
    if (!(await checkPin(pin, child.pin_hash))) {
      await new Promise(r => setTimeout(r, 800)); // raden traag maken
      throw new HttpError(403, 'Die plaatjescode klopt niet');
    }
  }
  const session = await signKidSession({ device: dev.id, child: child.id, exp: Date.now() + KID_SESSION_MS }, secret());
  return { session };
}

// ------------------------------------------------------------------ sync

interface AttemptIn {
  client_id: string; item_id: string; skill: string; outcome: 'right' | 'almost' | 'wrong';
  given: string | null; mode: string; answered_at: string; level: number; hints: number;
}

/** Controleert één antwoord van het apparaat. Ongeldige antwoorden worden overgeslagen, niet bewaard. */
function cleanAttempt(a: unknown, now: number): AttemptIn | null {
  if (!a || typeof a !== 'object') return null;
  const r = a as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  const client_id = s(r.client_id), item_id = s(r.item_id), skill = s(r.skill), mode = s(r.mode) || 'oefen';
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(client_id)) return null;
  if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(item_id)) return null;
  if (!knownSkill(skill)) return null;
  if (!['right', 'almost', 'wrong'].includes(s(r.outcome))) return null;
  if (!/^[a-z-]{1,20}$/.test(mode)) return null;
  const t = Date.parse(s(r.answered_at));
  if (!Number.isFinite(t) || t > now + 5 * 60_000 || t < now - 90 * 86_400_000) return null;
  const given = s(r.given).slice(0, 120) || null;
  const int = (v: unknown, lo: number, hi: number, def: number) => (Number.isInteger(v) ? Math.min(hi, Math.max(lo, v as number)) : def);
  return {
    client_id, item_id, skill, outcome: s(r.outcome) as AttemptIn['outcome'], given, mode, answered_at: new Date(t).toISOString(),
    level: int(r.level, 1, 4, 1), hints: int(r.hints, 0, 2, 0),
  };
}

/** Het ingelogde kind bij dit verzoek. */
async function kidFrom(dev: Device, body: Record<string, unknown>) {
  const sess = await verifyKidSession(String(body.session || ''), secret());
  if (!sess || sess.device !== dev.id) throw new HttpError(401, 'Log opnieuw in');
  return childOf(dev, sess.child);
}

async function sync(dev: Device, body: Record<string, unknown>) {
  const child = await kidFrom(dev, body);
  const db = admin();
  const now = Date.now();

  // 1. Nieuwe antwoorden bewaren. Een antwoord dat al binnen was (zelfde client_id) telt niet nog eens.
  const raw = Array.isArray(body.attempts) ? body.attempts.slice(0, MAX_ATTEMPTS_PER_SYNC) : [];
  const clean = raw.map(a => cleanAttempt(a, now)).filter((a): a is AttemptIn => !!a);
  let inserted: AttemptIn[] = [];
  if (clean.length) {
    inserted = must(
      await db.from('attempts')
        .upsert(clean.map(a => ({ ...a, child_id: child.id })), { onConflict: 'child_id,client_id', ignoreDuplicates: true })
        .select('client_id, item_id, skill, outcome, given, mode, answered_at, level, hints'),
      'antwoorden bewaren',
    ) as AttemptIn[];
  }

  // 2. Beheersing bijwerken voor de vaardigheden met nieuwe antwoorden.
  const bySkill = new Map<string, AttemptIn[]>();
  for (const a of inserted) bySkill.set(a.skill, [...(bySkill.get(a.skill) || []), a]);
  const states = new Map<string, SkillState & { rounds: number }>();
  const levelUps: { skill: string; level: number }[] = [];
  if (bySkill.size) {
    const rows = must(
      await db.from('skill_state').select('skill, attempts, correct, recent, status, rounds, level')
        .eq('child_id', child.id).in('skill', [...bySkill.keys()]),
      'stand ophalen',
    ) as (SkillState & { skill: string; rounds: number })[];
    const old = new Map(rows.map(r => [r.skill, r]));
    const upserts = [];
    for (const [skill, list] of bySkill) {
      list.sort((x, y) => x.answered_at.localeCompare(y.answered_at));
      const answers: Answer[] = list.map(a => ({ c: a.outcome === 'right', d: a.answered_at.slice(0, 10), level: a.level, hints: a.hints }));
      const prev = old.get(skill);
      const start: SkillState = prev
        ? { attempts: prev.attempts, correct: prev.correct, recent: prev.recent, status: prev.status, level: prev.level }
        : emptyState();
      const next = applyAttempts(start, answers);
      if (next.level > start.level) levelUps.push({ skill, level: next.level });
      states.set(skill, { ...next, rounds: prev?.rounds ?? 0 });
      upserts.push({ child_id: child.id, skill, ...next, updated_at: new Date().toISOString() });
    }
    must(await db.from('skill_state').upsert(upserts, { onConflict: 'child_id,skill' }), 'stand bewaren');
  }

  // 3. Gespeelde sets afronden.
  const done = (Array.isArray(body.done_sets) ? body.done_sets : []).filter(
    (id): id is string => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id),
  ).slice(0, 50);
  if (done.length) {
    must(await db.from('ai_sets').update({ status: 'done', updated_at: new Date().toISOString() })
      .eq('child_id', child.id).eq('status', 'ready').in('id', done), 'sets afronden');
  }

  // 4. Nieuwe oefenrondes in de wachtrij: gerichte oefening waar het kind vastloopt, een uitdaging waar het een niveau beheerst.
  const open = must(
    await db.from('ai_sets').select('id, kind, skill, status, error').eq('child_id', child.id).in('kind', PLAYABLE).in('status', OPEN),
    'open sets ophalen',
  ) as { id: string; kind: string; skill: string | null; status: string; error: string | null }[];
  const openSkills = new Set(open.filter(s => s.kind !== 'week').map(s => s.skill));
  const budget = must(await db.rpc('ai_budget'), 'budget ophalen') as { enabled: boolean; budget: number; spent: number; reserved: number };
  const budgetLeft = Number(budget.budget) - Number(budget.spent) - Number(budget.reserved);
  const paused = !budget.enabled || budgetLeft < 0.5;

  const toRun = open.filter(s => s.status === 'queued').map(s => ({ id: s.id, kind: s.kind }));
  if (!paused) {
    const since = new Date(now - 86_400_000).toISOString();
    const { count } = await db.from('ai_sets').select('id', { count: 'exact', head: true })
      .eq('child_id', child.id).in('kind', ['practice', 'challenge']).gte('created_at', since);
    let room = MAX_SETS_PER_DAY - (count ?? 0);
    // Vastlopen gaat voor: eerst de oefenrondes, dan de uitdagingen.
    const wanted = [...states].flatMap(([skill, st]) => {
      const hasOpen = openSkills.has(skill);
      if (needsPractice(st, hasOpen)) return [{ skill, st, kind: 'practice' }];
      if (needsChallenge(skill, st, hasOpen)) return [{ skill, st, kind: 'challenge' }];
      return [];
    }).sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'practice' ? -1 : 1));
    for (const w of wanted) {
      if (room <= 0) break;
      const created = must(
        await db.from('ai_sets').insert({
          parent_id: dev.parent_id, child_id: child.id, kind: w.kind, skill: w.skill, round: w.st.rounds + 1, level: targetLevel(w.st.level),
        }).select('id').single(),
        'set aanmaken',
      ) as { id: string };
      toRun.push({ id: created.id, kind: w.kind });
      room--;
    }

    // Het weekrapport voor de ouder (en het leerprofiel voor de AI), als het tijd is.
    const report = await maybeQueueReport(dev.parent_id, child.id);
    if (report) background(runSet(report, 'report'));

    // Steeds nieuwe stof: is er geen themaweek open, dan maakt de AI de volgende (als de ouder dat aan heeft staan).
    if (child.auto_weeks && !open.some(s => s.kind === 'week')) {
      const { count: weeks } = await db.from('ai_sets').select('id', { count: 'exact', head: true })
        .eq('child_id', child.id).eq('kind', 'week').gte('created_at', new Date(now - 7 * 86_400_000).toISOString());
      const themeId = (weeks ?? 0) < MAX_WEEKS_PER_WEEK ? await nextTheme(child.id) : null;
      if (themeId) toRun.push({ id: await createWeek(dev.parent_id, child.id, themeId), kind: 'week' });
    }
  }
  if (!paused) for (const s of toRun.slice(0, 3)) background(runSet(s.id, s.kind));
  background(pollWeeks({ childId: child.id }));

  // 5. Antwoord: de stand per vaardigheid en de oefenstof die klaarstaat (zonder items die een ouder heeft weggehaald).
  const allStates = must(
    await db.from('skill_state').select('skill, attempts, correct, status, rounds, level').eq('child_id', child.id),
    'stand ophalen',
  );
  const ready = must(
    await db.from('ai_sets').select('id, kind, skill, theme, round, level, items, lesson, created_at')
      .eq('child_id', child.id).in('kind', PLAYABLE).eq('status', 'ready').order('created_at'),
    'sets ophalen',
  ) as { id: string; items: { id: string }[]; lesson: unknown }[];
  const flags = ready.length
    ? must(await db.from('ai_flags').select('set_id, item_id').in('set_id', ready.map(s => s.id)), 'meldingen ophalen') as { set_id: string; item_id: string }[]
    : [];
  const hidden = new Set(flags.map(f => `${f.set_id}/${f.item_id}`));
  const visible = (setId: string) => (it: { id: string }) => !hidden.has(`${setId}/${it.id}`);
  const sets = ready.map(s => {
    const lesson = s.lesson as { days?: { items: { id: string }[] }[] } | null;
    return {
      ...s,
      items: s.items.filter(visible(s.id)),
      lesson: lesson?.days ? { ...lesson, days: lesson.days.map(d => ({ ...d, items: d.items.filter(visible(s.id)) })) } : lesson,
    };
  });

  return {
    accepted: clean.length,
    stored: inserted.length,
    levelUps,
    skills: allStates,
    sets,
    waiting: open.filter(s => s.status !== 'ready').length + toRun.filter(t => !open.some(o => o.id === t.id)).length,
    paused,
  };
}

// ------------------------------------------------------------------ coach

const itemId = (v: unknown) => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_.:-]{1,80}$/.test(v)) throw new HttpError(400, 'Onbekende vraag');
  return v;
};

/** Vertaalt een budget- of daglimiet naar een vriendelijk antwoord; de app valt dan terug op wat er al is. */
function coachError(err: unknown): never {
  if (err instanceof BudgetError) throw new HttpError(503, 'Stampy rust even uit. Probeer het later nog eens.');
  if ((err as { limit?: boolean }).limit) throw new HttpError(429, (err as Error).message);
  throw err;
}

async function hint(dev: Device, body: Record<string, unknown>) {
  const child = await kidFrom(dev, body);
  const hints = await hintsFor({ parentId: dev.parent_id, childId: child.id, itemId: itemId(body.item) }).catch(coachError);
  if (!hints) throw new HttpError(404, 'Bij deze vraag zijn geen hints');
  return { hints };
}

async function review(dev: Device, body: Record<string, unknown>) {
  const child = await kidFrom(dev, body);
  const text = typeof body.text === 'string' ? body.text : '';
  const result = await reviewAnswer({ parentId: dev.parent_id, childId: child.id, itemId: itemId(body.item), text }).catch(coachError);
  if (!result) throw new HttpError(404, 'Dit is geen uitlegvraag');
  return result;
}

serve(async (req, body) => {
  const dev = await deviceFrom(req);
  switch (body.action) {
    case 'profiles': return profiles(dev);
    case 'login': return login(dev, body);
    case 'sync': return sync(dev, body);
    case 'hint': return hint(dev, body);
    case 'review': return review(dev, body);
    default: throw new HttpError(400, 'Onbekende actie');
  }
});
