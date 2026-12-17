/* Nep-Claude voor lokale tests (AI_MOCK=1). Geeft voorspelbare antwoorden in hetzelfde schema als het echte model,
   zodat de hele keten (maken, nakijken, opslaan, tonen) zonder API-sleutel en zonder kosten te testen is.
   De nakijkronde keurt item 1 altijd af, zodat ook het weggooien getest wordt. */

export function mockResponse(task: 'practice' | 'check' | 'week' | 'week-check', user: string): unknown {
  if (task === 'week') return mockWeekDay(user);
  if (task === 'check' || task === 'week-check') {
    const m = user.match(/<items>([\s\S]*)<\/items>/);
    const items = m ? (JSON.parse(m[1]) as unknown[]) : [];
    const results = items.map((_, index) => ({ index, ok: index !== 1, problem: index === 1 ? 'Testafkeuring' : '' }));
    return task === 'check' ? { results } : { lesson_ok: true, lesson_problem: '', results };
  }
  const title = (user.match(/^Vaardigheid: (.+)$/m) || [])[1] || 'deze vaardigheid';
  const round = Number((user.match(/oefenronde (\d+)/) || [])[1] || 1);
  const items = Array.from({ length: 8 }, (_, i) => {
    const n = i + 1;
    if (i % 3 === 0) {
      return { type: 'type', question: `Oefenvraag ${n} (ronde ${round}) over ${title}: hoeveel is ${n} + ${n}?`, correct: String(n * 2), answers: [], wrong: [], why_wrong: [], explanation: `${n} + ${n} = ${n * 2}.`, simple: 'Tel het getal twee keer.' };
    }
    if (i % 3 === 1) {
      return { type: 'truefalse', question: `Stelling ${n} over ${title}: ${n} is een even getal.`, correct: n % 2 === 0 ? 'waar' : 'niet waar', answers: [], wrong: [], why_wrong: [], explanation: 'Even getallen kun je in tweeën delen.', simple: 'Kun je het eerlijk verdelen over twee? Dan is het even.' };
    }
    return { type: 'choice', question: `Keuzevraag ${n} over ${title}: wat is ${n} × 2?`, correct: String(n * 2), wrong: [String(n * 2 + 1), String(n * 2 - 1)], why_wrong: ['Eén te veel.', 'Eén te weinig.'], answers: [], explanation: `${n} × 2 = ${n * 2}.`, simple: 'Keer twee is het dubbele.' };
  });
  return { diagnosis: `Testdiagnose ronde ${round}: het kind verwisselt nog stappen bij ${title}.`, items };
}

function mockWeekDay(user: string): unknown {
  const day = Number((user.match(/^Dag (\d) van 5/m) || [])[1] || 1);
  const skills = [...user.matchAll(/^- ([a-z]+(?:\.[a-z0-9-]+)+):/gm)].map(m => m[1]);
  const items = Array.from({ length: 10 }, (_, i) => ({
    ...(mockResponse('practice', `Vaardigheid: dag ${day}`) as { items: Record<string, unknown>[] }).items[i % 8],
    question: `Dag ${day}, vraag ${i + 1}: hoeveel is ${i + day} + ${i + day}?`,
    skill: skills[i % Math.max(1, skills.length)] || 'onbekend',
  }));
  for (const it of items) if (it.type !== 'choice') it.correct = it.type === 'truefalse' ? 'waar' : String(Number(/(\d+) \+/.exec(String(it.question))![1]) * 2);
  for (const it of items) if (it.type === 'choice') {
    const n = Number(/(\d+) \+/.exec(String(it.question))![1]) * 2;
    Object.assign(it, { correct: String(n), wrong: [String(n + 1), String(n - 1)] });
  }
  return {
    title: `Testles dag ${day}`,
    intro: 'Dit is een testles zonder echte AI.',
    sections: [{ heading: 'Eerste stukje', text: 'Hier staat de uitleg.' }, { heading: 'Tweede stukje', text: 'En hier nog meer uitleg.' }],
    funfact: 'Testweetje.',
    items,
  };
}
