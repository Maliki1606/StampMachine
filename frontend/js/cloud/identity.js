/* ---------- wie speelt er? ----------
   Een ouder kan dit apparaat koppelen. Dan kiest een kind bij het starten zijn naam (en tikt eventueel
   zijn plaatjescode). Elk kind heeft op dit apparaat zijn eigen voortgang.
   Geladen vóór state.js, zodat de voortgang meteen van het goede kind is. */

const DEVICE_KEY = 'stampy-device';
const KID_KEY = 'stampy-kid';

/**
 * @typedef {{ id: string, nickname: string, avatar: string, session: string, exp: number }} Kid
 */

/** Het geheime token van dit apparaat, als een ouder het heeft gekoppeld. */
function deviceToken() {
  try { return localStorage.getItem(DEVICE_KEY) || ''; } catch (e) { return ''; }
}

/** @param {string} token  Leeg = ontkoppelen. */
function setDeviceToken(token) {
  try {
    if (token) localStorage.setItem(DEVICE_KEY, token);
    else { localStorage.removeItem(DEVICE_KEY); localStorage.removeItem(KID_KEY); }
  } catch (e) { /* negeren */ }
}

/** Het kind dat nu speelt (ook als de sessie verlopen is), of null. @returns {Kid | null} */
function currentKid() {
  try {
    const k = JSON.parse(localStorage.getItem(KID_KEY) || 'null');
    return k && typeof k.id === 'string' ? k : null;
  } catch (e) { return null; }
}

/** @param {Kid | null} kid */
function setKid(kid) {
  try {
    if (kid) localStorage.setItem(KID_KEY, JSON.stringify(kid));
    else localStorage.removeItem(KID_KEY);
  } catch (e) { /* negeren */ }
}

/** Gekoppeld apparaat met een geldige sessie van een kind. */
const kidActive = () => {
  const k = currentKid();
  return cloudOn() && !!deviceToken() && !!k && k.exp > Date.now();
};

/** Moet er eerst een kind gekozen worden? (gekoppeld apparaat, maar geen geldige sessie) */
const needsKidPick = () => cloudOn() && !!deviceToken() && !kidActive();

/** Per kind een eigen opslag; zonder gekoppeld apparaat de oude sleutel, zodat niemand voortgang verliest. @param {string} base */
function kidStoreKey(base) {
  const k = cloudOn() && deviceToken() ? currentKid() : null;
  return k ? `${base}:${k.id}` : base;
}

/** Plaatjes voor de avatar van een kind. */
const AVATARS = { robot: '🤖', draak: '🐉', kat: '🐱', vos: '🦊', uil: '🦉', panda: '🐼', raket: '🚀', ster: '⭐', vis: '🐠', leeuw: '🦁' };
/** Plaatjes voor de plaatjescode (index 0 tot en met 8). */
const PIN_PICS = ['🍎', '🐟', '⭐', '🌙', '🚀', '🌸', '🐢', '🎈', '🍦'];
const avatarOf = (/** @type {string} */ key) => AVATARS[key] || AVATARS.robot;
