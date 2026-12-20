/* ---------- ouderdeel ----------
   Inloggen met e-mail en wachtwoord (Supabase Auth). Bij het aanmaken geeft de ouder toestemming
   voor het bewaren van de leergegevens. Daarna: kinderen toevoegen, dit apparaat koppelen, per kind de
   stand per vaardigheid, de laatste fouten en alle AI-oefenstof (met een knop om iets weg te halen),
   het AI-budget van deze maand, en alles downloaden of wissen.

   De Supabase-bibliotheek wordt pas geladen als iemand dit scherm opent; kinderen hebben hem niet nodig.
   Wat een ouder leest, beveiligt de database zelf: een ouder ziet alleen de eigen kinderen. */

const CONSENT_TEXT = 'Ik ben ouder of verzorger. Ik geef toestemming dat de antwoorden van mijn kind(eren) worden bewaard, ' +
  'en dat een AI (Claude, van Anthropic) daarmee extra oefenstof maakt. Naar de AI gaan alleen vragen en antwoorden, nooit een naam. ' +
  'Ik kan alles op elk moment downloaden of wissen.';

const SET_STATUS = {
  queued: 'In de wachtrij', working: 'Wordt gemaakt', ready: 'Klaar voor je kind', done: 'Gespeeld', failed: 'Mislukt',
};
const SKILL_STATUS = { nieuw: 'Nieuw', oefenen: 'Oefent', moeilijk: 'Lastig', beheerst: 'Beheerst' };
const VERDICT_NL = { right: 'Goed', almost: 'Bijna', wrong: 'Nog niet' };

/** @type {any} */
let sb = null;
/** @type {any} */
let P = null;
/** Welke uitklapblokken open staan, zodat ze open blijven na het verversen. */
const pOpen = new Set();

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Kon ' + src + ' niet laden'));
    document.head.appendChild(s);
  });
}

async function parentClient() {
  if (sb) return sb;
  await loadScript('js/vendor/supabase.js');
  sb = /** @type {any} */ (window).supabase.createClient(CLOUD.url, CLOUD.anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'stampy-ouder' },
  });
  sb.auth.onAuthStateChange((/** @type {string} */ ev) => {
    if (ev === 'PASSWORD_RECOVERY') renderNewPassword();
  });
  return sb;
}

const euro = (/** @type {number} */ n) => '€ ' + Number(n || 0).toFixed(2).replace('.', ',');
const dateNl = (/** @type {string} */ iso) => new Date(iso).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' });
const redirectUrl = () => location.origin + location.pathname;

/** Roept de serverfunctie voor ouders aan. @param {string} action @param {Record<string, unknown>} [body] */
async function ouderCall(action, body = {}) {
  const { data, error } = await sb.functions.invoke('ouder', { body: { action, ...body } });
  if (error) {
    let msg = 'Dat lukte niet. Probeer het later nog eens.';
    try { msg = (await error.context.json()).error || msg; } catch (e) { /* geen JSON */ }
    throw new Error(msg);
  }
  return data;
}

/** Laat een fout netjes zien. @param {unknown} err */
const pFail = err => toast(err instanceof Error ? err.message : 'Er ging iets mis.');

/* ---------- openen ---------- */

async function openParent() {
  const el = $('#ouder');
  showScreen('ouder');
  if (!cloudOn()) {
    el.innerHTML = `<div class="ai-page ouder"><h1>Ouderdeel</h1>
      <p>Deze versie van de app draait zonder server. Alles staat alleen in deze browser; er is geen ouderdeel en geen AI-oefenstof.</p></div>`;
    return;
  }
  el.innerHTML = '<div class="ai-page ouder"><h1>Ouderdeel</h1><p>Even laden…</p></div>';
  try {
    const client = await parentClient();
    const { data } = await client.auth.getSession();
    if (/access_token=/.test(location.hash)) history.replaceState(null, '', '#/ouder');
    if (!data.session) return renderParentAuth();
    const { data: parent } = await client.from('parents').select('id, display_name').maybeSingle();
    if (!parent) return renderConsent();
    await loadParent(parent);
    renderDashboard();
  } catch (err) {
    el.innerHTML = `<div class="ai-page ouder"><h1>Ouderdeel</h1><p>Geen verbinding met de server. Probeer het later nog eens.</p></div>`;
  }
}

/* ---------- inloggen en account maken ---------- */

