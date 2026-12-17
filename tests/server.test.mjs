// Tests voor de serverlogica (supabase/functions/_shared). Node 24 laadt de .ts-bestanden zelf.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { applyAttempts, emptyState, statusOf, needsPractice, RECENT_MAX } from '../supabase/functions/_shared/mastery.ts';
import { costUsd, maxCostUsd, withinBudget, monthStart } from '../supabase/functions/_shared/cost.ts';
import { normalizeItem, normalizeItems, keepApproved, normalizeLesson, PRACTICE_SCHEMA, CHECK_SCHEMA, WEEK_DAY_SCHEMA, WEEK_CHECK_SCHEMA } from '../supabase/functions/_shared/items.ts';
import { practicePrompt, checkPrompt, weekDayPrompt, weekTopic } from '../supabase/functions/_shared/prompts.ts';
import { skillInfo, knownSkill, fixedItem, expectedOf, themes } from '../supabase/functions/_shared/catalog.ts';
import {
  newDeviceToken, sha256Hex, signKidSession, verifyKidSession, hashPin, checkPin, validPin, safeEqual,
} from '../supabase/functions/_shared/tokens.ts';

const day = d => `2026-12-${String(d).padStart(2, '0')}`;
const answers = (pattern, d = 1) => [...pattern].map(ch => ({ c: ch === '1', d: day(d) }));

describe('beheersing', () => {
  it('blijft nieuw tot er 4 antwoorden zijn', () => {
    assert.equal(applyAttempts(emptyState(), answers('000')).status, 'nieuw');
  });

  it('wordt moeilijk bij minder dan 60% goed in de laatste 6', () => {
    assert.equal(applyAttempts(emptyState(), answers('101000')).status, 'moeilijk');
    assert.equal(applyAttempts(emptyState(), answers('1101')).status, 'oefenen');
  });

  it('is pas beheerst als het goed gaat op twee verschillende dagen', () => {
    const oneDay = applyAttempts(emptyState(), answers('11111', 1));
    assert.equal(oneDay.status, 'oefenen', 'één goede middag is niet genoeg');
    const twoDays = applyAttempts(oneDay, answers('11', 2));
    assert.equal(twoDays.status, 'beheerst');
  });

  it('valt terug van beheerst naar oefenen of moeilijk als het weer misgaat', () => {
    let s = applyAttempts(applyAttempts(emptyState(), answers('11111', 1)), answers('11', 2));
    s = applyAttempts(s, answers('00', 3));
    assert.equal(s.status, 'oefenen');
    s = applyAttempts(s, answers('000', 3));
    assert.equal(s.status, 'moeilijk');
  });

  it('onthoudt hooguit RECENT_MAX antwoorden maar telt alles mee', () => {
    const s = applyAttempts(emptyState(), answers('1'.repeat(25)));
    assert.equal(s.recent.length, RECENT_MAX);
    assert.equal(s.attempts, 25);
    assert.equal(s.correct, 25);
  });

  it('muteert de oude toestand niet', () => {
    const a = emptyState();
    applyAttempts(a, answers('0000'));
    assert.deepEqual(a, emptyState());
  });

  it('vraagt alleen om oefening als het moeilijk is en er geen ronde openstaat', () => {
    const hard = applyAttempts(emptyState(), answers('0000'));
    assert.equal(needsPractice(hard, false), true);
    assert.equal(needsPractice(hard, true), false);
    assert.equal(needsPractice(applyAttempts(emptyState(), answers('1111')), false), false);
  });

  it('statusOf en applyAttempts geven hetzelfde', () => {
    const s = applyAttempts(emptyState(), answers('1010110'));
    assert.equal(statusOf(s), s.status);
  });
});

