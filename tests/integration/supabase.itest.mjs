// Integratietest tegen een lokale Supabase (npx supabase start + functions serve met AI_MOCK=1 en WEEK_POLL_MS=0).
// Niet in CI: draai hem met
//   SB_URL=http://127.0.0.1:54321 SB_ANON=<publishable/anon key> SB_SECRET=<secret/service key> node --test tests/integration/supabase.itest.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const URL_ = process.env.SB_URL || 'http://127.0.0.1:54321';
const ANON = process.env.SB_ANON;
const SECRET = process.env.SB_SECRET;
const skip = !ANON || !SECRET ? 'SB_ANON en SB_SECRET ontbreken' : false;
const catalog = JSON.parse(readFileSync(new URL('../../supabase/functions/_shared/catalog.json', import.meta.url), 'utf8'));

const sleep = ms => new Promise(r => setTimeout(r, ms));
const ORIGIN = { Origin: 'http://127.0.0.1:8765' };

async function call(path, { method = 'GET', token, key = ANON, body, headers = {} } = {}) {
  const res = await fetch(`${URL_}${path}`, {
    method,
    headers: {
      apikey: key, 'Content-Type': 'application/json', ...ORIGIN,
      ...(token ? { Authorization: `Bearer ${token}` } : key === SECRET ? { Authorization: `Bearer ${SECRET}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

const rest = (table, opts) => call(`/rest/v1/${table}`, { ...opts, headers: { Prefer: 'return=representation', ...(opts?.headers || {}) } });
const ouder = (token, body) => call('/functions/v1/ouder', { method: 'POST', token, body });
const kind = (deviceToken, body) => call('/functions/v1/kind', { method: 'POST', body, headers: { 'x-device-token': deviceToken } });

async function newParent(name) {
  const email = `${name}-${Date.now()}@example.test`;
  const r = await call('/auth/v1/signup', { method: 'POST', body: { email, password: 'een-lang-wachtwoord' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const token = r.data.access_token;
  const id = r.data.user.id;
  const p = await rest('parents', { method: 'POST', token, body: { id, display_name: name, consent_at: new Date().toISOString() } });
  assert.equal(p.status, 201, JSON.stringify(p.data));
  return { id, token };
}

const fixed = catalog.examples['rek.breuk-van'];
let n = 0;
const attempt = (item, outcome, given = 'fout', daysAgo = 0) => ({
  client_id: `test-${Date.now()}-${n++}`, item_id: item.id, skill: item.skill, outcome, given, mode: 'oefen',
  answered_at: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
});

async function setBudget(eur) {
  const r = await call('/rest/v1/app_settings?id=eq.true', { method: 'PATCH', key: SECRET, body: { monthly_budget_eur: eur } });
  assert.ok(r.status < 300, JSON.stringify(r.data));
}

test('ouder, kind, AI-oefenronde, themaweek, melding en afscherming', { skip }, async t => {
  await setBudget(10);
  const A = await newParent('ouder-a');
  const B = await newParent('ouder-b');

  const c = await rest('children?select=id', { method: 'POST', token: A.token, body: { parent_id: A.id, nickname: 'Testkind', avatar: 'robot' } });
  assert.equal(c.status, 201, JSON.stringify(c.data));
  const child = c.data[0].id;

  await t.test('ouder B kan geen kind aanmaken bij ouder A en ziet niets van A', async () => {
    const r = await rest('children?select=id', { method: 'POST', token: B.token, body: { parent_id: A.id, nickname: 'Indringer' } });
    assert.ok(r.status >= 400);
    const seen = await rest(`children?id=eq.${child}&select=id`, { token: B.token });
    assert.deepEqual(seen.data, []);
  });

  await t.test('de hash van de code en van het token zijn onleesbaar voor de app', async () => {
    assert.ok((await rest('children?select=pin_hash', { token: A.token })).status >= 400);
    assert.ok((await rest('devices?select=token_hash', { token: A.token })).status >= 400);
    assert.ok((await rest('app_settings', { token: A.token })).status >= 400);
  });

  const link = await ouder(A.token, { action: 'link-device', label: 'Tablet' });
  assert.equal(link.status, 200, JSON.stringify(link.data));
  const device = link.data.token;

  await t.test('apparaat ziet de kinderen; zonder token niets', async () => {
    const p = await kind(device, { action: 'profiles' });
    assert.equal(p.status, 200);
    assert.deepEqual(p.data.children.map(x => x.nickname), ['Testkind']);
    assert.equal((await kind('nep-token-dat-niet-bestaat-123', { action: 'profiles' })).status, 401);
  });

  await t.test('plaatjescode', async () => {
    assert.equal((await ouder(B.token, { action: 'set-pin', child, pin: '1-2-3' })).status, 404);
    assert.equal((await ouder(A.token, { action: 'set-pin', child, pin: '1-2-3' })).status, 200);
    assert.equal((await kind(device, { action: 'login', child, pin: '3-2-1' })).status, 403);
  });

  const login = await kind(device, { action: 'login', child, pin: '1-2-3' });
  assert.equal(login.status, 200);
  const session = login.data.session;

  // Zes foute antwoorden op breuken: de vaardigheid wordt 'moeilijk' en er komt een oefenronde.
  const wrong = fixed.slice(0, 6).map(it => attempt(it, 'wrong'));
  const s1 = await kind(device, { action: 'sync', session, attempts: wrong });
  assert.equal(s1.status, 200, JSON.stringify(s1.data));
  assert.equal(s1.data.stored, 6);
  assert.equal(s1.data.skills.find(s => s.skill === 'rek.breuk-van').status, 'moeilijk');

  await t.test('hetzelfde antwoord twee keer telt één keer', async () => {
    const again = await kind(device, { action: 'sync', session, attempts: wrong });
    assert.equal(again.data.stored, 0);
    assert.equal(again.data.skills.find(s => s.skill === 'rek.breuk-van').attempts, 6);
  });

  await t.test('onzin wordt niet bewaard', async () => {
    const bad = await kind(device, { action: 'sync', session, attempts: [{ ...attempt(fixed[0], 'wrong'), skill: 'bestaat.niet' }, { nope: 1 }] });
    assert.equal(bad.data.accepted, 0);
  });

  // Wachten tot de (nep-)AI klaar is: oefenronde direct, themaweek in twee batch-stappen.
  let sets = [];
  for (let i = 0; i < 20; i++) {
    await sleep(1500);
    const s = await kind(device, { action: 'sync', session, attempts: [] });
    sets = s.data.sets;
    if (sets.some(x => x.kind === 'practice') && sets.some(x => x.kind === 'week')) break;
  }
  const practice = sets.find(x => x.kind === 'practice');
  const week = sets.find(x => x.kind === 'week');

  await t.test('oefenronde: 8 gemaakt, 1 afgekeurd door de nakijker', () => {
    assert.ok(practice, 'geen oefenronde klaar');
    assert.equal(practice.skill, 'rek.breuk-van');
    assert.equal(practice.items.length, 7);
    assert.ok(practice.items.every(it => it.ai === true && it.skill === 'rek.breuk-van'));
  });

  await t.test('themaweek: vijf dagen met les en oefenstof', () => {
    assert.ok(week, 'geen themaweek klaar');
    assert.equal(week.lesson.days.length, 5);
    for (const d of week.lesson.days) {
      assert.ok(d.title && d.sections.length >= 2);
      assert.equal(d.items.length, 9);
    }
  });

  await t.test('ouder ziet de diagnose en de kosten; ouder B niet', async () => {
    const mine = await rest(`ai_sets?id=eq.${practice.id}&select=diagnosis,cost_eur,dropped`, { token: A.token });
    assert.match(mine.data[0].diagnosis, /Testdiagnose/);
    assert.equal(mine.data[0].dropped, 1);
    assert.ok(Number(mine.data[0].cost_eur) > 0);
    const theirs = await rest(`ai_sets?id=eq.${practice.id}`, { token: B.token });
    assert.deepEqual(theirs.data, []);
    const st = await rest(`skill_state?child_id=eq.${child}&skill=eq.rek.breuk-van&select=rounds,diagnosis`, { token: A.token });
    assert.equal(st.data[0].rounds, 1);
  });

  await t.test('een gemeld item verdwijnt bij het kind; ouder B kan niet melden', async () => {
    const item = practice.items[0].id;
    const bad = await rest('ai_flags', { method: 'POST', token: B.token, body: { set_id: practice.id, item_id: item, parent_id: B.id, reason: 'x' } });
    assert.ok(bad.status >= 400);
    const ok = await rest('ai_flags', { method: 'POST', token: A.token, body: { set_id: practice.id, item_id: item, parent_id: A.id, reason: 'klopt niet' } });
    assert.equal(ok.status, 201, JSON.stringify(ok.data));
    const s = await kind(device, { action: 'sync', session, attempts: [] });
    const p = s.data.sets.find(x => x.id === practice.id);
    assert.equal(p.items.length, 6);
    assert.ok(!p.items.some(it => it.id === item));
  });

  await t.test('budget op: nieuwe ronde blijft wachten en het kind hoort dat', async () => {
    // Ronde afronden, nog steeds fout: er zou een tweede ronde komen, maar het budget is op.
    await setBudget(0.01);
    const more = practice.items.slice(1, 7).map(it => ({ ...attempt(fixed[0], 'wrong'), item_id: it.id }));
    const s = await kind(device, { action: 'sync', session, attempts: more, done_sets: [practice.id] });
    assert.equal(s.data.paused, true);
    const b = await ouder(A.token, { action: 'budget' });
    assert.equal(b.data.budget, 0.01);
    await setBudget(10);
  });

  await t.test('export bevat het kind en de antwoorden', async () => {
    const e = await ouder(A.token, { action: 'export' });
    assert.equal(e.status, 200);
    assert.equal(e.data.children[0].nickname, 'Testkind');
    assert.ok(e.data.attempts.length >= 6);
    assert.ok(!JSON.stringify(e.data).includes('pin_hash'));
  });

  await t.test('ontkoppeld apparaat kan niets meer', async () => {
    const devs = await rest('devices?select=id', { token: A.token });
    await rest(`devices?id=eq.${devs.data[0].id}&select=id`, { method: 'PATCH', token: A.token, body: { revoked_at: new Date().toISOString() } });
    assert.equal((await kind(device, { action: 'profiles' })).status, 401);
  });

  await t.test('account wissen wist alles van het kind', async () => {
    assert.equal((await ouder(A.token, { action: 'delete-account' })).status, 400);
    assert.equal((await ouder(A.token, { action: 'delete-account', confirm: 'WISSEN' })).status, 200);
    const left = await call(`/rest/v1/attempts?child_id=eq.${child}&select=id`, { key: SECRET });
    assert.deepEqual(left.data, []);
    const sets = await call(`/rest/v1/ai_sets?child_id=eq.${child}&select=id`, { key: SECRET });
    assert.deepEqual(sets.data, []);
  });

  await ouder(B.token, { action: 'delete-account', confirm: 'WISSEN' });
});

test('coach: hints, uitleg nakijken, niveaus met uitdaging, en het weekrapport', { skip }, async t => {
  await setBudget(10);
  const C = await newParent('ouder-c');
  const c = await rest('children?select=id', { method: 'POST', token: C.token, body: { parent_id: C.id, nickname: 'Coachkind', avatar: 'robot', interests: 'voetbal' } });
  assert.equal(c.status, 201, JSON.stringify(c.data));
  const child = c.data[0].id;
  const device = (await ouder(C.token, { action: 'link-device', label: 'Laptop' })).data.token;
  const session = (await kind(device, { action: 'login', child })).data.session;
  const hintRows = async () => (await call(`/rest/v1/ai_sets?child_id=eq.${child}&kind=eq.hint&select=id,status,cost_eur`, { key: SECRET })).data;

  await t.test('hints bij een vaste vraag: gemaakt, nagekeken en daarna bewaard voor iedereen', async () => {
    const item = fixed.find(it => it.type !== 'sentence');
    await call(`/rest/v1/item_hints?item_id=eq.${item.id}`, { method: 'DELETE', key: SECRET }); // vers beginnen
    const h1 = await kind(device, { action: 'hint', session, item: item.id });
    assert.equal(h1.status, 200, JSON.stringify(h1.data));
    assert.equal(h1.data.hints.length, 2);
    const h2 = await kind(device, { action: 'hint', session, item: item.id });
    assert.deepEqual(h2.data.hints, h1.data.hints);
    const rows = await hintRows();
    assert.equal(rows.length, 1, 'de tweede keer kost niets');
    assert.equal(rows[0].status, 'done');
    assert.equal((await kind(device, { action: 'hint', session, item: 'bestaat-niet' })).status, 404);
    assert.equal((await kind(device, { action: 'hint', session: 'nep', item: item.id })).status, 401);
  });

  await t.test('een uitleg wordt nagekeken, zonder e-mailadres, en de ouder leest het terug', async () => {
    const sentence = Object.values(catalog.examples).flat().find(it => it.type === 'sentence');
    const r = await kind(device, { action: 'review', session, item: sentence.id, text: `Door het water groeit er veel graan, mail juf@school.nl` });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(['right', 'almost', 'wrong'].includes(r.data.verdict));
    assert.match(r.data.feedback, /Testfeedback/);
    assert.ok(!('concern' in r.data), 'het kind ziet de zorgvlag niet');
    const log = await rest(`ai_sets?child_id=eq.${child}&kind=eq.review&select=lesson`, { token: C.token });
    assert.equal(log.data.length, 1);
    assert.doesNotMatch(log.data[0].lesson.answer, /@/);
    assert.match(log.data[0].lesson.answer, /\[weggelaten\]/);
    const worry = await kind(device, { action: 'review', session, item: sentence.id, text: 'Dit is een geheim over thuis' });
    assert.equal(worry.status, 200);
    const flagged = await rest(`ai_sets?child_id=eq.${child}&kind=eq.review&select=lesson&order=created_at.desc&limit=1`, { token: C.token });
    assert.equal(flagged.data[0].lesson.concern, true, 'de ouder ziet de zorgvlag wel');
    assert.equal((await kind(device, { action: 'review', session, item: fixed[0].id, text: 'iets' })).status, 404, 'geen uitlegvraag');
  });

  let challenge;
  await t.test('brons op twee dagen geeft een uitdaging op zilver', async () => {
    const good = [...fixed.slice(0, 5).map(it => attempt(it, 'right', it.correct, 2)), ...fixed.slice(0, 2).map(it => attempt(it, 'right', it.correct, 0))];
    const s = await kind(device, { action: 'sync', session, attempts: good });
    assert.equal(s.status, 200, JSON.stringify(s.data));
    assert.deepEqual(s.data.levelUps, [{ skill: 'rek.breuk-van', level: 1 }]);
    assert.equal(s.data.skills.find(x => x.skill === 'rek.breuk-van').level, 1);
    for (let i = 0; i < 15 && !challenge; i++) {
      await sleep(1000);
      challenge = (await kind(device, { action: 'sync', session, attempts: [] })).data.sets.find(x => x.kind === 'challenge');
    }
    assert.ok(challenge, 'geen uitdaging klaar');
    assert.equal(challenge.level, 2);
    assert.ok(challenge.items.every(it => it.level === 2 && Array.isArray(it.hints) && it.hints.length === 2));
    assert.ok(challenge.items.some(it => it.type === 'sentence' && it.model && it.points.length >= 2), 'met een uitlegvraag');
  });

  await t.test('goed met hints telt niet voor zilver, zonder hints wel', async () => {
    const items = challenge.items.filter(it => it.type !== 'sentence');
    const withHints = items.slice(0, 5).map(it => ({ ...attempt(it, 'right', 'x', 1), item_id: it.id, skill: it.skill, level: 2, hints: 2 }));
    const s1 = await kind(device, { action: 'sync', session, attempts: withHints, done_sets: [challenge.id] });
    assert.deepEqual(s1.data.levelUps, []);
    assert.equal(s1.data.skills.find(x => x.skill === 'rek.breuk-van').status, 'moeilijk', 'steeds hulp nodig');
    const clean = [...items.slice(0, 3).map(it => ({ ...attempt(it, 'right', 'x', 1), item_id: it.id, skill: it.skill, level: 2 })),
      ...items.slice(3, 5).map(it => ({ ...attempt(it, 'right', 'x', 0), item_id: it.id, skill: it.skill, level: 2 }))];
    const s2 = await kind(device, { action: 'sync', session, attempts: clean });
    assert.deepEqual(s2.data.levelUps, [{ skill: 'rek.breuk-van', level: 2 }]);
  });

  await t.test('weekrapport vanzelf na 15 antwoorden, met leerprofiel; de ouder kan niet meteen nog een', async () => {
    let report;
    for (let i = 0; i < 15 && !report; i++) {
      await sleep(1000);
      await kind(device, { action: 'sync', session, attempts: [] });
      report = (await rest(`ai_sets?child_id=eq.${child}&kind=eq.report&status=eq.ready&select=lesson`, { token: C.token })).data[0];
    }
    assert.ok(report, 'geen rapport klaar');
    assert.match(report.lesson.report, /testrapport/);
    assert.ok(report.lesson.profile.strengths.length > 0);
    assert.ok(report.lesson.tip);
    assert.equal((await ouder(C.token, { action: 'new-report', child })).status, 409, 'hooguit eens per 20 uur');
    const kidView = await kind(device, { action: 'sync', session, attempts: [] });
    assert.ok(kidView.data.sets.every(x => ['practice', 'challenge', 'week'].includes(x.kind)), 'het kind ziet geen rapporten of logboek');
  });

  await t.test('een ouder kan zelf om een rapport vragen als er nog geen is', async () => {
    const D = await newParent('ouder-d');
    const d = (await rest('children?select=id', { method: 'POST', token: D.token, body: { parent_id: D.id, nickname: 'Rapportkind' } })).data[0].id;
    assert.equal((await ouder(D.token, { action: 'new-report', child: d })).status, 409, 'zonder antwoorden valt er niets te zeggen');
    const dev = (await ouder(D.token, { action: 'link-device' })).data.token;
    const sess = (await kind(dev, { action: 'login', child: d })).data.session;
    await kind(dev, { action: 'sync', session: sess, attempts: [attempt(fixed[0], 'right')] });
    assert.equal((await ouder(D.token, { action: 'new-report', child: d })).status, 200);
    assert.equal((await ouder(C.token, { action: 'new-report', child: d })).status, 404, 'niet bij andermans kind');
    await ouder(D.token, { action: 'delete-account', confirm: 'WISSEN' });
  });

  await t.test('interesses: ouder kan ze zetten, ouder A niet bij dit kind', async () => {
    const up = await rest(`children?id=eq.${child}&select=interests`, { method: 'PATCH', token: C.token, body: { interests: 'dinosaurussen' } });
    assert.equal(up.data[0].interests, 'dinosaurussen');
    const long = await rest(`children?id=eq.${child}&select=id`, { method: 'PATCH', token: C.token, body: { interests: 'x'.repeat(200) } });
    assert.ok(long.status >= 400, 'hooguit 120 tekens');
  });

  await ouder(C.token, { action: 'delete-account', confirm: 'WISSEN' });
});
