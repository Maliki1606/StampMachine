/* Oefenstof van de AI: het schema dat Claude moet volgen, en de controle die er app-vragen van maakt.
   Pure functies, zodat de tests ze direct kunnen draaien.

   Claude antwoordt met een plat schema (elk veld altijd aanwezig, leeg als het niet van toepassing is).
   normalizeItem() zet dat om naar precies het formaat van de vaste vragen in content/w*.json, en gooit
   alles weg wat niet klopt: een kind krijgt nooit een half of dubbelzinnig item te zien. */

export type ItemType = 'choice' | 'truefalse' | 'type' | 'sentence';

/** Zoals Claude het teruggeeft. */
export interface RawItem {
  type: string;
  question: string;
  correct: string;
  wrong: string[];
  why_wrong: string[];
  answers: string[];
  explanation: string;
  simple: string;
  /** Twee hints die het kind kan bekijken vóór het antwoordt: eerst een duwtje, dan een grotere hint. */
  hints: string[];
  skill?: string;
}

/** Zoals de app het gebruikt (zelfde velden als de vaste vragen). */
export interface AppItem {
  id: string;
  type: ItemType;
  skill: string;
  ai: true;
  question: string;
  explanation: string;
  simple: string;
  correct?: string;
  wrong?: string[];
  why_wrong?: string[];
  answer?: boolean;
  answers?: string[];
  exact?: boolean;
  /** Uitlegvraag: het modelantwoord en de punten die een goed antwoord noemt. */
  model?: string;
  points?: string[];
  hints?: string[];
  /** Niveau van de vraag: 1 brons (lesmateriaal), 2 zilver, 3 goud, 4 pro. Zonder niveau: 1. */
  level?: number;
}

const str = { type: 'string' } as const;
const strList = { type: 'array', items: str } as const;

/** Eén item in het schema. Met skill alleen bij een themaweek, waar items verschillende vaardigheden oefenen. */
function itemSchema(withSkill: boolean) {
  const properties: Record<string, unknown> = {
    type: { type: 'string', enum: ['choice', 'truefalse', 'type', 'explain'] },
    question: str, correct: str, wrong: strList, why_wrong: strList, answers: strList, explanation: str, simple: str, hints: strList,
  };
  if (withSkill) properties.skill = str;
  return { type: 'object', additionalProperties: false, required: Object.keys(properties), properties };
}

/** Antwoord op een oefenronde voor één vaardigheid. */
export const PRACTICE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['diagnosis', 'items'],
  properties: {
    diagnosis: str,
    items: { type: 'array', items: itemSchema(false) },
  },
};

/** Antwoord van de nakijkronde: per item goed of niet, en waarom. */
export const CHECK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['results'],
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['index', 'ok', 'problem'],
        properties: { index: { type: 'integer' }, ok: { type: 'boolean' }, problem: str },
      },
    },
  },
};

