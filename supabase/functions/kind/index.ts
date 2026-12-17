/* Serverfunctie voor het apparaat van een kind. Een kind heeft geen account:
   - het apparaat is door een ouder gekoppeld en stuurt zijn geheime token mee (kop x-device-token);
   - het kind kiest zijn naam (en tikt eventueel zijn plaatjescode) en krijgt een sessie van 12 uur;
   - met die sessie stuurt het apparaat antwoorden en haalt het nieuwe AI-oefenstof op.

   Acties (POST, JSON { action, ... }):
     profiles                         → de kinderen van deze ouder (naam, plaatje, of er een code is)
     login   { child, pin? }          → { session }
     sync    { session, attempts[], done_sets[] } → stand per vaardigheid en klaarstaande oefenstof */
import { knownSkill } from '../_shared/catalog.ts';
import { admin, must } from '../_shared/db.ts';
import { background, HttpError, serve } from '../_shared/http.ts';
import { applyAttempts, emptyState, needsPractice, type Recent, type SkillState } from '../_shared/mastery.ts';
import { checkPin, KID_SESSION_MS, sha256Hex, signKidSession, verifyKidSession } from '../_shared/tokens.ts';
import { createWeek, nextTheme, pollWeeks, runSet } from '../_shared/week.ts';

const MAX_ATTEMPTS_PER_SYNC = 300;
/** Hooguit zoveel nieuwe AI-oefenrondes per kind per dag, wat er ook gebeurt. */
const MAX_SETS_PER_DAY = 6;
/** Hooguit zoveel nieuwe themaweken per kind per week. */
const MAX_WEEKS_PER_WEEK = 2;
const OPEN = ['queued', 'working', 'ready'];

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
  given: string | null; mode: string; answered_at: string;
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
  return { client_id, item_id, skill, outcome: s(r.outcome) as AttemptIn['outcome'], given, mode, answered_at: new Date(t).toISOString() };
}

async function sync(dev: Device, body: Record<string, unknown>) {
  const sess = await verifyKidSession(String(body.session || ''), secret());
  if (!sess || sess.device !== dev.id) throw new HttpError(401, 'Log opnieuw in');
  const child = await childOf(dev, sess.child);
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
        .select('client_id, item_id, skill, outcome, given, mode, answered_at'),
      'antwoorden bewaren',
    ) as AttemptIn[];
  }

  // 2. Beheersing bijwerken voor de vaardigheden met nieuwe antwoorden.
  const bySkill = new Map<string, AttemptIn[]>();
  for (const a of inserted) bySkill.set(a.skill, [...(bySkill.get(a.skill) || []), a]);
  const states = new Map<string, SkillState & { rounds: number }>();
  if (bySkill.size) {
    const rows = must(
      await db.from('skill_state').select('skill, attempts, correct, recent, status, rounds')
        .eq('child_id', child.id).in('skill', [...bySkill.keys()]),
      'stand ophalen',
    ) as (SkillState & { skill: string; rounds: number })[];
    const old = new Map(rows.map(r => [r.skill, r]));
    const upserts = [];
    for (const [skill, list] of bySkill) {
      list.sort((x, y) => x.answered_at.localeCompare(y.answered_at));
      const answers: Recent[] = list.map(a => ({ c: a.outcome === 'right', d: a.answered_at.slice(0, 10) }));
      const prev = old.get(skill);
      const next = applyAttempts(prev ? { attempts: prev.attempts, correct: prev.correct, recent: prev.recent, status: prev.status } : emptyState(), answers);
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

  // 4. Nieuwe oefenrondes in de wachtrij zetten waar het kind vastloopt.
  const open = must(
    await db.from('ai_sets').select('id, kind, skill, status, error').eq('child_id', child.id).in('status', OPEN),
    'open sets ophalen',
  ) as { id: string; kind: string; skill: string | null; status: string; error: string | null }[];
  const openSkills = new Set(open.filter(s => s.kind === 'practice').map(s => s.skill));
  const budget = must(await db.rpc('ai_budget'), 'budget ophalen') as { enabled: boolean; budget: number; spent: number; reserved: number };
  const budgetLeft = Number(budget.budget) - Number(budget.spent) - Number(budget.reserved);
  const paused = !budget.enabled || budgetLeft < 0.5;

  const toRun = open.filter(s => s.status === 'queued').map(s => ({ id: s.id, kind: s.kind }));
  if (!paused) {
    const since = new Date(now - 86_400_000).toISOString();
    const { count } = await db.from('ai_sets').select('id', { count: 'exact', head: true })
      .eq('child_id', child.id).eq('kind', 'practice').gte('created_at', since);
    let room = MAX_SETS_PER_DAY - (count ?? 0);
    for (const [skill, st] of states) {
      if (room <= 0) break;
      if (!needsPractice(st, openSkills.has(skill))) continue;
      const created = must(
        await db.from('ai_sets').insert({ parent_id: dev.parent_id, child_id: child.id, kind: 'practice', skill, round: st.rounds + 1 })
          .select('id').single(),
        'set aanmaken',
      ) as { id: string };
      toRun.push({ id: created.id, kind: 'practice' });
      room--;
    }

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
    await db.from('skill_state').select('skill, attempts, correct, status, rounds').eq('child_id', child.id),
    'stand ophalen',
  );
  const ready = must(
    await db.from('ai_sets').select('id, kind, skill, theme, round, items, lesson, created_at')
      .eq('child_id', child.id).eq('status', 'ready').order('created_at'),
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
    skills: allStates,
    sets,
    waiting: open.filter(s => s.status !== 'ready').length + toRun.filter(t => !open.some(o => o.id === t.id)).length,
    paused,
  };
}

serve(async (req, body) => {
  const dev = await deviceFrom(req);
  switch (body.action) {
    case 'profiles': return profiles(dev);
    case 'login': return login(dev, body);
    case 'sync': return sync(dev, body);
    default: throw new HttpError(400, 'Onbekende actie');
  }
});
