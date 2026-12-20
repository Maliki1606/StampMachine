/* Serverfunctie voor ouders (ingelogd met Supabase Auth). Alles wat een ouder alleen mag lezen of
   eenvoudig mag wijzigen, doet de website rechtstreeks via de database (beveiligd per rij).
   Hier staat wat een geheim, het budget of de AI nodig heeft.

   Acties (POST, JSON { action, ... }):
     link-device  { label }            → { token } (één keer zichtbaar; alleen de hash wordt bewaard)
     set-pin      { child, pin|null }  → plaatjescode instellen of weghalen
     budget                            → { budget, spent, reserved, enabled } en lopende weken bijwerken
     start-week   { child, theme }     → nieuwe themaweek
     retry-set    { set }              → mislukte of gepauzeerde set opnieuw proberen
     new-report   { child }            → nu een nieuw weekrapport laten maken (hooguit eens per 20 uur)
     export                            → al je gegevens als JSON
     delete-account                    → account en alle gegevens van je kinderen wissen */
import { theme as themeById } from '../_shared/catalog.ts';
import { admin, must, parentFrom } from '../_shared/db.ts';
import { background, HttpError, serve } from '../_shared/http.ts';
import { hashPin, newDeviceToken, sha256Hex, validPin } from '../_shared/tokens.ts';
import { maybeQueueReport, REPORT_ON_REQUEST_MS } from '../_shared/report.ts';
import { createWeek, pollWeeks, runSet } from '../_shared/week.ts';

const MAX_DEVICES = 10;
const uuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v);

async function ownChild(parentId: string, childId: unknown) {
  if (!uuid(childId)) throw new HttpError(400, 'Onbekend kind');
  const c = must(await admin().from('children').select('id').eq('id', childId).eq('parent_id', parentId).maybeSingle(), 'kind zoeken');
  if (!c) throw new HttpError(404, 'Onbekend kind');
  return childId as string;
}

async function linkDevice(parentId: string, body: Record<string, unknown>) {
  const db = admin();
  const { count } = await db.from('devices').select('id', { count: 'exact', head: true }).eq('parent_id', parentId).is('revoked_at', null);
  if ((count ?? 0) >= MAX_DEVICES) throw new HttpError(400, `Hooguit ${MAX_DEVICES} gekoppelde apparaten; ontkoppel er eerst een`);
  const token = newDeviceToken();
  const label = typeof body.label === 'string' ? body.label.trim().slice(0, 40) : '';
  const row = must(
    await db.from('devices').insert({ parent_id: parentId, token_hash: await sha256Hex(token), label }).select('id').single(),
    'apparaat koppelen',
  ) as { id: string };
  return { token, device: row.id };
}

async function setPin(parentId: string, body: Record<string, unknown>) {
  const child = await ownChild(parentId, body.child);
  let pin_hash: string | null = null;
  if (body.pin !== null && body.pin !== undefined) {
    if (typeof body.pin !== 'string' || !validPin(body.pin)) throw new HttpError(400, 'Kies 3 tot 6 plaatjes');
    pin_hash = await hashPin(body.pin);
  }
  must(await admin().from('children').update({ pin_hash }).eq('id', child), 'code bewaren');
  return { ok: true, hasPin: !!pin_hash };
}

async function budget(parentId: string) {
  background(pollWeeks({ parentId }));
  const b = must(await admin().rpc('ai_budget'), 'budget ophalen') as Record<string, unknown>;
  return { budget: Number(b.budget), spent: Number(b.spent), reserved: Number(b.reserved), enabled: !!b.enabled };
}

async function startWeek(parentId: string, body: Record<string, unknown>) {
  const child = await ownChild(parentId, body.child);
  if (typeof body.theme !== 'string' || !themeById(body.theme)) throw new HttpError(400, 'Onbekend thema');
  const busy = must(
    await admin().from('ai_sets').select('id').eq('child_id', child).eq('kind', 'week').in('status', ['queued', 'working']),
    'lopende weken',
  ) as unknown[];
  if (busy.length) throw new HttpError(409, 'Er wordt al een themaweek gemaakt voor dit kind');
  const id = await createWeek(parentId, child, body.theme);
  background(runSet(id, 'week'));
  return { set: id };
}

