/* Beheersing en niveaus per vaardigheid. Pure functies: geen database, geen netwerk, zodat de tests ze direct kunnen draaien.

   Status (bewust simpel en uitlegbaar aan ouders):
   - 'nieuw'    : minder dan 4 antwoorden op deze vaardigheid.
   - 'moeilijk' : van de laatste 6 antwoorden is minder dan 60% goed. Dan maakt de AI gerichte extra oefening.
   - 'beheerst' : van de laatste 5 antwoorden zijn er minstens 4 goed, verspreid over minstens 2 verschillende dagen.
                  Eén goede middag is dus nog niet genoeg: het moet blijven hangen.
   - 'oefenen'  : alles daartussen.

   Niveaus: 0 nog geen, 1 brons, 2 zilver, 3 goud, 4 pro.
   - Het kind werkt steeds aan het volgende niveau. Alleen vragen van dat niveau (of hoger) tellen mee in 'recent'.
   - Een vraag die goed is na het bekijken van een hint, telt niet als goed voor beheersing: dan was er nog hulp nodig.
   - Beheerst het kind een niveau, dan stijgt het en begint het geheugen opnieuw, op het nieuwe niveau.
     Brons haal je met het lesmateriaal; zilver, goud en pro met uitdagingen die de AI maakt. */

export type Status = 'nieuw' | 'oefenen' | 'moeilijk' | 'beheerst';

/** Eén antwoord in het geheugen: goed of fout, en de dag (JJJJ-MM-DD). */
export interface Recent { c: boolean; d: string }

/** Een nieuw antwoord, met het niveau van de vraag en het aantal bekeken hints. */
export interface Answer extends Recent { level?: number; hints?: number }

export interface SkillState {
  attempts: number;
  correct: number;
  /** De laatste antwoorden op het niveau waar het kind aan werkt, oudste eerst, hooguit RECENT_MAX. */
  recent: Recent[];
  status: Status;
  /** Hoogste gehaalde niveau, 0 tot en met 4. */
  level: number;
}

export const RECENT_MAX = 10;
export const MAX_LEVEL = 4;
export const LEVEL_NAMES = ['', 'brons', 'zilver', 'goud', 'pro'] as const;
const MIN_ATTEMPTS = 4;
const STRUGGLE_WINDOW = 6;
const STRUGGLE_BELOW = 0.6;
const MASTER_WINDOW = 5;
const MASTER_CORRECT = 4;
const MASTER_DAYS = 2;

export const emptyState = (): SkillState => ({ attempts: 0, correct: 0, recent: [], status: 'nieuw', level: 0 });

/** Het niveau waar het kind nu aan werkt. */
export const targetLevel = (level: number) => Math.min(MAX_LEVEL, Math.max(0, level) + 1);

/** Bepaalt de status uit het geheugen van een vaardigheid. */
export function statusOf(s: Pick<SkillState, 'attempts' | 'recent'>): Status {
  if (s.attempts < MIN_ATTEMPTS) return 'nieuw';
  if (!s.recent.length) return 'oefenen';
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
export function applyAttempts(state: SkillState, answers: Answer[]): SkillState {
  let { attempts, correct, level } = state;
  let recent = [...state.recent];
  let status = state.status;
  for (const a of answers) {
    attempts++;
    if (a.c) correct++;
    const target = targetLevel(level);
    // Een makkelijkere vraag dan het niveau waar het kind aan werkt, zegt niets over dat niveau.
    if ((a.level ?? 1) < target) {
      status = statusOf({ attempts, recent });
      continue;
    }
    recent = [...recent, { c: a.c && !(a.hints ?? 0), d: a.d }].slice(-RECENT_MAX);
    status = statusOf({ attempts, recent });
    if (status === 'beheerst' && level < MAX_LEVEL) {
      level = target;
      // Op pro blijft het geheugen staan: hoger kan niet, en de status 'beheerst' klopt.
      if (level < MAX_LEVEL) {
        recent = [];
        status = statusOf({ attempts, recent });
      }
    }
  }
  return { attempts, correct, recent, status, level };
}

/**
 * Moet er nu een nieuwe oefenronde komen? Alleen als de vaardigheid 'moeilijk' is
 * en er niet al een ronde klaarstaat of wordt gemaakt.
 */
export function needsPractice(state: Pick<SkillState, 'status'>, hasOpenSet: boolean): boolean {
  return state.status === 'moeilijk' && !hasOpenSet;
}

/**
 * Moet er een uitdaging op het volgende niveau komen? Zodra brons binnen is, tot en met pro,
 * zolang het kind niet vastloopt (dan eerst oefenen) en er niets openstaat.
 * Kennis over een thema (th.*) gaat via themaweken, niet via uitdagingen.
 */
export function needsChallenge(skill: string, state: Pick<SkillState, 'status' | 'level'>, hasOpenSet: boolean): boolean {
  if (skill.startsWith('th.') || hasOpenSet) return false;
  return state.level >= 1 && state.level < MAX_LEVEL && state.status !== 'moeilijk';
}
