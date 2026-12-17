/* De catalogus van vaardigheden, thema's en voorbeeldvragen (gemaakt door tools/build_content.py).
   Pure functies; ook bruikbaar in de tests onder Node. */
import catalog from './catalog.json' with { type: 'json' };
import type { ExampleItem, SkillInfo } from './prompts.ts';

export interface Theme { id: string; area: string; title: string; summary: string; topics: string[]; world?: number }
interface CatalogItem extends ExampleItem { id: string; skill: string; explanation?: string; exact?: boolean }

const SKILLS = new Map<string, SkillInfo & { subject: string }>(
  (catalog.skills as (SkillInfo & { subject: string })[]).map(s => [s.id, s]),
);
const THEMES = new Map<string, Theme>((catalog.themes as Theme[]).map(t => [t.id, t]));
const EXAMPLES = catalog.examples as Record<string, CatalogItem[]>;
const BY_ID = new Map<string, CatalogItem>();
for (const list of Object.values(EXAMPLES)) for (const item of list) BY_ID.set(item.id, item);

export const themes = (): Theme[] => [...THEMES.values()];
export const theme = (id: string): Theme | undefined => THEMES.get(id);

/** Vaardigheid van een AI-themaweek: 'th.<thema-id>'. */
export const themeSkill = (themeId: string) => `th.${themeId}`;

/** Informatie over een vaardigheid, ook voor de vaardigheid van een AI-themaweek. */
export function skillInfo(id: string): SkillInfo | null {
  const s = SKILLS.get(id);
  if (s) return { id: s.id, title: s.title, goal: s.goal, mistakes: s.mistakes };
  const m = /^th\.([a-z-]+)$/.exec(id);
  const t = m && THEMES.get(m[1]);
  if (t) return { id, title: t.title, goal: `Kennis over ${t.title.toLowerCase()}: ${t.topics.join(', ')}.`, mistakes: [] };
  return null;
}

export const knownSkill = (id: string) => skillInfo(id) !== null;

export function examplesFor(skill: string): ExampleItem[] {
  return EXAMPLES[skill] || [];
}

/** Een vaste vraag uit het lesmateriaal, om een fout van het kind te kunnen beschrijven. */
export function fixedItem(id: string): CatalogItem | undefined {
  return BY_ID.get(id);
}

/** Het verwachte antwoord van een item, vaste vraag of AI-item, als tekst. */
export function expectedOf(item: { type: string; correct?: string; answers?: string[]; answer?: boolean }): string {
  if (item.type === 'truefalse') return item.answer === undefined ? (item.correct || '') : item.answer ? 'waar' : 'niet waar';
  if (item.correct) return item.correct;
  return (item.answers || [])[0] || '';
}