/** @param {'login' | 'signup'} [tab] @param {string} [note] */
function renderParentAuth(tab = 'login', note = '') {
  const el = $('#ouder');
  el.innerHTML = `<div class="ai-page ouder">
    <h1>Ouderdeel</h1>
    <p>Volg hoe het gaat, koppel het apparaat van je kind en bekijk alle oefenstof die de AI maakt.</p>
    ${note ? `<p class="p-note" role="status">${esc(note)}</p>` : ''}
    <div class="pf-seg p-tabs" role="tablist">
      <button type="button" role="tab" aria-selected="${tab === 'login'}" data-tab-auth="login">Inloggen</button>
      <button type="button" role="tab" aria-selected="${tab === 'signup'}" data-tab-auth="signup">Account maken</button>
    </div>
    ${tab === 'login' ? `<form class="p-form" id="pLogin">
      <label>E-mailadres<input type="email" name="email" autocomplete="email" required></label>
      <label>Wachtwoord<input type="password" name="password" autocomplete="current-password" required></label>
      <button class="cta blue" type="submit">Inloggen</button>
      <button class="p-link" type="button" id="pForgot">Wachtwoord vergeten?</button>
    </form>` : `<form class="p-form" id="pSignup">
      <label>Hoe mogen we je noemen? <small>(mag leeg)</small><input name="name" maxlength="40" autocomplete="nickname"></label>
      <label>E-mailadres<input type="email" name="email" autocomplete="email" required></label>
      <label>Wachtwoord <small>(minstens 10 tekens)</small><input type="password" name="password" minlength="10" autocomplete="new-password" required></label>
      <label class="p-check"><input type="checkbox" name="consent" required><span>${esc(CONSENT_TEXT)}</span></label>
      <button class="cta blue" type="submit">Account maken</button>
    </form>`}
    <p class="p-err" id="pErr" role="alert"></p>
  </div>`;

  el.querySelectorAll('[data-tab-auth]').forEach(b => b.addEventListener('click', () =>
    renderParentAuth(/** @type {any} */ (/** @type {HTMLElement} */ (b).dataset.tabAuth))));
  const err = (/** @type {string} */ m) => { $('#pErr').textContent = m; };

  const login = document.getElementById('pLogin');
  if (login) {
    login.addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(/** @type {HTMLFormElement} */ (login));
      const { error } = await sb.auth.signInWithPassword({ email: String(f.get('email')), password: String(f.get('password')) });
      if (error) return err(/confirm/i.test(error.message) ? 'Bevestig eerst je e-mailadres via de link in je mail.' : 'E-mailadres of wachtwoord klopt niet.');
      openParent();
    });
    $('#pForgot').addEventListener('click', async () => {
      const email = /** @type {HTMLInputElement} */ (login.querySelector('[name=email]')).value;
      if (!email) return err('Vul eerst je e-mailadres in.');
      await sb.auth.resetPasswordForEmail(email, { redirectTo: redirectUrl() });
      err('');
      toast('Als dit adres bij ons bekend is, krijg je een mail om een nieuw wachtwoord te kiezen.');
    });
  }

  const signup = document.getElementById('pSignup');
  if (signup) {
    signup.addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(/** @type {HTMLFormElement} */ (signup));
      if (!f.get('consent')) return err('Geef eerst toestemming.');
      const { data, error } = await sb.auth.signUp({
        email: String(f.get('email')), password: String(f.get('password')), options: { emailRedirectTo: redirectUrl() },
      });
      if (error) return err(/password/i.test(error.message) ? 'Kies een langer of sterker wachtwoord.' : 'Account maken lukte niet. Bestaat het al? Log dan in.');
      if (!data.session) return renderParentAuth('login', 'Bijna klaar: klik op de link in de mail die we je stuurden, en log daarna hier in.');
      const ok = await createParent(String(f.get('name') || ''));
      if (ok) openParent();
    });
  }
}

/** Ouderprofiel aanmaken, met het moment van toestemming. @param {string} name */
async function createParent(name) {
  const { data: u } = await sb.auth.getUser();
  const { error } = await sb.from('parents').insert({ id: u.user.id, display_name: name.trim().slice(0, 40), consent_at: new Date().toISOString() });
  if (error) { pFail(new Error('Profiel aanmaken lukte niet.')); return false; }
  return true;
}

/** Ingelogd, maar nog geen profiel (bijvoorbeeld na het bevestigen van het e-mailadres). */
function renderConsent() {
  $('#ouder').innerHTML = `<div class="ai-page ouder">
    <h1>Welkom</h1>
    <form class="p-form" id="pConsent">
      <label>Hoe mogen we je noemen? <small>(mag leeg)</small><input name="name" maxlength="40" autocomplete="nickname"></label>
      <label class="p-check"><input type="checkbox" name="consent" required><span>${esc(CONSENT_TEXT)}</span></label>
      <button class="cta blue" type="submit">Doorgaan</button>
      <button class="p-link" type="button" id="pOut">Uitloggen</button>
    </form>
  </div>`;
  $('#pConsent').addEventListener('submit', async e => {
    e.preventDefault();
    const f = new FormData(/** @type {HTMLFormElement} */ ($('#pConsent')));
    if (await createParent(String(f.get('name') || ''))) openParent();
  });
  $('#pOut').addEventListener('click', async () => { await sb.auth.signOut(); renderParentAuth(); });
}

