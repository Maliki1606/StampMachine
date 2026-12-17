/* ---------- antwoorden naar de server, AI-oefenstof terug ----------
   Alleen op een apparaat dat een ouder heeft gekoppeld, met een kind dat is ingelogd.
   Elk antwoord gaat eerst in een wachtrij in localStorage, zodat er niets verloren gaat zonder internet.
   Een paar seconden na het laatste antwoord (en bij het opstarten) gaat de wachtrij in één keer naar de server.
   Terug komt de stand per vaardigheid en de AI-oefenstof die voor dit kind klaarstaat. */

/**
 * @typedef {Object} AiSet
 * @property {string} id
 * @property {'practice' | 'week'} kind
 * @property {string | null} skill
 * @property {string | null} theme
 * @property {number} round
 * @property {Question[]} items
 * @property {AiWeek | null} lesson
 * @property {string} created_at
 *
 * @typedef {{ theme: string, title: string, summary: string, days: AiDay[] }} AiWeek
 * @typedef {{ day: number, topic: string, title: string, intro: string, sections: { heading: string, text: string }[], funfact: string, items: Question[] }} AiDay
 * @typedef {{ skills: { skill: string, attempts: number, correct: number, status: string, rounds: number }[], sets: AiSet[], waiting: number, paused: boolean, at: number }} CloudCache
 */

const SYNC_DELAY = 4000;
const MAX_QUEUE = 2000;

const cloudKey = (/** @type {string} */ what) => `stampy-${what}:${(currentKid() || { id: '-' }).id}`;

function readJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch (e) { return fallback; }
}
function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* opslag vol */ }
}

/** Laatst bekende stand van de server. @returns {CloudCache} */
const cloudCache = () => readJson(cloudKey('ai'), { skills: [], sets: [], waiting: 0, paused: false, at: 0 });

/** Bij welke vaardigheid hoort een vraag? Vaste vragen uit de inhoud, en AI-vragen uit de cache. */
const SKILL_OF = new Map();
for (const w of WEEKS) {
  for (const list of [w.questions, w.typing, w.flashcards, w.puzzles || []]) {
    for (const q of list) if (/** @type {any} */ (q).skill) SKILL_OF.set(q.id, /** @type {any} */ (q).skill);
  }
}
function indexAiItems() {
  for (const set of cloudCache().sets) for (const q of set.items) SKILL_OF.set(q.id, /** @type {any} */ (q).skill);
}

/** Een willekeurig id, zodat een antwoord dat twee keer wordt verstuurd maar één keer telt. */
function clientId() {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

/** Huidige manier van spelen, voor de ouder ('quiz', 'kaart', 'draak', ...). */
function playMode() {
  if (typeof G !== 'undefined' && G) return G.mode;
  if (!$('#boss').hidden) return 'draak';
  return 'kaart';
}

/**
 * Wordt aangeroepen door recordAnswer() bij elk antwoord.
 * @param {string} id @param {'right' | 'almost' | 'wrong'} outcome @param {string} [given]
 */
function cloudRecord(id, outcome, given) {
  if (!kidActive()) return;
  const skill = SKILL_OF.get(id);
  if (!skill) return;
  const queue = readJson(cloudKey('queue'), []);
  queue.push({
    client_id: clientId(), item_id: id, skill, outcome, mode: playMode(),
    given: typeof given === 'string' ? given.slice(0, 120) : null,
    answered_at: new Date().toISOString(),
  });
  writeJson(cloudKey('queue'), queue.slice(-MAX_QUEUE));
  scheduleSync();
}

/** Een gespeelde set (of themaweek) afmelden, zodat de server weet dat hij klaar is. @param {string} setId */
function markSetDone(setId) {
  const done = readJson(cloudKey('done'), []);
  if (!done.includes(setId)) done.push(setId);
  writeJson(cloudKey('done'), done);
  scheduleSync(500);
}

/** Welke dagen van een themaweek zijn gespeeld. @param {string} setId @returns {number[]} */
const weekDaysDone = setId => readJson(cloudKey('days'), {})[setId] || [];

/** @param {string} setId @param {number} day @param {number} total */
function markWeekDay(setId, day, total) {
  const all = readJson(cloudKey('days'), {});
  const list = all[setId] || [];
  if (!list.includes(day)) list.push(day);
  all[setId] = list;
  writeJson(cloudKey('days'), all);
  if (list.length >= total) markSetDone(setId);
}

/** @type {number | undefined} */
let syncTimer;
let syncing = false;

function scheduleSync(ms = SYNC_DELAY) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, ms);
}

/** Roept de serverfunctie voor kinderen aan. @param {Record<string, unknown>} body */
async function kidCall(body) {
  const res = await fetch(`${CLOUD.url}/functions/v1/kind`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: CLOUD.anonKey, 'x-device-token': deviceToken() },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Fout ${res.status}`), { status: res.status });
  return data;
}

/** Stuurt de wachtrij en haalt nieuwe oefenstof op. Bij een fout blijft alles in de wachtrij staan. */
async function syncNow() {
  if (!kidActive() || syncing || !navigator.onLine) return;
  syncing = true;
  const kid = /** @type {Kid} */ (currentKid());
  const queue = readJson(cloudKey('queue'), []);
  const batch = queue.slice(0, 300);
  const done = readJson(cloudKey('done'), []);
  const before = cloudCache();
  try {
    const r = await kidCall({ action: 'sync', session: kid.session, attempts: batch, done_sets: done });
    if (currentKid()?.id !== kid.id) return; // intussen van speler gewisseld
    const sent = new Set(batch.map(a => a.client_id));
    writeJson(cloudKey('queue'), readJson(cloudKey('queue'), []).filter(a => !sent.has(a.client_id)));
    writeJson(cloudKey('done'), readJson(cloudKey('done'), []).filter(id => !done.includes(id)));
    /** @type {CloudCache} */
    const cache = { skills: r.skills || [], sets: r.sets || [], waiting: r.waiting || 0, paused: !!r.paused, at: Date.now() };
    writeJson(cloudKey('ai'), cache);
    indexAiItems();
    if (queue.length > batch.length) scheduleSync(500);

    const known = new Set(before.sets.map(s => s.id));
    const fresh = cache.sets.filter(s => !known.has(s.id));
    if (fresh.length && before.at) toast(fresh.some(s => s.kind === 'week') ? 'Stampy heeft een nieuwe themaweek voor je!' : 'Stampy heeft nieuwe oefening voor je gemaakt!');
    if (cache.waiting) scheduleSync(30_000); // er wordt nog iets gemaakt: straks nog eens kijken
    if (typeof onCloudUpdate === 'function') onCloudUpdate();
  } catch (err) {
    if (/** @type {any} */ (err).status === 401) {
      // Sessie verlopen of apparaat ontkoppeld: opnieuw kiezen wie er speelt.
      if (/niet \(meer\) gekoppeld/.test(String(/** @type {Error} */ (err).message))) setDeviceToken('');
      else setKid({ ...kid, exp: 0 });
      navigate('#/wie');
    } else {
      scheduleSync(60_000);
    }
  } finally {
    syncing = false;
  }
}

if (cloudOn()) {
  indexAiItems();
  window.addEventListener('online', () => scheduleSync(1000));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') syncNow(); });
  scheduleSync(1500);
}
