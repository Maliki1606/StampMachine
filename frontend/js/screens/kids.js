/* ---------- "Wie speelt er?" ----------
   Op een apparaat dat een ouder heeft gekoppeld, kiest een kind hier zijn naam. Heeft de ouder een
   plaatjescode ingesteld, dan tikt het kind die plaatjes in de goede volgorde. Daarna 12 uur spelen. */

const KIDS_CACHE = 'stampy-kids';
/** @type {{ id: string, nickname: string, avatar: string, hasPin: boolean }[]} */
let kidList = [];

async function openKidPicker() {
  const el = $('#wie');
  try { kidList = JSON.parse(localStorage.getItem(KIDS_CACHE) || '[]'); } catch (e) { kidList = []; }
  renderKidList();
  showScreen('wie');
  if (!cloudOn() || !deviceToken()) return;
  try {
    const r = await kidCall({ action: 'profiles' });
    kidList = r.children || [];
    localStorage.setItem(KIDS_CACHE, JSON.stringify(kidList));
    if (!el.hidden) renderKidList();
  } catch (err) {
    if (/** @type {any} */ (err).status === 401) {
      setDeviceToken('');
      el.innerHTML = `<div class="ai-page kids"><h1>Niet meer gekoppeld</h1>
        <p>Dit apparaat is ontkoppeld door een ouder. Je kunt gewoon verder spelen zonder account.</p>
        <a class="cta" href="#/">Verder spelen</a> <a class="kids-parent" href="#/ouder">Ouder? Koppel opnieuw</a></div>`;
    } else if (!kidList.length) {
      el.innerHTML = `<div class="ai-page kids"><h1>Even geen verbinding</h1><p>Probeer het zo nog eens.</p>
        <button class="cta blue" type="button" id="kidsRetry">Opnieuw</button></div>`;
      $('#kidsRetry').addEventListener('click', openKidPicker);
    }
  }
}

function renderKidList() {
  const el = $('#wie');
  const now = currentKid();
  el.innerHTML = `<div class="ai-page kids">
    <h1>Wie speelt er?</h1>
    <div class="kid-grid">${kidList.map(k => `<button class="kid-tile${now && now.id === k.id ? ' current' : ''}" type="button" data-kid="${k.id}">
      <span class="kid-av" aria-hidden="true">${avatarOf(k.avatar)}</span><b>${esc(k.nickname)}</b></button>`).join('')
      || '<p>Er zijn nog geen kinderen toegevoegd. Een ouder kan dat doen in het ouderdeel.</p>'}</div>
    <a class="kids-parent" href="#/ouder">Ouder? Naar het ouderdeel</a>
  </div>`;
  el.querySelectorAll('[data-kid]').forEach(b => b.addEventListener('click', () => {
    const k = kidList.find(x => x.id === /** @type {HTMLElement} */ (b).dataset.kid);
    if (k) (k.hasPin ? renderPinPad(k) : loginKid(k, ''));
  }));
}

/** @param {{ id: string, nickname: string, avatar: string }} k */
function renderPinPad(k) {
  const el = $('#wie');
  /** @type {number[]} */
  const code = [];
  el.innerHTML = `<div class="ai-page kids">
    <div class="topbar"><button class="rbtn" type="button" id="pinBack" aria-label="Terug">${BACK_ICON}</button>
      <div class="grow"><h1><span aria-hidden="true">${avatarOf(k.avatar)}</span> ${esc(k.nickname)}</h1><p>Tik je geheime plaatjes in de goede volgorde.</p></div></div>
    <div class="pin-dots" id="pinDots" aria-live="polite"></div>
    <div class="pin-pad">${PIN_PICS.map((p, i) => `<button type="button" class="pin-key" data-pin="${i}" aria-label="Plaatje ${i + 1}">${p}</button>`).join('')}</div>
    <div class="pin-actions"><button class="btn" type="button" id="pinClear">Wissen</button><button class="cta" type="button" id="pinOk" disabled>Klaar</button></div>
    <p class="pin-err" id="pinErr" role="alert"></p>
  </div>`;
  const paint = () => {
    $('#pinDots').innerHTML = code.map(i => `<span>${PIN_PICS[i]}</span>`).join('') || '<span class="ph">…</span>';
    /** @type {HTMLButtonElement} */ ($('#pinOk')).disabled = code.length < 3;
  };
  paint();
  el.querySelectorAll('[data-pin]').forEach(b => b.addEventListener('click', () => {
    if (code.length < 6) code.push(Number(/** @type {HTMLElement} */ (b).dataset.pin));
    paint();
  }));
  $('#pinClear').addEventListener('click', () => { code.length = 0; paint(); });
  $('#pinBack').addEventListener('click', renderKidList);
  $('#pinOk').addEventListener('click', async () => {
    const ok = await loginKid(k, code.join('-'));
    if (!ok) { code.length = 0; paint(); }
  });
}

/** @param {{ id: string, nickname: string, avatar: string }} k @param {string} pin @returns {Promise<boolean>} */
async function loginKid(k, pin) {
  try {
    const r = await kidCall({ action: 'login', child: k.id, ...(pin ? { pin } : {}) });
    setKid({ id: k.id, nickname: k.nickname, avatar: k.avatar, session: r.session, exp: Date.now() + 11.5 * 3600_000 });
    // Opnieuw laden, zodat de voortgang van dit kind wordt geladen.
    location.hash = '#/';
    location.reload();
    return true;
  } catch (err) {
    const msg = /** @type {any} */ (err).status === 403 ? 'Dat zijn niet de goede plaatjes. Probeer het nog eens.' : 'Dat lukte even niet. Probeer het nog eens.';
    const box = document.getElementById('pinErr');
    if (box) box.textContent = msg; else toast(msg);
    return false;
  }
}

/** Regels voor het profiel: wie speelt er, en de weg naar het ouderdeel. */
function cloudProfileRows() {
  if (!cloudOn()) return '';
  const k = kidActive() ? currentKid() : null;
  const player = k
    ? `<div class="pf-row"><div><b>Speler</b><p><span aria-hidden="true">${avatarOf(k.avatar)}</span> ${esc(k.nickname)}</p></div>
        <a class="btn" href="#/wie">Wissel van speler</a></div>`
    : '';
  return `${player}<div class="pf-row"><div><b>Ouders</b><p>Voortgang bekijken, kinderen toevoegen en dit apparaat koppelen.</p></div>
    <a class="btn" href="#/ouder">Naar het ouderdeel</a></div>`;
}

/** Wat er over opslag in het profiel staat. */
function privacyNote() {
  if (kidActive()) {
    return 'Je voortgang staat in deze browser. Je antwoorden gaan ook naar je ouder, zodat Stampy extra oefening voor je kan maken. Er gaat geen naam naar de AI.';
  }
  return 'Je voortgang staat alleen in deze browser, niet op een server. Speel je 30 dagen niet, dan wordt hij vanzelf gewist.';
}
