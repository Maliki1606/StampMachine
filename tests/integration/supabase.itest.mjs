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