describe('kosten en budget', () => {
  it('rekent tokens om naar dollars', () => {
    const usd = costUsd('claude-opus-5-5', { input_tokens: 1_000_000, output_tokens: 100_000, cache_read_input_tokens: 1_000_000 });
    assert.equal(Number(usd.toFixed(4)), 4 + 2 + 0.2);
  });

  it('weigert een onbekend model', () => {
    assert.throws(() => costUsd('onbekend', { input_tokens: 1, output_tokens: 1 }));
  });

  it('het ergste geval is duurder dan een normale aanroep', () => {
    assert.ok(maxCostUsd('claude-opus-5-5', 5000, 16000) > costUsd('claude-opus-5-5', { input_tokens: 5000, output_tokens: 4000 }));
  });

  it('houdt het budget inclusief lopende aanroepen aan', () => {
    assert.equal(withinBudget(9, 0.5, 0.4, 10), true);
    assert.equal(withinBudget(9, 0.5, 0.6, 10), false);
  });

  it('begin van de maand', () => {
    assert.equal(monthStart(new Date('2026-12-17T12:00:00Z')), '2026-12-01T00:00:00.000Z');
  });
});

describe('AI-items controleren', () => {
  const base = { why_wrong: [], answers: [], explanation: 'Uitleg.', simple: 'Simpel.', wrong: [], correct: '' };

  it('zet een keuzevraag om naar het app-formaat', () => {
    const item = normalizeItem({ ...base, type: 'choice', question: 'Hij heeft ___ (bouwen).', correct: 'gebouwd', wrong: ['gebouwt', 'bouwde'], why_wrong: ['w zit niet in kofschip', 'verleden tijd'] }, 'ai-x-0', 'nl.vd-zwak');
    assert.deepEqual(item, {
      id: 'ai-x-0', skill: 'nl.vd-zwak', ai: true, question: 'Hij heeft ___ (bouwen).', explanation: 'Uitleg.', simple: 'Simpel.',
      type: 'choice', correct: 'gebouwd', wrong: ['gebouwt', 'bouwde'], why_wrong: ['w zit niet in kofschip', 'verleden tijd'],
    });
  });

  it('gooit keuzevragen weg met dubbele of ontbrekende opties', () => {
    assert.equal(normalizeItem({ ...base, type: 'choice', question: 'V?', correct: 'a', wrong: ['A'] }, 'i', 's.x'), null);
    assert.equal(normalizeItem({ ...base, type: 'choice', question: 'V?', correct: 'a', wrong: [] }, 'i', 's.x'), null);
    assert.equal(normalizeItem({ ...base, type: 'choice', question: 'V?', correct: 'a', wrong: ['b', 'c', 'd', 'e'] }, 'i', 's.x'), null);
  });

  it('laat why_wrong weg als de lengte niet klopt', () => {
    const item = normalizeItem({ ...base, type: 'choice', question: 'V?', correct: 'a', wrong: ['b', 'c'], why_wrong: ['alleen één'] }, 'i', 's.x');
    assert.equal(item.why_wrong, undefined);
  });

  it('waar/niet waar', () => {
    assert.equal(normalizeItem({ ...base, type: 'truefalse', question: 'S.', correct: 'Niet waar.' }, 'i', 's.x').answer, false);
    assert.equal(normalizeItem({ ...base, type: 'truefalse', question: 'S.', correct: 'misschien' }, 'i', 's.x'), null);
  });

  it('typvragen: exact bij taal en rekenen, één typfout mag bij thema-kennis', () => {
    const nl = normalizeItem({ ...base, type: 'type', question: 'Ik heb ___ (fietsen)', correct: 'gefietst', answers: ['gefietst'] }, 'i', 'nl.vd-zwak');
    assert.deepEqual(nl.answers, ['gefietst']);
    assert.equal(nl.exact, true);
    const th = normalizeItem({ ...base, type: 'type', question: 'Wie?', correct: 'Qin Shi Huang', answers: ['Qin Shihuang'] }, 'i', 'th.china.begin');
    assert.equal(th.exact, undefined);
    assert.deepEqual(th.answers, ['Qin Shi Huang', 'Qin Shihuang']);
  });

  it('weigert links, HTML en te lange tekst', () => {
    assert.equal(normalizeItem({ ...base, type: 'truefalse', question: 'Kijk op https://x.nl', correct: 'waar' }, 'i', 's.x'), null);
    assert.equal(normalizeItem({ ...base, type: 'truefalse', question: '<img src=x onerror=alert(1)>', correct: 'waar' }, 'i', 's.x'), null);
    assert.equal(normalizeItem({ ...base, type: 'truefalse', question: 'x'.repeat(500), correct: 'waar' }, 'i', 's.x'), null);
    assert.equal(normalizeItem({ ...base, type: 'onbekend', question: 'V?', correct: 'a' }, 'i', 's.x'), null);
  });

  it('nummert, laat ongeldige en dubbele vragen weg', () => {
    const raws = [
      { ...base, type: 'truefalse', question: 'Een.', correct: 'waar' },
      { ...base, type: 'truefalse', question: 'Fout', correct: 'soms' },
      { ...base, type: 'truefalse', question: 'een', correct: 'waar' },
      { ...base, type: 'truefalse', question: 'Twee.', correct: 'niet waar' },
    ];
    const items = normalizeItems(raws, 'ai-s', () => 'rek.delen');
    assert.deepEqual(items.map(i => i.id), ['ai-s-0', 'ai-s-3']);
  });

  it('houdt alleen goedgekeurde items; zonder oordeel = afgekeurd', () => {
    assert.deepEqual(keepApproved(['a', 'b', 'c'], [{ index: 0, ok: true }, { index: 1, ok: false }]), ['a']);
  });

  it('de schema\'s hebben overal additionalProperties false en alle velden verplicht', () => {
    const walk = node => {
      if (node && node.type === 'object') {
        assert.equal(node.additionalProperties, false);
        assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort());
        Object.values(node.properties).forEach(walk);
      }
      if (node && node.type === 'array') walk(node.items);
    };
    walk(PRACTICE_SCHEMA);
    walk(CHECK_SCHEMA);
  });
});

