/* Kosten van AI-aanroepen en het maandbudget. Pure functies.

   Prijzen in dollars per miljoen tokens (Claude Opus 5.5, eerste partij). Anthropic rekent in dollars;
   het budget staat in euro's. EUR_PER_USD staat standaard op 1, zodat het budget eerder op is dan nodig,
   nooit later. */

export interface Price { input: number; output: number; cacheWrite: number; cacheRead: number }

export const PRICES: Record<string, Price> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  // Modellen waar de server-side fallback naartoe kan gaan bij een weigering; duurder per token.
  'claude-opus-5': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  'claude-opus-4-8': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
};

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export function priceOf(model: string): Price {
  const p = PRICES[model];
  if (!p) throw new Error(`Geen prijs bekend voor model ${model}`);
  return p;
}

/** Werkelijke kosten van één antwoord, in dollars. */
export function costUsd(model: string, u: Usage): number {
  const p = priceOf(model);
  return (
    u.input_tokens * p.input +
    u.output_tokens * p.output +
    (u.cache_creation_input_tokens ?? 0) * p.cacheWrite +
    (u.cache_read_input_tokens ?? 0) * p.cacheRead
  ) / 1_000_000;
}

/** Hoogst mogelijke kosten van een aanroep, voor de budgetcontrole vooraf. */
export function maxCostUsd(model: string, inputTokens: number, maxTokens: number): number {
  const p = priceOf(model);
  return (inputTokens * p.cacheWrite + maxTokens * p.output) / 1_000_000;
}

/**
 * Mag een aanroep nog? Ja als wat al is uitgegeven, plus wat nu bezig is, plus het ergste geval
 * van deze aanroep, binnen het maandbudget blijft.
 */
export function withinBudget(spentEur: number, reservedEur: number, nextMaxEur: number, budgetEur: number): boolean {
  return spentEur + reservedEur + nextMaxEur <= budgetEur;
}

/** Begin van de huidige maand (UTC), als ISO-tekst, voor de query op uitgaven. */
export function monthStart(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}
