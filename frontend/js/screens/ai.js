/* ---------- AI-oefenstof voor het kind ----------
   Drie soorten, allemaal gemaakt door Claude en nagekeken door een tweede Claude-ronde:
   - extra oefening voor een vaardigheid waar het kind moeite mee heeft (verschijnt vanzelf);
   - uitdagingen: beheerst het kind een niveau, dan komt het volgende (zilver, goud, pro);
   - themaweken: vijf dagen met een korte les om te lezen en oefenvragen.
   Alles krijgt het label "Gemaakt door AI". Een ouder kan elk item zien en weghalen. */

const AI_BADGE = '<span class="ai-badge" title="Gemaakt door AI (Claude) en nagekeken door een tweede AI-ronde. Je ouder kan alles zien.">Gemaakt door AI</span>';
const WEEK_ARCHIVE_MAX = 20;

/** Titel van een vaardigheid of thema. @param {string | null} id */
function skillTitle(id) {
  if (!id) return 'Oefening';
  if (typeof SKILLS !== 'undefined' && SKILLS[id]) return SKILLS[id].title;
  const m = /^th\.(.+)$/.exec(id);
  const t = m && typeof THEMES !== 'undefined' ? THEMES.find(x => x.id === m[1]) : null;
  return t ? t.title : id;
}

/** Themaweken blijven op dit apparaat bewaard, ook als ze af zijn: dan kun je de lessen teruglezen. */
function weekArchive() {
  try { return JSON.parse(localStorage.getItem(cloudKey('weeks')) || '{}'); } catch (e) { return {}; }
}
function archiveWeeks() {
  const arch = weekArchive();
  for (const s of cloudCache().sets) if (s.kind === 'week' && s.lesson) arch[s.id] = s;
  const keep = Object.values(arch).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, WEEK_ARCHIVE_MAX);
  try { localStorage.setItem(cloudKey('weeks'), JSON.stringify(Object.fromEntries(keep.map(s => [s.id, s])))); } catch (e) { /* vol */ }
}

/** @param {string} id @returns {AiSet | undefined} */
const findAiSet = id => cloudCache().sets.find(s => s.id === id) || weekArchive()[id];

/** Het AI-blok bovenaan Oefenen. Leeg als het apparaat niet gekoppeld is. */
function aiSection() {
  if (!kidActive()) return '';
  const c = cloudCache();
  const practice = c.sets.filter(s => (s.kind === 'practice' || s.kind === 'challenge') && s.items.length);
  const weeks = c.sets.filter(s => s.kind === 'week' && s.lesson);
  const older = Object.values(weekArchive()).filter(s => !weeks.some(w => w.id === s.id));
  const cards = [
    ...weeks.map(s => {
      const done = weekDaysDone(s.id).length;
      const total = /** @type {AiWeek} */ (s.lesson).days.length;
      return `<a class="ai-card week" href="#/week/${s.id}">
        <span class="ai-ic" aria-hidden="true">📜</span>
        <span class="grow"><b>Themaweek: ${esc(/** @type {AiWeek} */ (s.lesson).title)}</b>
        <small>${done ? `Dag ${Math.min(done + 1, total)} van ${total}` : `${total} dagen met een les en vragen`}</small></span>${AI_BADGE}</a>`;
    }),
    ...practice.map(s => {
      const lv = s.kind === 'challenge' ? LEVELS[s.level || 2] : null;
      return lv
        ? `<button class="ai-card challenge" type="button" data-ai-set="${s.id}">
        <span class="ai-ic" aria-hidden="true">${lv.icon}</span>
        <span class="grow"><b>Uitdaging ${lv.name.toLowerCase()}: ${esc(skillTitle(s.skill))}</b>
        <small>${s.items.length} moeilijkere vragen. Haal je ${lv.name.toLowerCase()}?</small></span>${AI_BADGE}</button>`
        : `<button class="ai-card" type="button" data-ai-set="${s.id}">
        <span class="ai-ic" aria-hidden="true">🎯</span>
        <span class="grow"><b>Extra oefening: ${esc(skillTitle(s.skill))}</b>
        <small>${s.items.length} vragen, speciaal voor jou${s.round > 1 ? ` · ronde ${s.round}` : ''}</small></span>${AI_BADGE}</button>`;
    }),
  ];
  const medals = c.skills.filter(s => (s.level || 0) >= 1).sort((a, b) => (b.level || 0) - (a.level || 0));
  const medalHtml = medals.length
    ? `<details class="ai-old ai-medals"><summary>Jouw medailles (${medals.length})</summary><ul>${medals.map(s =>
        `<li><span aria-hidden="true">${LEVELS[s.level].icon}</span> <b>${LEVELS[s.level].name}</b> · ${esc(skillTitle(s.skill))}</li>`).join('')}</ul>
        <small>Brons haal je met de lessen, zilver, goud en pro met de uitdagingen van Stampy.</small></details>` : '';
  const waiting = c.waiting && !c.paused
    ? '<p class="ai-wait"><span class="ai-dots" aria-hidden="true"><i></i><i></i><i></i></span>Stampy maakt nieuwe oefenstof voor je…</p>' : '';
  const archive = older.length
    ? `<details class="ai-old"><summary>Eerdere themaweken (${older.length})</summary>${older.map(s =>
        `<a href="#/week/${s.id}">${esc(/** @type {AiWeek} */ (s.lesson).title)}</a>`).join('')}</details>` : '';
  if (!cards.length && !waiting && !archive && !medalHtml) return '';
  return `<div class="sechead"><h2 class="sec-t">Speciaal voor jou</h2></div><div class="ai-list">${cards.join('')}</div>${waiting}${medalHtml}${archive}`;
}