function renderNewPassword() {
  showScreen('ouder');
  $('#ouder').innerHTML = `<div class="ai-page ouder"><h1>Nieuw wachtwoord</h1>
    <form class="p-form" id="pNewPw"><label>Nieuw wachtwoord <small>(minstens 10 tekens)</small><input type="password" name="password" minlength="10" autocomplete="new-password" required></label>
    <button class="cta blue" type="submit">Opslaan</button></form><p class="p-err" id="pErr" role="alert"></p></div>`;
  $('#pNewPw').addEventListener('submit', async e => {
    e.preventDefault();
    const pw = String(new FormData(/** @type {HTMLFormElement} */ ($('#pNewPw'))).get('password'));
    const { error } = await sb.auth.updateUser({ password: pw });
    if (error) { $('#pErr').textContent = 'Dat lukte niet. Kies een ander wachtwoord.'; return; }
    toast('Wachtwoord opgeslagen.');
    history.replaceState(null, '', '#/ouder');
    openParent();
  });
}

/* ---------- gegevens ---------- */

/** @param {{ id: string, display_name: string }} parent */
async function loadParent(parent) {
  const q = (/** @type {any} */ r) => { if (r.error) throw r.error; return r.data; };
  const [children, skills, attempts, sets, notes, flags, devices] = await Promise.all([
    sb.from('children').select('id, nickname, avatar, auto_weeks, interests, has_pin, created_at').order('created_at').then(q),
    sb.from('skill_state').select('child_id, skill, attempts, correct, status, level, rounds, diagnosis, updated_at').then(q),
    sb.from('attempts').select('child_id, item_id, skill, outcome, given, mode, hints, answered_at').order('answered_at', { ascending: false }).limit(500).then(q),
    sb.from('ai_sets').select('id, child_id, kind, skill, theme, round, level, status, items, lesson, diagnosis, dropped, cost_eur, error, created_at')
      .in('kind', ['practice', 'challenge', 'week']).order('created_at', { ascending: false }).limit(60).then(q),
    // Weekrapporten en nagekeken uitleg: wat de coach over je kind schreef.
    sb.from('ai_sets').select('id, child_id, kind, status, lesson, error, created_at')
      .in('kind', ['report', 'review']).order('created_at', { ascending: false }).limit(80).then(q),
    sb.from('ai_flags').select('set_id, item_id').then(q),
    sb.from('devices').select('id, label, created_at, last_seen_at, revoked_at').is('revoked_at', null).order('created_at').then(q),
  ]);
  let budget = null;
  try { budget = await ouderCall('budget'); } catch (e) { /* budget is bijzaak */ }
  P = { parent, children, skills, attempts, sets, notes, flags, devices, budget };
}

async function refreshParent() {
  try {
    await loadParent(P.parent);
    renderDashboard();
  } catch (err) { pFail(err); }
}

/** Vraagtekst en goed antwoord bij een item-id: vaste vragen en AI-items. */
function itemLookup() {
  const map = new Map();
  for (const w of WEEKS) {
    for (const q of [...w.questions, ...w.typing]) map.set(q.id, q);
    for (const c of w.flashcards) map.set(c.id, { question: c.front, correct: c.back });
  }
  for (const s of P.sets) for (const it of s.items) map.set(it.id, it);
  return map;
}

/** Het goede antwoord als tekst. @param {any} q */
function pAnswerOf(q) {
  if (!q) return '';
  if (q.type === 'truefalse') return q.answer ? 'waar' : 'niet waar';
  if (q.correct) return q.correct;
  if (q.answers) return q.answers.join(' / ');
  return q.model || '';
}

/** Stand van een vaardigheid in woorden; na brons: waar het kind nu naartoe werkt. @param {any} s */
function skillLabel(s) {
  if (s.level >= 4) return s.status === 'moeilijk' ? 'Lastig' : 'Pro';
  if (s.level >= 1 && s.status === 'oefenen') return `Op weg naar ${LEVELS[s.level + 1].name.toLowerCase()}`;
  return SKILL_STATUS[s.status];
}

/* ---------- dashboard ---------- */

