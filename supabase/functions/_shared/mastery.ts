/* Beheersing per vaardigheid. Pure functies: geen database, geen netwerk, zodat de tests ze direct kunnen draaien.

   Regels (bewust simpel en uitlegbaar aan ouders):
   - 'nieuw'    : minder dan 4 antwoorden op deze vaardigheid.
   - 'moeilijk' : van de laatste 6 antwoorden is minder dan 60% goed. Dan maakt de AI gerichte extra oefening.
   - 'beheerst' : van de laatste 5 antwoorden zijn er minstens 4 goed, verspreid over minstens 2 verschillende dagen.
                  Eén goede middag is dus nog niet genoeg: het moet blijven hangen.
   - 'oefenen'  : alles daartussen. */

export type Status = 'nieuw' | 'oefenen' | 'moeilijk' | 'beheerst';

/** Eén antwoord in het geheugen: goed of fout, en de dag (JJJJ-MM-DD). */
export interface Recent { c: boolean; d: string }

export interface SkillState {
  attempts: number;
  correct: number;
  /** De laatste antwoorden, oudste eerst, hooguit RECENT_MAX. */
  recent: Recent[];
  status: Status;
}

export const RECENT_MAX = 10;
const MIN_ATTEMPTS = 4;
const STRUGGLE_WINDOW = 6;
const STRUGGLE_BELOW = 0.6;
const MASTER_WINDOW = 5;
const MASTER_CORRECT = 4;
const MASTER_DAYS = 2;

export const emptyState = (): SkillState => ({ attempts: 0, correct: 0, recent: [], status: 'nieuw' });

/** Bepaalt de status uit het geheugen van een vaardigheid. */
export function statusOf(s: Pick<SkillState, 'attempts' | 'recent'>): Status {
  if (s.attempts < MIN_ATTEMPTS) return 'nieuw';
  const lastMaster = s.recent.slice(-MASTER_WINDOW);
  const goodDays = new Set(lastMaster.filter(r => r.c).map(r => r.d));
  if (lastMaster.length === MASTER_WINDOW && lastMaster.filter(r => r.c).length >= MASTER_CORRECT && goodDays.size >= MASTER_DAYS) {
    return 'beheerst';
  }
  const lastStruggle = s.recent.slice(-STRUGGLE_WINDOW);
  const share = lastStruggle.filter(r => r.c).length / lastStruggle.length;
  if (share < STRUGGLE_BELOW) return 'moeilijk';
  return 'oefenen';
}

/** Verwerkt nieuwe antwoorden (in volgorde) en geeft een nieuwe toestand terug. Muteert niets. */
export function applyAttempts(state: SkillState, answers: Recent[]): SkillState {
  const recent = [...state.recent, ...answers].slice(-RECENT_MAX);
  const attempts = state.attempts + answers.length;
  const correct = state.correct + answers.filter(a => a.c).length;
  return { attempts, correct, recent, status: statusOf({ attempts, recent }) };
}

/**
 * Moet er nu een nieuwe oefenronde komen? Alleen als de vaardigheid 'moeilijk' is
 * en er niet al een ronde klaarstaat of wordt gemaakt.
 */
export function needsPractice(state: SkillState, hasOpenSet: boolean): boolean {
  return state.status === 'moeilijk' && !hasOpenSet;
}