/** Na een AI-ronde: oefening afmelden, of de dag van de themaweek afvinken. @param {AiRound} ai */
function aiRoundDone(ai) {
  if (ai.day && ai.days) markWeekDay(ai.setId, ai.day, ai.days);
  else markSetDone(ai.setId);
}

/** @param {string} id */
function startAiSet(id) {
  const s = findAiSet(id);
  if (!s || !s.items.length) return;
  const lv = s.kind === 'challenge' ? LEVELS[s.level || 2] : null;
  startGame('ai', 0, shuffle(s.items.slice()), { setId: s.id, title: `${lv ? `Uitdaging ${lv.name.toLowerCase()}` : 'Extra oefening'} · ${skillTitle(s.skill)}` });
}

/* ---------- themaweek ---------- */

/** @param {string} id @param {number} [day] */
function openWeek(id, day) {
  const el = $('#week');
  const s = findAiSet(id);
  if (!s || !s.lesson) {
    el.innerHTML = `<div class="ai-page"><h1>Themaweek</h1><p>Deze themaweek is niet (meer) op dit apparaat.</p><a class="cta blue" href="#/oefenen">Naar Oefenen</a></div>`;
    showScreen('week');
    return;
  }
  const w = /** @type {AiWeek} */ (s.lesson);
  const done = weekDaysDone(id);
  const d = day ? w.days.find(x => x.day === day) : null;

  if (!d) {
    el.innerHTML = `<div class="ai-page">
      <div class="topbar"><a class="rbtn" href="#/oefenen" aria-label="Terug">${BACK_ICON}</a><div class="grow"><h1>${esc(w.title)}</h1></div></div>
      <p class="ai-sum">${esc(w.summary || '')} ${AI_BADGE}</p>
      <ol class="ai-days">${w.days.map(x => `<li><a class="ai-day${done.includes(x.day) ? ' done' : ''}" href="#/week/${id}/${x.day}">
        <span class="ai-daynum">${done.includes(x.day) ? '✓' : x.day}</span>
        <span class="grow"><b>Dag ${x.day}: ${esc(x.title)}</b><small>${esc(x.topic)} · ${x.items.length} vragen</small></span></a></li>`).join('')}</ol>
    </div>`;
    showScreen('week');
    return;
  }

  el.innerHTML = `<article class="ai-page ai-lesson">
    <div class="topbar"><a class="rbtn" href="#/week/${id}" aria-label="Terug naar de week">${BACK_ICON}</a>
      <div class="grow"><small class="ai-kicker">${esc(w.title)} · dag ${d.day}</small><h1>${esc(d.title)}</h1></div></div>
    <p class="ai-intro">${fmt(d.intro)}</p>
    ${d.sections.map(sec => `<section><h2>${esc(sec.heading)}</h2><p>${fmt(sec.text)}</p></section>`).join('')}
    ${d.funfact ? `<aside class="ai-fact"><b>Wist je dat?</b> ${fmt(d.funfact)}</aside>` : ''}
    <p class="ai-note">${AI_BADGE} Deze les is gemaakt door AI. Klopt er iets niet? Zeg het tegen je ouder.</p>
    <button class="cta" type="button" id="weekPlay">Oefen dag ${d.day} (${d.items.length} vragen)</button>
  </article>`;
  $('#weekPlay').addEventListener('click', () =>
    startGame('ai', 0, shuffle(d.items.slice()), { setId: id, title: `${w.title} · dag ${d.day}`, day: d.day, days: w.days.length }));
  showScreen('week');
}

const BACK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H6M11 6l-6 6 6 6" stroke="#fff" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** Nieuwe gegevens van de server: AI-blok op Oefenen bijwerken als dat open staat. */
function onCloudUpdate() {
  archiveWeeks();
  const host = document.getElementById('hubAi');
  if (host && !$('#oefenen').hidden) host.innerHTML = aiSection();
}

document.addEventListener('click', e => {
  const btn = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('[data-ai-set]'));
  if (btn) startAiSet(/** @type {string} */ (btn.dataset.aiSet));
});