const LIMITS = { question: 400, option: 120, explanation: 600, answer: 60, hint: 300, model: 600, point: 80 };
const FORBIDDEN = [/https?:\/\//i, /www\./i, /<\s*\/?\s*[a-z]/i];

const clean = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');
const cleanList = (l: unknown) => (Array.isArray(l) ? l.map(clean).filter(Boolean) : []);
const key = (s: string) => s.toLocaleLowerCase('nl').replace(/[.!?]+$/, '').trim();

export function safeText(...texts: string[]): boolean {
  return texts.every(t => !FORBIDDEN.some(re => re.test(t)));
}

/**
 * Houdt hooguit twee bruikbare hints over. Een hint die het antwoord letterlijk noemt, valt af:
 * dan is het geen hint meer maar het antwoord.
 */
export function cleanHints(raw: unknown, answers: string[]): string[] {
  const words = (t: string) => ` ${key(t).replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim()} `;
  const giveaways = answers.map(a => words(a).trim()).filter(a => a.length >= 2);
  return cleanList(raw)
    .filter(h => h.length <= LIMITS.hint && safeText(h))
    .filter(h => !giveaways.some(a => words(h).includes(` ${a} `)))
    .slice(0, 2);
}

/**
 * Maakt van een AI-item een app-item, of geeft null als het niet deugt.
 * @param id  vaste id, bijvoorbeeld "ai-<set>-3"
 * @param skill  de vaardigheid (bij een oefenronde vast; bij een themaweek uit het item, mits toegestaan)
 */
export function normalizeItem(raw: RawItem, id: string, skill: string): AppItem | null {
  const type = raw?.type as ItemType;
  const question = clean(raw?.question);
  const explanation = clean(raw?.explanation);
  const simple = clean(raw?.simple);
  const correct = clean(raw?.correct);
  if (!question || !explanation || !simple || question.length > LIMITS.question) return null;
  if (explanation.length > LIMITS.explanation || simple.length > LIMITS.explanation) return null;
  if (!safeText(question, explanation, simple, correct)) return null;
  const base = { id, skill, ai: true as const, question, explanation, simple };
  const withHints = <T extends AppItem>(item: T, answers: string[]): T => {
    const hints = cleanHints(raw.hints, answers);
    return hints.length ? { ...item, hints } : item;
  };

  if ((type as string) === 'explain') {
    // Uitlegvraag: 'correct' is het modelantwoord, 'answers' de punten die een goed antwoord noemt.
    const points = cleanList(raw.answers);
    if (!correct || correct.length > LIMITS.model || points.length < 2 || points.length > 5) return null;
    if (points.some(p => p.length > LIMITS.point) || !safeText(...points)) return null;
    return withHints({ ...base, type: 'sentence', model: correct, points }, []);
  }

  if (type === 'choice') {
    const wrong = cleanList(raw.wrong);
    if (!correct || correct.length > LIMITS.option || wrong.length < 1 || wrong.length > 3) return null;
    if (wrong.some(w => w.length > LIMITS.option) || !safeText(...wrong)) return null;
    const keys = [correct, ...wrong].map(key);
    if (new Set(keys).size !== keys.length) return null; // dubbele of gelijke opties
    const why = cleanList(raw.why_wrong);
    const item: AppItem = { ...base, type, correct, wrong };
    if (why.length === wrong.length && safeText(...why)) item.why_wrong = why;
    return withHints(item, [correct]);
  }

  if (type === 'truefalse') {
    const c = key(correct);
    if (c !== 'waar' && c !== 'niet waar') return null;
    return withHints({ ...base, type, answer: c === 'waar' }, []);
  }

  if (type === 'type') {
    const answers = [...new Set([correct, ...cleanList(raw.answers)].filter(Boolean))];
    if (!answers.length || answers.some(a => a.length > LIMITS.answer) || !safeText(...answers)) return null;
    // Bij taal, rekenen en talen is één letter vaak precies de fout (gebouwd of gebouwt), dus exact nakijken.
    // Alleen bij kennis over een thema (namen als Qin Shi Huang) mag één typfout.
    const exact = !/^(th|fil)\./.test(skill);
    return withHints({ ...base, type, answers, ...(exact ? { exact: true } : {}) }, answers);
  }

  return null;
}

/** Zet een lijst om en nummert de ids; laat ongeldige items weg en ook vragen die dubbel voorkomen. */
export function normalizeItems(raws: RawItem[], idPrefix: string, skillFor: (raw: RawItem) => string | null): AppItem[] {
  const out: AppItem[] = [];
  const seen = new Set<string>();
  (Array.isArray(raws) ? raws : []).forEach((raw, i) => {
    const skill = skillFor(raw);
    if (!skill) return;
    const item = normalizeItem(raw, `${idPrefix}-${i}`, skill);
    if (!item) return;
    const k = key(item.question);
    if (seen.has(k)) return;
    seen.add(k);
    out.push(item);
  });
  return out;
}

/** Houdt alleen de items die de nakijkronde goedkeurde. Een item zonder oordeel telt als afgekeurd. */
export function keepApproved<T>(items: T[], results: { index: number; ok: boolean }[]): T[] {
  const ok = new Set((Array.isArray(results) ? results : []).filter(r => r && r.ok === true).map(r => r.index));
  return items.filter((_, i) => ok.has(i));
}

// ------------------------------------------------------------------ themaweken

/** Eén dag van een themaweek: een korte les om te lezen, plus oefenstof. */
export const WEEK_DAY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'intro', 'sections', 'funfact', 'items'],
  properties: {
    title: str,
    intro: str,
    sections: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['heading', 'text'], properties: { heading: str, text: str } },
    },
    funfact: str,
    items: { type: 'array', items: itemSchema(true) },
  },
};

/** Nakijken van een dag: eerst de les, dan elk item. */
export const WEEK_CHECK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['lesson_ok', 'lesson_problem', 'results'],
  properties: {
    lesson_ok: { type: 'boolean' },
    lesson_problem: str,
    results: CHECK_SCHEMA.properties.results,
  },
};

export interface Lesson { title: string; intro: string; sections: { heading: string; text: string }[]; funfact: string }

const LESSON = { title: 80, intro: 600, heading: 80, text: 1200, funfact: 300, minSections: 2, maxSections: 4 };

/** Controleert de leestekst van een dag. Geeft null als hij niet deugt. */
export function normalizeLesson(raw: unknown): Lesson | null {
  const r = (raw || {}) as Record<string, unknown>;
  const title = clean(r.title), intro = clean(r.intro), funfact = clean(r.funfact);
  if (!title || !intro || title.length > LESSON.title || intro.length > LESSON.intro || funfact.length > LESSON.funfact) return null;
  const list = Array.isArray(r.sections) ? r.sections : [];
  const sections = list.map(s => ({ heading: clean((s as Lesson['sections'][0])?.heading), text: clean((s as Lesson['sections'][0])?.text) }))
    .filter(s => s.heading && s.text);
  if (sections.length < LESSON.minSections || sections.length > LESSON.maxSections) return null;
  if (sections.some(s => s.heading.length > LESSON.heading || s.text.length > LESSON.text)) return null;
  if (!safeText(title, intro, funfact, ...sections.flatMap(s => [s.heading, s.text]))) return null;
  return { title, intro, sections, funfact };
}
