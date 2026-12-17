/* ---------- verbinding met de server (Supabase) ----------
   Leeg = de app werkt zoals altijd, helemaal zonder server: geen ouderdeel en geen AI-oefenstof.
   Vul hier de Project URL en de publishable (of anon) key van je Supabase-project in.
   Die sleutel is openbaar en mag in de website staan: wat je ermee mag, regelt de database zelf.
   De Anthropic-sleutel staat hier NOOIT: die staat alleen in de geheimen van Supabase. */

const CLOUD = {
  url: '',
  anonKey: '',
};

// Alleen om lokaal te testen: localStorage 'stampy-cloud-dev' = {"url": "...", "anonKey": "..."}.
try {
  const dev = JSON.parse(localStorage.getItem('stampy-cloud-dev') || 'null');
  if (dev && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(dev.url) && /^(127\.0\.0\.1|localhost)$/.test(location.hostname)) {
    Object.assign(CLOUD, dev);
  }
} catch (e) { /* negeren */ }

/** Staat de server aan? */
const cloudOn = () => !!(CLOUD.url && CLOUD.anonKey);