describe('prompts', () => {
  const skill = { id: 'nl.vd-zwak', title: 'Voltooide tijd', goal: 'Doel.', mistakes: ['d en t verwisselen'] };

  it('zet de fouten van het kind als ingekorte gegevens tussen tags', () => {
    const p = practicePrompt({ skill, examples: [], mistakes: [{ question: 'Q', given: 'x'.repeat(100), expected: 'gebouwd' }], round: 1, count: 8 });
    assert.match(p, /<antwoorden>[\s\S]*gegeven: x{60}…[\s\S]*<\/antwoorden>/);
    assert.match(p, /maak 8 items/);
  });

  it('een vervolgronde noemt de vorige diagnose', () => {
    const p = practicePrompt({ skill, examples: [], mistakes: [], round: 2, previousDiagnosis: 'Verwart d en t.', count: 8 });
    assert.match(p, /oefenronde 2/);
    assert.match(p, /Verwart d en t\./);
  });

  it('de nakijkprompt bevat alle items', () => {
    assert.match(checkPrompt(skill, [{ q: 1 }, { q: 2 }]), /"q": 2/);
  });
});

describe('tokens en codes', () => {
  const SECRET = 'a'.repeat(40);

  it('apparaat-tokens zijn lang, uniek en worden gehasht', async () => {
    const a = newDeviceToken(), b = newDeviceToken();
    assert.notEqual(a, b);
    assert.ok(a.length >= 40);
    assert.match(await sha256Hex(a), /^[0-9a-f]{64}$/);
  });

  it('een kind-sessie is alleen geldig met de goede handtekening en voor de vervaldatum', async () => {
    const t = await signKidSession({ device: 'd1', child: 'c1', exp: Date.now() + 60_000 }, SECRET);
    assert.deepEqual((await verifyKidSession(t, SECRET)).child, 'c1');
    assert.equal(await verifyKidSession(t, 'b'.repeat(40)), null, 'ander geheim');
    const [body, sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ device: 'd1', child: 'c2', exp: Date.now() + 60_000 })).toString('base64url');
    assert.equal(await verifyKidSession(`${forged}.${sig}`, SECRET), null, 'ander kind met oude handtekening');
    assert.equal(await verifyKidSession(t, SECRET, Date.now() + 120_000), null, 'verlopen');
    assert.equal(await verifyKidSession('rommel', SECRET), null);
    assert.ok(body);
  });

  it('weigert een te kort geheim', async () => {
    await assert.rejects(signKidSession({ device: 'd', child: 'c', exp: 1 }, 'kort'));
  });

  it('plaatjescodes', async () => {
    assert.equal(validPin('1-5-2'), true);
    assert.equal(validPin('1-5'), false);
    assert.equal(validPin('9-1-1'), false);
    const stored = await hashPin('1-5-2');
    assert.equal(await checkPin('1-5-2', stored), true);
    assert.equal(await checkPin('1-5-3', stored), false);
    assert.notEqual(await hashPin('1-5-2'), stored, 'elk keer een ander zout');
  });

  it('safeEqual', () => {
    assert.equal(safeEqual('abc', 'abc'), true);
    assert.equal(safeEqual('abc', 'abd'), false);
    assert.equal(safeEqual('abc', 'ab'), false);
  });
});

