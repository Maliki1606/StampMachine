/* Wat de coach, de nakijker en de rapportschrijver teruggeven, controleren voordat iemand het ziet.
   Pure functies en schema's, zodat de tests ze direct kunnen draaien. */
import { safeText } from './items.ts';
import type { LearnerProfile } from './prompts.ts';

const MAX_ANSWER = 600;

const str = { type: 'string' } as const;
const strList = { type: 'array', items: str } as const;
export const HINT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['hints'],
  properties: { hints: { type: 'array', items: str } },
};
export const HINT_CHECK_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['ok', 'problem'],
  properties: { ok: { type: 'boolean' }, problem: str },
};
export const REVIEW_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['verdict', 'feedback', 'points_found', 'concern'],
  properties: {
    verdict: { type: 'string', enum: ['right', 'almost', 'wrong'] },
    feedback: str,
    points_found: { type: 'array', items: str },
    concern: { type: 'boolean' },
  },
};

export const REPORT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['strengths', 'working_on', 'misconceptions', 'next_steps', 'report', 'tip'],
  properties: { strengths: strList, working_on: strList, misconceptions: strList, next_steps: strList, report: str, tip: str },
};

/** Haalt persoonlijke dingen uit de tekst van een kind voordat die naar Claude gaat. Pure functie. */
export function scrub(text: string): string {
  return String(text || '')
    .replace(/\s+/g, ' ').trim().slice(0, MAX_ANSWER)
    .replace(/\S+@\S+\.\S+/g, '[weggelaten]')
    .replace(/(https?:\/\/|www\.)\S+/gi, '[weggelaten]')
    .replace(/(?:\+|\b)(?:\d[ -]?){8,}\d\b/g, '[weggelaten]');
}

export interface Review { verdict: 'right' | 'almost' | 'wrong'; feedback: string; points_found: string[] }

/** Controleert het oordeel van de nakijker. Pure functie, zodat de tests hem kunnen draaien. */
export function cleanReview(raw: unknown, points: string[]): Review & { concern: boolean } {
  const r = (raw || {}) as Record<string, unknown>;
  const verdict = ['right', 'almost', 'wrong'].includes(String(r.verdict)) ? (r.verdict as Review['verdict']) : 'almost';
  let feedback = typeof r.feedback === 'string' ? r.feedback.replace(/\s+/g, ' ').trim() : '';
  if (!feedback || feedback.length > 500 || !safeText(feedback)) feedback = 'Vergelijk je antwoord eens met het modelantwoord hieronder.';
  const found = Array.isArray(r.points_found) ? r.points_found.filter((p): p is string => typeof p === 'string' && points.includes(p)) : [];
  return { verdict, feedback, points_found: found, concern: r.concern === true };
}

/** Controleert wat de rapportschrijver teruggaf. Pure functie. */
export function cleanReport(raw: unknown): { profile: LearnerProfile; report: string; tip: string } | null {
  const r = (raw || {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v : [])
    .filter((x): x is string => typeof x === 'string')
    .map(x => x.replace(/\s+/g, ' ').trim())
    .filter(x => x && x.length <= 200 && safeText(x))
    .slice(0, 4);
  const report = typeof r.report === 'string' ? r.report.trim().replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n') : '';
  const tip = typeof r.tip === 'string' ? r.tip.replace(/\s+/g, ' ').trim() : '';
  if (!report || report.length > 2500 || !safeText(report)) return null;
  return {
    profile: { strengths: list(r.strengths), working_on: list(r.working_on), misconceptions: list(r.misconceptions), next_steps: list(r.next_steps) },
    report,
    tip: tip.length <= 300 && safeText(tip) ? tip : '',
  };
}

