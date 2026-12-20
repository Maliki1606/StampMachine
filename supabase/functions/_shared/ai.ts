/* Aanroepen naar Claude. Altijd JSON volgens een schema, met adaptief nadenken, streaming en de
   server-side fallback bij een weigering. De API-sleutel staat alleen in de geheimen van Supabase.

   AI_MOCK=1 zet een nep-Claude aan voor lokale tests: geen sleutel nodig, geen kosten. */
import Anthropic from 'npm:@anthropic-ai/sdk@1.22.0';
import { costUsd, maxCostUsd, PRICES, type Usage } from './cost.ts';
import { mockResponse } from './mock.ts';

export const MODEL = 'claude-opus-5-5';

export class RefusalError extends Error {}

export interface JsonCall {
  /** Naam van de opdracht, voor de nep-Claude en de logs. */
  task: 'practice' | 'challenge' | 'check' | 'week' | 'week-check' | 'hint' | 'hint-check' | 'review' | 'report';
  system: string;
  user: string;
  schema: Record<string, unknown>;
  effort: 'low' | 'medium' | 'high';
  maxTokens: number;
}

export const mockMode = () => Deno.env.get('AI_MOCK') === '1';

/** Kosten van een antwoord. Draaide er een ander model (fallback), reken dan met het duurste bekende tarief. */
export function costOf(model: string, usage: Usage): number {
  if (PRICES[model]) return costUsd(model, usage);
  return Math.max(...Object.keys(PRICES).map(m => costUsd(m, usage)));
}

/** Bovengrens van de kosten van één aanroep, voor de budgetcontrole vooraf. */
export function worstCaseUsd(c: Pick<JsonCall, 'system' | 'user' | 'maxTokens'>): number {
  const inputTokens = Math.ceil((c.system.length + c.user.length) / 3); // ruwe, ruime schatting
  return maxCostUsd(MODEL, inputTokens, c.maxTokens);
}

export async function callJson<T>(c: JsonCall): Promise<{ data: T; usd: number }> {
  if (mockMode()) return { data: mockResponse(c.task, c.user) as T, usd: 0.01 };

  const stream = anthropic().beta.messages.stream({
    model: MODEL,
    max_tokens: c.maxTokens,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    thinking: { type: 'adaptive' },
    output_config: { effort: c.effort, format: { type: 'json_schema', schema: c.schema } },
    system: [{ type: 'text', text: c.system, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: c.user }],
  });
  const msg = await stream.finalMessage();
  return { data: readJson<T>(msg), usd: costOf(msg.model, msg.usage as Usage) };
}

interface MessageLike { model: string; stop_reason: string | null; usage: unknown; content: { type: string; text?: string }[] }

/** Haalt de JSON uit een antwoord, of gooit een fout met de kosten erbij. */
export function readJson<T>(msg: MessageLike, discount = 1): T {
  const usd = costOf(msg.model, msg.usage as Usage) * discount;
  if (msg.stop_reason === 'refusal') throw Object.assign(new RefusalError('Claude wilde dit niet maken'), { usd });
  if (msg.stop_reason === 'max_tokens') throw Object.assign(new Error('Antwoord van Claude was te lang'), { usd });
  const text = msg.content.map(b => (b.type === 'text' ? b.text || '' : '')).join('');
  try {
    return JSON.parse(text) as T;
  } catch {
    throw Object.assign(new Error('Claude gaf geen geldige JSON'), { usd });
  }
}

/** Batches krijgen de helft korting, maar kennen geen fallback: een weigering laat alleen die ene dag mislukken. */
export const BATCH_DISCOUNT = 0.5;

/** De parameters van één verzoek in een batch. */
export function batchParams(c: JsonCall) {
  return {
    model: MODEL,
    max_tokens: c.maxTokens,
    thinking: { type: 'adaptive' as const },
    output_config: { effort: c.effort, format: { type: 'json_schema' as const, schema: c.schema } },
    system: [{ type: 'text' as const, text: c.system, cache_control: { type: 'ephemeral' as const } }],
    messages: [{ role: 'user' as const, content: c.user }],
  };
}

export const anthropic = () => new Anthropic();