async function retrySet(parentId: string, body: Record<string, unknown>) {
  if (!uuid(body.set)) throw new HttpError(400, 'Onbekende set');
  const db = admin();
  const set = must(await db.from('ai_sets').select('id, kind, status').eq('id', body.set).eq('parent_id', parentId).maybeSingle(), 'set zoeken') as
    { id: string; kind: string; status: string } | null;
  if (!set) throw new HttpError(404, 'Onbekende set');
  if (set.status !== 'failed' && set.status !== 'queued') throw new HttpError(409, 'Deze set hoeft niet opnieuw');
  if (set.kind === 'hint' || set.kind === 'review') throw new HttpError(409, 'Dit gebeurt alleen als je kind erom vraagt');
  must(await db.from('ai_sets').update({ status: 'queued', error: null, step: null, batch_id: null, updated_at: new Date().toISOString() }).eq('id', set.id), 'opnieuw');
  background(runSet(set.id, set.kind));
  return { ok: true };
}

async function newReport(parentId: string, body: Record<string, unknown>) {
  const child = await ownChild(parentId, body.child);
  const id = await maybeQueueReport(parentId, child, true);
  if (!id) {
    throw new HttpError(409, `Een nieuw rapport kan pas ${Math.round(REPORT_ON_REQUEST_MS / 3_600_000)} uur na het vorige, en als je kind sindsdien heeft geoefend`);
  }
  background(runSet(id, 'report'));
  return { set: id };
}

async function exportAll(parentId: string) {
  const db = admin();
  const children = must(await db.from('children').select('id, nickname, avatar, auto_weeks, interests, created_at').eq('parent_id', parentId), 'kinderen') as { id: string }[];
  const ids = children.map(c => c.id);
  const none = ['00000000-0000-0000-0000-000000000000'];
  return {
    exported_at: new Date().toISOString(),
    parent: must(await db.from('parents').select('display_name, consent_at, created_at').eq('id', parentId).single(), 'ouder'),
    children,
    devices: must(await db.from('devices').select('label, created_at, last_seen_at, revoked_at').eq('parent_id', parentId), 'apparaten'),
    attempts: must(await db.from('attempts').select('child_id, item_id, skill, outcome, given, mode, level, hints, answered_at').in('child_id', ids.length ? ids : none), 'antwoorden'),
    skill_state: must(await db.from('skill_state').select('*').in('child_id', ids.length ? ids : none), 'stand'),
    ai_sets: must(await db.from('ai_sets').select('id, child_id, kind, skill, theme, round, level, status, items, lesson, diagnosis, dropped, cost_eur, created_at').eq('parent_id', parentId), 'sets'),
    ai_flags: must(await db.from('ai_flags').select('set_id, item_id, reason, created_at').eq('parent_id', parentId), 'meldingen'),
  };
}

async function deleteAccount(parentId: string, body: Record<string, unknown>) {
  if (body.confirm !== 'WISSEN') throw new HttpError(400, 'Typ WISSEN om te bevestigen');
  // Het account wissen wist via de koppelingen (on delete cascade) ook de ouder, kinderen, apparaten, antwoorden en sets.
  const { error } = await admin().auth.admin.deleteUser(parentId);
  if (error) throw new Error(`account wissen: ${error.message}`);
  return { ok: true };
}

serve(async (req, body) => {
  const parentId = await parentFrom(req);
  switch (body.action) {
    case 'link-device': return linkDevice(parentId, body);
    case 'set-pin': return setPin(parentId, body);
    case 'budget': return budget(parentId);
    case 'start-week': return startWeek(parentId, body);
    case 'retry-set': return retrySet(parentId, body);
    case 'new-report': return newReport(parentId, body);
    case 'export': return exportAll(parentId);
    case 'delete-account': return deleteAccount(parentId, body);
    default: throw new HttpError(400, 'Onbekende actie');
  }
});