function renderDashboard() {
  const el = $('#ouder');
  const b = P.budget;
  const frac = b ? Math.min(1, (b.spent + b.reserved) / (b.budget || 1)) : 0;
  const thisDevice = deviceToken();

  el.innerHTML = `<div class="ai-page ouder">
    <div class="topbar"><div class="grow"><h1>Ouderdeel</h1><p>${P.parent.display_name ? 'Hallo ' + esc(P.parent.display_name) : 'Welkom terug'}</p></div>
      <button class="btn" type="button" id="pLogout">Uitloggen</button></div>

    ${b ? `<section class="p-card p-budget" aria-labelledby="pBudgetT">
      <div class="p-row"><b id="pBudgetT">AI-budget deze maand</b><span>${euro(b.spent + b.reserved)} van ${euro(b.budget)}</span></div>
      <div class="pbar" role="progressbar" aria-label="AI-budget" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(frac * 100)}"><i style="width:${frac * 100}%"></i></div>
      ${!b.enabled ? '<p class="p-warn">De AI staat uit.</p>' : b.budget - b.spent - b.reserved < 0.5
        ? '<p class="p-warn">Het budget is (bijna) op. Nieuwe oefenstof wacht tot volgende maand; alles wat al klaarstaat, blijft gewoon werken.</p>'
        : '<p class="p-sub">Elke oefenronde kost een paar cent, een themaweek ongeveer € 0,30 tot € 1. Boven het maximum stopt de AI vanzelf.</p>'}
    </section>` : ''}

    <div class="sechead"><h2 class="sec-t">Kinderen</h2></div>
    ${P.children.map(childCard).join('') || '<p class="p-sub">Nog geen kinderen. Voeg hieronder je eerste kind toe.</p>'}
    ${P.children.length < 6 ? `<form class="p-card p-form p-add" id="pAddChild">
      <b>Kind toevoegen</b>
      <label>Roepnaam of bijnaam <small>(geen achternaam nodig)</small><input name="nickname" maxlength="20" required></label>
      <fieldset class="p-avatars"><legend>Plaatje</legend>${Object.entries(AVATARS).map(([k, v], i) =>
        `<label><input type="radio" name="avatar" value="${k}"${i === 0 ? ' checked' : ''}><span aria-label="${k}">${v}</span></label>`).join('')}</fieldset>
      <button class="cta blue" type="submit">Toevoegen</button>
    </form>` : ''}

    <div class="sechead"><h2 class="sec-t">Apparaten</h2></div>
    <section class="p-card">
      ${thisDevice
        ? `<div class="p-row"><span><b>Dit apparaat is gekoppeld.</b> Je kinderen kiezen hier hun naam.</span><a class="btn" href="#/wie">Wie speelt er?</a></div>`
        : `<form class="p-row p-link-dev" id="pLinkDev"><span class="grow"><b>Koppel dit apparaat</b><br><small>Doe dit op de tablet of computer van je kind.</small></span>
            <input name="label" maxlength="40" placeholder="Naam, bijv. tablet" aria-label="Naam van dit apparaat"><button class="btn" type="submit">Koppelen</button></form>`}
      <ul class="p-devices">${P.devices.map((/** @type {any} */ d) => `<li><span class="grow"><b>${esc(d.label || 'Apparaat')}</b>
        <small>gekoppeld ${dateNl(d.created_at)}${d.last_seen_at ? ' · laatst gezien ' + dateNl(d.last_seen_at) : ''}${d.id === localStorage.getItem('stampy-device-id') ? ' · dit apparaat' : ''}</small></span>
        <button class="btn" type="button" data-revoke="${d.id}">Ontkoppelen</button></li>`).join('')}</ul>
    </section>

    <div class="sechead"><h2 class="sec-t">Zo werkt de AI</h2></div>
    <section class="p-card p-about">
      <p><b>Oefenen tot het lukt.</b> Antwoordt je kind bij een onderdeel vaker fout dan goed, dan maakt Claude (een AI van Anthropic) nieuwe oefenvragen die precies die fout aanpakken. Snapt je kind het daarna nog niet, dan volgt een nieuwe ronde met een andere aanpak.</p>
      <p><b>Brons, zilver, goud, pro.</b> Beheerst je kind een onderdeel (goed op minstens twee verschillende dagen), dan haalt het brons en maakt de AI een uitdaging op het volgende niveau. Zo blijft je kind oefenen tot het een pro is.</p>
      <p><b>Hints.</b> Zit je kind vast, dan kan het om een hint vragen: eerst een duwtje, dan een grotere hint, nooit het antwoord. Een antwoord met een hint telt niet mee voor een medaille.</p>
      <p><b>Uitleggen.</b> Bij een uitlegvraag schrijft je kind een paar zinnen en kijkt de AI die vriendelijk na. Dat is de enige plek waar tekst van je kind naar de AI gaat: ingekort, zonder e-mailadressen, telefoonnummers of links. Je leest alles hieronder terug bij je kind.</p>
      <p><b>Weekrapport.</b> Eén keer per week schrijft de AI hoe het gaat, met een tip voor thuis. Het leerprofiel dat daarbij hoort, gebruikt de AI om de oefenstof op je kind af te stemmen.</p>
      <p>Alles wat de AI maakt, kijkt een tweede AI-ronde na. Toch kan er een fout in staan: met <b>Weghalen</b> verdwijnt een vraag meteen bij je kind. Naar de AI gaan nooit een naam of andere persoonlijke gegevens.</p>
    </section>

    <div class="sechead"><h2 class="sec-t">Privacy</h2></div>
    <section class="p-card">
      <div class="p-row"><span class="grow"><b>Alles downloaden</b><br><small>Alle gegevens van jou en je kinderen, als bestand.</small></span><button class="btn" type="button" id="pExport">Downloaden</button></div>
      <form class="p-row p-del" id="pDelete"><span class="grow"><b>Account wissen</b><br><small>Wist je account, je kinderen en alle antwoorden en oefenstof. Typ WISSEN.</small></span>
        <input name="confirm" aria-label="Typ WISSEN" autocomplete="off"><button class="btn danger" type="submit">Wissen</button></form>
    </section>
  </div>`;

  bindDashboard(el);
}

