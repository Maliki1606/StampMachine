/* Antwoorden en CORS voor de serverfuncties. Alleen de eigen website mag de functies aanroepen. */

const ORIGINS = (Deno.env.get('ALLOWED_ORIGINS') || 'http://127.0.0.1:8765')
  .split(',').map(s => s.trim()).filter(Boolean);

export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') || '';
  return {
    'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-device-token',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** Leest de JSON-body met een maximale grootte. */
export async function readBody(req: Request, maxBytes = 64_000): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, 'Te veel gegevens in één keer');
  try {
    const body = JSON.parse(text || '{}');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new HttpError(400, 'Ongeldige JSON');
  }
}

/** Gemeenschappelijke afhandeling: OPTIONS, alleen POST, fouten netjes terug zonder interne details. */
export function serve(handler: (req: Request, body: Record<string, unknown>) => Promise<unknown>) {
  Deno.serve(async req => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) });
    if (req.method !== 'POST') return json(req, { error: 'Alleen POST' }, 405);
    try {
      const body = await readBody(req);
      return json(req, await handler(req, body));
    } catch (err) {
      if (err instanceof HttpError) return json(req, { error: err.message }, err.status);
      console.error(err);
      return json(req, { error: 'Er ging iets mis op de server' }, 500);
    }
  });
}

/** Laat werk doorlopen nadat het antwoord al is verstuurd (Supabase Edge Runtime). */
export function background(p: Promise<unknown>): void {
  const rt = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
  const safe = p.catch(err => console.error('achtergrondtaak mislukt', err));
  if (rt) rt.waitUntil(safe);
}
