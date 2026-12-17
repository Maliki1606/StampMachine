/* Databaseclient met de service-rol. Alleen op de server; de sleutel komt uit de omgeving van Supabase. */
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.120.1';
import { HttpError } from './http.ts';

function serviceKey(): string {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  // Nieuwere projecten geven de geheime sleutels als JSON-object.
  const keys = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (keys) {
    const parsed = JSON.parse(keys) as Record<string, string>;
    const first = parsed.default ?? Object.values(parsed)[0];
    if (first) return first;
  }
  throw new Error('Geen service-sleutel in de omgeving');
}

let cached: SupabaseClient | null = null;

export function admin(): SupabaseClient {
  if (!cached) {
    cached = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return cached;
}

/** De ingelogde ouder bij dit verzoek, op basis van het meegestuurde Supabase-token. */
export async function parentFrom(req: Request): Promise<string> {
  const auth = req.headers.get('authorization') || '';
  const jwt = auth.replace(/^Bearer\s+/i, '');
  if (!jwt) throw new HttpError(401, 'Niet ingelogd');
  const { data, error } = await admin().auth.getUser(jwt);
  if (error || !data.user) throw new HttpError(401, 'Niet ingelogd');
  const { data: parent } = await admin().from('parents').select('id').eq('id', data.user.id).maybeSingle();
  if (!parent) throw new HttpError(403, 'Rond eerst je ouderprofiel af');
  return data.user.id;
}

/** Gooit een nette fout als Supabase een fout teruggeeft. */
export function must<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
}
