/* Apparaat-tokens, kind-sessies en plaatjescodes. Alleen Web Crypto, zodat het in Deno (Supabase) en in Node (tests) werkt.

   - Een apparaat-token koppelt een tablet aan een gezin. De server bewaart alleen de SHA-256-hash.
   - Een kind-sessie zegt: dit apparaat speelt nu als dit kind. Hij is met HMAC ondertekend en verloopt na 12 uur.
   - Een plaatjescode (optioneel) houdt broers en zussen uit elkaars profiel. Opgeslagen met PBKDF2 en een zout. */

const enc = new TextEncoder();

export function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, c => c.charCodeAt(0));
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

/** Nieuw apparaat-token: 32 willekeurige bytes. */
export function newDeviceToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

/** Vergelijkt twee teksten in constante tijd. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error('KID_SESSION_SECRET moet minstens 32 tekens zijn');
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

export interface KidSession { device: string; child: string; exp: number }

export const KID_SESSION_MS = 12 * 60 * 60 * 1000;

export async function signKidSession(s: KidSession, secret: string): Promise<string> {
  const body = base64url(enc.encode(JSON.stringify(s)));
  const sig = base64url(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body))));
  return `${body}.${sig}`;
}

/** Geeft de sessie terug als de handtekening klopt en hij niet verlopen is, anders null. */
export async function verifyKidSession(token: string, secret: string, now = Date.now()): Promise<KidSession | null> {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const expected = base64url(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body))));
  if (!safeEqual(sig, expected)) return null;
  let s: KidSession;
  try { s = JSON.parse(new TextDecoder().decode(fromBase64url(body))); } catch { return null; }
  if (typeof s.device !== 'string' || typeof s.child !== 'string' || typeof s.exp !== 'number') return null;
  return s.exp > now ? s : null;
}

/** Een plaatjescode is een rijtje van 3 tot 6 plaatjes-nummers (0-8), bijvoorbeeld "1-5-2". */
export function validPin(pin: string): boolean {
  return /^[0-8](?:-[0-8]){2,5}$/.test(pin);
}

export async function hashPin(pin: string, salt?: string): Promise<string> {
  const s = salt ?? base64url(crypto.getRandomValues(new Uint8Array(16)));
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(s), iterations: 100_000 }, key, 256);
  return `${s}$${base64url(new Uint8Array(bits))}`;
}

export async function checkPin(pin: string, stored: string): Promise<boolean> {
  const [salt] = stored.split('$');
  if (!salt) return false;
  return safeEqual(await hashPin(pin, salt), stored);
}