describe('catalogus', () => {
  const cat = JSON.parse(readFileSync(new URL('../supabase/functions/_shared/catalog.json', import.meta.url), 'utf8'));

  it('elke vaardigheid heeft een doel, fouten en voorbeelden uit het lesmateriaal', () => {
    for (const s of cat.skills) {
      assert.ok(s.goal.length > 20, s.id);
      assert.ok(s.mistakes.length >= 1, s.id);
    }
    const withExamples = cat.skills.filter(s => (cat.examples[s.id] || []).length > 0).length;
    assert.ok(withExamples >= cat.skills.length - 1, 'bijna elke vaardigheid heeft voorbeelden');
  });

  it("thema's hebben vier onderwerpen", () => {
    for (const t of cat.themes) assert.equal(t.topics.length, 4, t.id);
  });
});

describe('themaweken', () => {
  const lesson = {
    title: 'Het papier', intro: 'Volgens een oud verhaal begon het zo.', funfact: 'Weetje.',
    sections: [{ heading: 'Eerst', text: 'Uitleg.' }, { heading: 'Dan', text: 'Meer uitleg.' }],
  };

  it('een goede les blijft heel', () => {
    assert.deepEqual(normalizeLesson(lesson), lesson);
  });

  it('les met link, HTML, te weinig stukjes of te lang wordt geweigerd', () => {
    assert.equal(normalizeLesson({ ...lesson, intro: 'Kijk op https://x.nl' }), null);
    assert.equal(normalizeLesson({ ...lesson, title: '<b>Hoi</b>' }), null);
    assert.equal(normalizeLesson({ ...lesson, sections: lesson.sections.slice(0, 1) }), null);
    assert.equal(normalizeLesson({ ...lesson, intro: 'x'.repeat(601) }), null);
    assert.equal(normalizeLesson(null), null);
  });

  it('schema voor een dag en het nakijken: alle velden verplicht, niets extra', () => {
    for (const schema of [WEEK_DAY_SCHEMA, WEEK_CHECK_SCHEMA]) {
      assert.equal(schema.additionalProperties, false);
      assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort());
    }
    assert.ok(WEEK_DAY_SCHEMA.properties.items.items.required.includes('skill'));
  });

  it('dag 1 tot 4 volgen de onderwerpen, dag 5 is herhaling', () => {
    const t = themes().find(x => x.id === 'egypte');
    assert.equal(weekTopic(t, 1), t.topics[0]);
    assert.match(weekTopic(t, 5), /^Herhaling/);
    const p = weekDayPrompt({ theme: t, day: 2, themeSkill: 'th.egypte', skills: [skillInfo('rek.delen')], count: 10 });
    assert.match(p, /- th\.egypte:/);
    assert.match(p, /- rek\.delen:/);
    assert.match(p, /Dag 2 van 5/);
  });

  it('catalogus: vaste vaardigheden, themavaardigheden en vaste vragen', () => {
    assert.equal(skillInfo('rek.delen').id, 'rek.delen');
    assert.equal(skillInfo('th.egypte').title, themes().find(x => x.id === 'egypte').title);
    assert.equal(knownSkill('th.bestaat-niet'), false);
    assert.equal(knownSkill('rek'), false);
    const item = fixedItem('1-0');
    assert.ok(item && expectedOf(item));
    assert.equal(expectedOf({ type: 'truefalse', answer: false }), 'niet waar');
  });
});