/** @param {any} c */
function childCard(c) {
  const skills = P.skills.filter((/** @type {any} */ s) => s.child_id === c.id);
  const attempts = P.attempts.filter((/** @type {any} */ a) => a.child_id === c.id);
  const sets = P.sets.filter((/** @type {any} */ s) => s.child_id === c.id);
  const week = Date.now() - 7 * 86_400_000;
  const recent = attempts.filter((/** @type {any} */ a) => Date.parse(a.answered_at) > week);
  const good = recent.filter((/** @type {any} */ a) => a.outcome === 'right').length;
  const hard = skills.filter((/** @type {any} */ s) => s.status === 'moeilijk');
  const key = 'c-' + c.id;
  const lookup = itemLookup();

  const bySubject = new Map();
  for (const s of skills) {
    const subj = (SKILLS[s.skill] && SKILLS[s.skill].subject) || 'th';
    if (!bySubject.has(subj)) bySubject.set(subj, []);
    bySubject.get(subj).push(s);
  }
  const order = { moeilijk: 0, oefenen: 1, nieuw: 2, beheerst: 3 };
  const skillHtml = [...bySubject].map(([subj, list]) => `<div class="p-subj"><h4>${esc(SUBJECTS[subj] || 'Thema')}</h4>${list
    .sort((/** @type {any} */ a, /** @type {any} */ b) => order[a.status] - order[b.status])
    .map((/** @type {any} */ s) => `<div class="p-skill"><span class="grow">${esc(skillTitle(s.skill))}
      ${s.diagnosis ? `<small class="p-diag">AI: ${esc(s.diagnosis)}</small>` : ''}</span>
      <span class="p-num">${s.correct}/${s.attempts}</span>${s.level ? `<span class="chip lv" title="Gehaald niveau">${LEVELS[s.level].icon} ${LEVELS[s.level].name}</span>` : ''}
      <span class="chip st-${s.status}">${skillLabel(s)}</span></div>`).join('')}</div>`).join('');

  const notes = P.notes.filter((/** @type {any} */ n) => n.child_id === c.id);
  const reports = notes.filter((/** @type {any} */ n) => n.kind === 'report');
  const report = reports.find((/** @type {any} */ n) => n.status === 'ready');
  const making = reports.some((/** @type {any} */ n) => n.status === 'queued' || n.status === 'working');
  const list = (/** @type {string} */ label, /** @type {string[]} */ l) => (l && l.length ? `<div><b>${label}</b><ul>${l.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '');
  const reportHtml = report
    ? `<div class="p-report"><small class="p-sub">Weekrapport van ${dateNl(report.created_at)} ${AI_BADGE}</small>
        ${String(report.lesson.report).split(/\n\n+/).map(par => `<p>${esc(par)}</p>`).join('')}
        ${report.lesson.tip ? `<p class="p-tip">Tip voor thuis: ${esc(report.lesson.tip)}</p>` : ''}
        <details><summary>Leerprofiel dat de AI gebruikt</summary><div class="p-profile">
          ${list('Sterk in', report.lesson.profile.strengths)}${list('Werkt aan', report.lesson.profile.working_on)}
          ${list('Denkfouten', report.lesson.profile.misconceptions)}${list('Volgende stappen', report.lesson.profile.next_steps)}</div></details></div>`
    : `<p class="p-sub">${making ? 'Het rapport wordt nu geschreven…' : 'Na ongeveer 15 antwoorden schrijft de AI het eerste weekrapport.'}</p>`;

  const reviews = notes.filter((/** @type {any} */ n) => n.kind === 'review' && n.status === 'done').slice(0, 10);
  const reviewHtml = reviews.map((/** @type {any} */ r) => `<li><span class="p-q">${fmt(r.lesson.question || '')}</span>
      <span>Je kind schreef: <i>${esc(r.lesson.answer || '')}</i></span>
      <span>AI: <b>${VERDICT_NL[r.lesson.verdict] || ''}</b> · ${esc(r.lesson.feedback || '')}</span>
      ${r.lesson.concern ? '<span class="p-concern">Let op: de AI zag iets persoonlijks of zorgwekkends in dit antwoord en is er niet op ingegaan. Lees het even.</span>' : ''}
      <small>${dateNl(r.created_at)}</small></li>`).join('');

  const misses = attempts.filter((/** @type {any} */ a) => a.outcome !== 'right').slice(0, 12).map((/** @type {any} */ a) => {
    const q = lookup.get(a.item_id);
    return `<li><span class="p-q">${q ? fmt(q.question) : esc(a.item_id)}</span>
      <small>${esc(skillTitle(a.skill))} · ${dateNl(a.answered_at)}</small>
      <span class="p-ans">${a.given ? `Antwoord: <b>${esc(a.given)}</b> · ` : ''}Goed: <b>${fmt(pAnswerOf(q))}</b></span></li>`;
  }).join('');

  const themeOptions = (() => {
    const areas = new Map();
    for (const t of THEMES.filter((/** @type {any} */ t) => !t.world)) {
      if (!areas.has(t.area)) areas.set(t.area, []);
      areas.get(t.area).push(t);
    }
    return [...areas].map(([area, list]) => `<optgroup label="${esc(area)}">${list.map((/** @type {any} */ t) =>
      `<option value="${t.id}">${esc(t.title)}</option>`).join('')}</optgroup>`).join('');
  })();

  return `<details class="p-card p-child" data-key="${key}"${pOpen.has(key) || P.children.length === 1 ? ' open' : ''}>
    <summary><span class="kid-av sm" aria-hidden="true">${avatarOf(c.avatar)}</span><span class="grow"><b>${esc(c.nickname)}</b>
      <small>${recent.length ? `${recent.length} antwoorden deze week · ${Math.round(good / recent.length * 100)}% goed` : 'Deze week nog niet gespeeld'}${hard.length ? ` · ${hard.length} lastig` : ''}</small></span></summary>

    <h3>Weekrapport</h3>
    ${reportHtml}
    <div class="p-row"><button class="btn" type="button" data-report="${c.id}"${making ? ' disabled' : ''}>Nieuw rapport maken</button></div>

    <h3>Waar houdt ${esc(c.nickname)} van?</h3>
    <form class="p-interests" data-interests="${c.id}">
      <input name="interests" maxlength="120" value="${esc(c.interests || '')}" placeholder="Bijv. voetbal, dinosaurussen, tekenen" aria-label="Interesses">
      <button class="btn" type="submit">Opslaan</button>
    </form>
    <p class="p-sub">De AI gebruikt dit af en toe in voorbeelden. Vul geen namen of andere persoonlijke gegevens in.</p>

    <h3>Vaardigheden</h3>
    ${skillHtml || '<p class="p-sub">Nog geen antwoorden. Zodra je kind speelt op een gekoppeld apparaat, verschijnt hier de stand.</p>'}

    ${misses ? `<h3>Laatste fouten</h3><ul class="p-misses">${misses}</ul>` : ''}

    ${reviewHtml ? `<h3>Uitleg die de AI nakeek</h3><ul class="p-reviews">${reviewHtml}</ul>` : ''}

    <h3>Oefenstof van de AI</h3>
    ${sets.length ? `<div class="p-sets">${sets.slice(0, 15).map(setCard).join('')}</div>` : '<p class="p-sub">Nog niets gemaakt.</p>'}

    <h3>Themaweek</h3>
    <form class="p-row p-week" data-week-form="${c.id}">
      <select name="theme" aria-label="Kies een thema">${themeOptions}</select><button class="btn" type="submit">Maak deze week</button>
    </form>
    <label class="p-check"><input type="checkbox" data-auto="${c.id}"${c.auto_weeks ? ' checked' : ''}><span>Na een afgeronde themaweek maakt de AI vanzelf de volgende.</span></label>

    <h3>Plaatjescode</h3>
    <div class="p-pin" data-pin-child="${c.id}">
      <p class="p-sub">${c.has_pin ? 'Er is een plaatjescode ingesteld.' : 'Geen code: iedereen op een gekoppeld apparaat kan deze naam kiezen.'} Kies 3 tot 6 plaatjes:</p>
      <div class="pin-pad sm">${PIN_PICS.map((p, i) => `<button type="button" class="pin-key" data-pk="${i}" aria-label="Plaatje ${i + 1}">${p}</button>`).join('')}</div>
      <div class="p-row"><span class="pin-dots" data-pin-dots></span><button class="btn" type="button" data-pin-save disabled>Code opslaan</button>
      ${c.has_pin ? '<button class="btn" type="button" data-pin-remove>Code weghalen</button>' : ''}</div>
    </div>

    <div class="p-row p-end"><button class="btn danger" type="button" data-del-child="${c.id}">${esc(c.nickname)} verwijderen</button></div>
  </details>`;
}

/** @param {any} s */
function setCard(s) {
  const flagged = new Set(P.flags.filter((/** @type {any} */ f) => f.set_id === s.id).map((/** @type {any} */ f) => f.item_id));
  const key = 's-' + s.id;
  const title = s.kind === 'week' ? `Themaweek: ${skillTitle('th.' + s.theme)}`
    : s.kind === 'challenge' ? `Uitdaging ${LEVELS[s.level || 2].name.toLowerCase()}: ${skillTitle(s.skill)}`
    : `Oefenronde ${s.round}: ${skillTitle(s.skill)}${s.level > 1 ? ` (${LEVELS[s.level].name.toLowerCase()})` : ''}`;
  const status = s.status === 'queued' && s.error === 'budget' ? 'Wacht op budget' : SET_STATUS[s.status];
  const item = (/** @type {any} */ it) => `<li class="${flagged.has(it.id) ? 'flagged' : ''}">
    <span class="p-q">${fmt(it.question)}</span>
    <span class="p-ans">Goed: <b>${fmt(pAnswerOf(it))}</b>${it.type === 'choice' ? ` · fout: ${it.wrong.map(fmt).join(', ')}` : ''}</span>
    <small>${fmt(it.simple || '')}</small>
    ${it.hints && it.hints.length ? `<small>Hints: ${it.hints.map(fmt).join(' · ')}</small>` : ''}
    ${flagged.has(it.id)
      ? `<button class="p-link" type="button" data-unflag="${s.id}|${it.id}">Weggehaald · terugzetten</button>`
      : `<button class="p-link" type="button" data-flag="${s.id}|${it.id}">Weghalen</button>`}</li>`;
  const days = s.kind === 'week' && s.lesson && s.lesson.days
    ? s.lesson.days.map((/** @type {any} */ d) => `<details class="p-day"><summary>Dag ${d.day}: ${esc(d.title)}</summary>
        <p>${fmt(d.intro)}</p>${d.sections.map((/** @type {any} */ x) => `<p><b>${esc(x.heading)}</b> ${fmt(x.text)}</p>`).join('')}
        ${d.funfact ? `<p><i>${fmt(d.funfact)}</i></p>` : ''}<ul class="p-items">${d.items.map(item).join('')}</ul></details>`).join('')
    : '';
  return `<details class="p-set" data-key="${key}"${pOpen.has(key) ? ' open' : ''}>
    <summary><span class="grow"><b>${esc(title)}</b><small>${dateNl(s.created_at)} · ${euro(s.cost_eur)}${s.dropped ? ` · ${s.dropped} afgekeurd door de nakijker` : ''}</small></span>
      <span class="chip set-${s.status}">${esc(status)}</span></summary>
    ${s.diagnosis ? `<p class="p-diag">AI: ${esc(s.diagnosis)}</p>` : ''}
    ${s.status === 'failed' ? `<p class="p-warn">${esc(s.error || 'Mislukt')} <button class="p-link" type="button" data-retry="${s.id}">Opnieuw proberen</button></p>` : ''}
    ${days || (s.items.length ? `<ul class="p-items">${s.items.map(item).join('')}</ul>` : '')}
  </details>`;
}

/** @param {HTMLElement} el */
function bindDashboard(el) {
  el.querySelectorAll('details[data-key]').forEach(d => d.addEventListener('toggle', () => {
    const k = /** @type {string} */ (/** @type {HTMLElement} */ (d).dataset.key);
    if (/** @type {HTMLDetailsElement} */ (d).open) pOpen.add(k); else pOpen.delete(k);
  }));

  $('#pLogout').addEventListener('click', async () => { await sb.auth.signOut(); P = null; renderParentAuth(); });

  const add = document.getElementById('pAddChild');
  if (add) add.addEventListener('submit', async e => {
    e.preventDefault();
    const f = new FormData(/** @type {HTMLFormElement} */ (add));
    const { error } = await sb.from('children').insert({ parent_id: P.parent.id, nickname: String(f.get('nickname')).trim(), avatar: String(f.get('avatar')) }).select('id');
    if (error) return pFail(new Error(/zes/.test(error.message) ? 'Hooguit zes kinderen.' : 'Toevoegen lukte niet.'));
    refreshParent();
  });

  const link = document.getElementById('pLinkDev');
  if (link) link.addEventListener('submit', async e => {
    e.preventDefault();
    try {
      const label = String(new FormData(/** @type {HTMLFormElement} */ (link)).get('label') || '');
      const r = await ouderCall('link-device', { label });
      setDeviceToken(r.token);
      localStorage.setItem('stampy-device-id', r.device);
      toast('Gekoppeld! Je kinderen kunnen nu hun naam kiezen.');
      refreshParent();
    } catch (err) { pFail(err); }
  });

  el.querySelectorAll('[data-revoke]').forEach(b => b.addEventListener('click', async () => {
    const id = /** @type {HTMLElement} */ (b).dataset.revoke;
    const ok = await confirmDialog({ title: 'Apparaat ontkoppelen?', text: 'Op dit apparaat kunnen je kinderen dan niet meer inloggen.', ok: 'Ontkoppelen', cancel: 'Annuleren', danger: true });
    if (!ok) return;
    const { error } = await sb.from('devices').update({ revoked_at: new Date().toISOString() }).eq('id', id).select('id');
    if (error) return pFail(new Error('Ontkoppelen lukte niet.'));
    if (id === localStorage.getItem('stampy-device-id')) { setDeviceToken(''); localStorage.removeItem('stampy-device-id'); }
    refreshParent();
  }));

  el.querySelectorAll('[data-flag]').forEach(b => b.addEventListener('click', async () => {
    const [setId, itemId] = String(/** @type {HTMLElement} */ (b).dataset.flag).split('|');
    const { error } = await sb.from('ai_flags').insert({ set_id: setId, item_id: itemId, parent_id: P.parent.id, reason: 'Weggehaald door ouder' });
    if (error) return pFail(new Error('Weghalen lukte niet.'));
    toast('Weggehaald. Je kind krijgt deze vraag niet meer.');
    refreshParent();
  }));
  el.querySelectorAll('[data-unflag]').forEach(b => b.addEventListener('click', async () => {
    const [setId, itemId] = String(/** @type {HTMLElement} */ (b).dataset.unflag).split('|');
    const { error } = await sb.from('ai_flags').delete().eq('set_id', setId).eq('item_id', itemId);
    if (error) return pFail(new Error('Terugzetten lukte niet.'));
    refreshParent();
  }));

  el.querySelectorAll('[data-retry]').forEach(b => b.addEventListener('click', async () => {
    try { await ouderCall('retry-set', { set: /** @type {HTMLElement} */ (b).dataset.retry }); toast('Wordt opnieuw gemaakt.'); refreshParent(); } catch (err) { pFail(err); }
  }));

  el.querySelectorAll('[data-week-form]').forEach(form => form.addEventListener('submit', async e => {
    e.preventDefault();
    const child = /** @type {HTMLElement} */ (form).dataset.weekForm;
    const theme = String(new FormData(/** @type {HTMLFormElement} */ (form)).get('theme'));
    try { await ouderCall('start-week', { child, theme }); toast('De themaweek wordt gemaakt. Dat kan een paar minuten tot een uur duren.'); refreshParent(); } catch (err) { pFail(err); }
  }));

  el.querySelectorAll('[data-report]').forEach(b => b.addEventListener('click', async () => {
    try { await ouderCall('new-report', { child: /** @type {HTMLElement} */ (b).dataset.report }); toast('Het rapport wordt geschreven. Kijk over een minuutje nog eens.'); refreshParent(); } catch (err) { pFail(err); }
  }));

  el.querySelectorAll('[data-interests]').forEach(form => form.addEventListener('submit', async e => {
    e.preventDefault();
    const interests = String(new FormData(/** @type {HTMLFormElement} */ (form)).get('interests') || '').trim().slice(0, 120);
    const { error } = await sb.from('children').update({ interests }).eq('id', /** @type {HTMLElement} */ (form).dataset.interests).select('id');
    if (error) return pFail(new Error('Opslaan lukte niet.'));
    toast('Opgeslagen. De AI houdt er voortaan rekening mee.');
  }));

  el.querySelectorAll('[data-auto]').forEach(box => box.addEventListener('change', async () => {
    const input = /** @type {HTMLInputElement} */ (box);
    const { error } = await sb.from('children').update({ auto_weeks: input.checked }).eq('id', input.dataset.auto).select('id');
    if (error) pFail(new Error('Opslaan lukte niet.'));
  }));

  el.querySelectorAll('[data-pin-child]').forEach(host => {
    const child = /** @type {HTMLElement} */ (host).dataset.pinChild;
    /** @type {number[]} */
    const code = [];
    const dots = /** @type {HTMLElement} */ (host.querySelector('[data-pin-dots]'));
    const save = /** @type {HTMLButtonElement} */ (host.querySelector('[data-pin-save]'));
    const paint = () => { dots.textContent = code.map(i => PIN_PICS[i]).join(' '); save.disabled = code.length < 3; };
    host.querySelectorAll('[data-pk]').forEach(k => k.addEventListener('click', () => {
      if (code.length >= 6) code.length = 0;
      code.push(Number(/** @type {HTMLElement} */ (k).dataset.pk));
      paint();
    }));
    save.addEventListener('click', async () => {
      try { await ouderCall('set-pin', { child, pin: code.join('-') }); toast(`Code opgeslagen: ${dots.textContent}. Vertel hem aan je kind.`); refreshParent(); } catch (err) { pFail(err); }
    });
    const rm = host.querySelector('[data-pin-remove]');
    if (rm) rm.addEventListener('click', async () => {
      try { await ouderCall('set-pin', { child, pin: null }); refreshParent(); } catch (err) { pFail(err); }
    });
  });

  el.querySelectorAll('[data-del-child]').forEach(b => b.addEventListener('click', async () => {
    const id = /** @type {HTMLElement} */ (b).dataset.delChild;
    const c = P.children.find((/** @type {any} */ x) => x.id === id);
    const ok = await confirmDialog({ title: `${c.nickname} verwijderen?`, text: 'Alle antwoorden en oefenstof van dit kind worden gewist. Dit kun je niet terugdraaien.', ok: 'Verwijderen', cancel: 'Annuleren', danger: true });
    if (!ok) return;
    const { error } = await sb.from('children').delete().eq('id', id);
    if (error) return pFail(new Error('Verwijderen lukte niet.'));
    refreshParent();
  }));

  $('#pExport').addEventListener('click', async () => {
    try {
      const data = await ouderCall('export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `stampy-gegevens-${dayKey()}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (err) { pFail(err); }
  });

  $('#pDelete').addEventListener('submit', async e => {
    e.preventDefault();
    const typed = String(new FormData(/** @type {HTMLFormElement} */ ($('#pDelete'))).get('confirm')).trim();
    if (typed !== 'WISSEN') return toast('Typ WISSEN om te bevestigen.');
    const ok = await confirmDialog({ title: 'Alles wissen?', text: 'Je account, je kinderen en al hun antwoorden en oefenstof worden gewist. Dit kun je niet terugdraaien.', ok: 'Alles wissen', cancel: 'Annuleren', danger: true });
    if (!ok) return;
    try {
      await ouderCall('delete-account', { confirm: 'WISSEN' });
      await sb.auth.signOut();
      setDeviceToken('');
      P = null;
      renderParentAuth('login', 'Je account en alle gegevens zijn gewist.');
    } catch (err) { pFail(err); }
  });
}
