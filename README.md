# Stampy Leereiland

Een leergame bij een thuisleerplan voor de basisschool: elke themaweek uit het werkboek wordt een wereld op de kaart. Je speelt de levels, leest de uitleg na in de kennisbank en verslaat aan het eind van de week de draak.

De eerste wereld is **Het oude China** (leerplan week 5): de voltooide tijd, breuken, *going to* en *will*, de eerste Spaanse werkwoorden, papier, de Muur en de Zijderoute.

Lokaal draaien: start een webserver in de map `frontend/` en open http://localhost:8000:

```
cd frontend
python -m http.server
```

Er is geen build-stap en er zijn geen dependencies. Een webserver is wel nodig: de kennisbank laadt zijn inhoud als JSON, en dat werkt niet als je `index.html` als los bestand opent.

## Wat erin zit

- **Kaart**: een eiland per wereld met vijf levels, één per dag (maandag tot en met vrijdag).
  - Een level heeft 8 vragen. Haal je minstens één ster, dan gaat het volgende level open.
  - Na de vijf levels wordt de draak wakker. Hij heeft 12 HP en stelt vragen uit de hele week.
  - Bij elk level hoort een minigame van 30 seconden, zoals de *Kofschip-sprint*, *Breukenjacht* en de *Spaanse sprint*.
- **Oefenen**:
  - Quiz (12 vragen; foute antwoorden komen aan het eind terug), Flashcards, Speedrun (60 seconden) en Typen (10 vragen).
  - **De grote toets**: vragen uit alle werelden, drie levens en 20 seconden per vraag.
- Bij elke vraag een uitleg **Simpel gezegd**, per fout antwoord waarom het niet klopt, en een link naar de les.
- XP, levels, sterren en een teller voor dagen op rij.
- Een themaknop met drie standen: Systeem, Licht en Donker.

Wereld 1 heeft 203 vragen (waarvan 9 puzzels), 26 extra typvragen en 29 flashcards.

### Kennisbank

- **Eén les per dag**, met:
  - de uitleg van taal, rekenen, Engels, Spaans en het thema;
  - plaatjes uit het werkboek, tabellen en tips;
  - een lijst **Op papier** om af te vinken wat je in je schrift hebt gedaan.
- **Naslag**: opzoektabellen voor taal, rekenen, Engels, Spaans, het thema (met een tijdlijn) en Scratch.
- **Begrippen A–Z**: elk begrip in één zin, plus een uitleg in gewone taal.
- **Zoeken** (`/` of Ctrl+K) vindt vragen, lessen, naslag en begrippen.
- Directe links werken ook: `#/kennis/1.2`, `#/kennis/naslag` en `#/kennis/begrippen`.

## Voortgang en privacy

- Zonder server (`frontend/js/config.js` leeg) staat de voortgang alleen in de `localStorage` van je eigen browser, onder de sleutel `stampy-leerplan-v1`.
- Met het ouderdeel aan (zie **Ouders en AI** hieronder) heeft elk kind op een gekoppeld apparaat een eigen opslag (`stampy-leerplan-v1:<kind-id>`), en gaan de antwoorden ook naar de database van de ouder. Naar de AI gaan alleen vragen en antwoorden, nooit een naam.
- Speel je 30 dagen niet, dan wordt de voortgang bij het volgende bezoek gewist. Op het profiel staat ook een knop **Wis mijn voortgang**.
- Afgevinkte punten uit **Op papier** staan apart onder `nts-kb-checks`, en de themakeuze onder `nts-stamp-theme`.

Deze repo is openbaar. Er staat daarom alleen leerstof in, niets over de leerling of het gezin:

- geen namen, leeftijd, woonplaats of persoonlijke notities;
- de oefenzinnen gebruiken verzonnen namen, zoals Sam en Lucía;
- de werkboeken zelf (`.docx` en `.pdf`) staan in `.gitignore` en blijven op je eigen computer.

`tests/kb.test.mjs` controleert dit: de tests falen als er in de inhoud, de frontend of deze README een persoonlijk gegeven staat, of als er een `.docx` of `.pdf` in `frontend/` terechtkomt. Staat er een nieuw persoonlijk woord in een volgend werkboek, voeg het dan toe aan `FORBIDDEN` in die test.

## Hoe het werkt

Elke vraag zit in een bakje van 0 tot 3:

- Goed beantwoord gaat hij één bakje omhoog. Fout gaat hij terug naar 0.
- De app kiest vooral vragen uit lage bakjes, met wat toeval erbij.
- Vragen in bakje 0 verschijnen onder **Zwakke plekken**.

Typvragen worden soepel nagekeken:

- Hoofdletters, spaties, aanhalingstekens, ¿ en ¡ vooraan en een punt aan het eind tellen niet mee.
- Bij antwoorden van 6 tekens of meer mag er één typfout in zitten. Met `"exact": true` zet je dat uit. Doe dat waar één letter het verschil is, zoals bij *gefietst* tegenover *gefietsd*.

Je XP is je score gedeeld door 10. Elke 400 XP is een speler-level.

## Mappen

```
content/            Bron van alle vragen: één JSON-bestand per wereld
tools/              build_content.py maakt de data voor de frontend
frontend/           Alles wat de browser laadt (dit wordt gepubliceerd)
  index.html
  css/              app, practice, home, map, boss, kb
  data/kb/          Kennisbank (wordt pas geladen als je hem opent)
    lessons/wN.json   Lessen per wereld
    reference.json    Naslag
    glossary.json     Begrippen A–Z
    img/wN/           Plaatjes uit het werkboek
  js/
    theme.js        Thema, geladen in <head> zodat er geen flits is
    data/content.js Gegenereerd uit content/: niet met de hand aanpassen
    core/           utils · content (types en indexen) · state (opslag) · progress (kaart) · router
    play/           question.js: de vraag-motor voor levels en de draak
    screens/        home · map · level (en minigames) · boss · hub · game · cards · search · profile · results
    stampy/         bot.js (Stampy) · dragon.js (de draken)
    kb/             kb.js (kennisbank) · highlight.js
    fx/ ui/         geluid, confetti, dialoog en HUD
tests/              Unit tests (Node, geen dependencies)
.github/workflows/  pages.yml publiceert frontend/ op GitHub Pages
```

De scripts in `frontend/index.html` worden in een vaste volgorde geladen en delen hun globale variabelen. Houd die volgorde aan als je een bestand toevoegt.

## Ouders en AI

Optioneel: een server (Supabase) met een ouderdeel en oefenstof die de AI (Claude) steeds bijmaakt.

- **Ouderdeel** (`#/ouder`): account maken met toestemming, kinderen toevoegen, het apparaat van een kind koppelen, per kind de stand per vaardigheid en de laatste fouten, alle AI-oefenstof met een knop **Weghalen**, het AI-budget, en alles downloaden of wissen.
- **Kind**: geen account. Op een gekoppeld apparaat kiest het zijn naam (met een plaatjescode als de ouder die instelt). Elk antwoord gaat met de vaardigheid (`skill`) naar de server.
- **Extra oefening**: is een vaardigheid *lastig* (van de laatste 6 antwoorden minder dan 60% goed), dan maakt Claude 8 vragen die precies die fout aanpakken. Een tweede Claude-ronde keurt twijfelgevallen af. Nog steeds lastig na het spelen? Dan een nieuwe ronde met een andere aanpak.
- **Niveaus**: brons, zilver, goud en pro per vaardigheid. Brons haalt een kind met het lesmateriaal (4 van de laatste 5 goed, op minstens twee dagen). Daarna maakt Claude steeds een uitdaging op het volgende niveau; alleen vragen van dat niveau tellen mee, tot pro.
- **Hints**: het kind kan bij een vraag om een hint vragen (eerst een duwtje, dan een grotere hint, nooit het antwoord). AI-vragen hebben hun hints al; voor vragen uit het lesmateriaal maakt Claude ze één keer, een tweede ronde kijkt ze na, en daarna worden ze voor iedereen bewaard (`item_hints`). Een hint kost punten, en goed-met-hint telt niet voor een niveau.
- **Uitleggen**: bij een uitlegvraag kijkt Claude de zinnen van het kind na, met een vriendelijke tip. Dit is de enige plek waar tekst van het kind naar de AI gaat: ingekort, zonder e-mailadressen, telefoonnummers en links. De ouder leest alles terug, met een waarschuwing als de AI iets persoonlijks of zorgwekkends zag.
- **Weekrapport en leerprofiel**: na 15 antwoorden, en daarna wekelijks, schrijft Claude een rapport voor de ouder met een tip voor thuis, plus een leerprofiel (sterk in, werkt aan, denkfouten, volgende stappen). Dat profiel en de interesses die de ouder invult, gaan mee in elke volgende opdracht aan Claude.
- **Themaweken**: uit `content/themes.json` maakt Claude steeds een volgende week van vijf dagen (les + vragen), via de Batches-API (halve prijs). Ook die wordt nagekeken.
- **Budget**: één maandbudget voor alle gezinnen samen (standaard € 10). Aanpassen kan in het Supabase-dashboard: **Table Editor → app_settings → monthly_budget_eur**. Vóór elke aanroep legt de database de hoogst mogelijke kosten vast; past dat niet, dan wacht de AI tot volgende maand. Per kind gelden ook daglimieten (6 oefenrondes, 25 nieuwe hints, 30 nagekeken antwoorden).
- Alles wat de AI maakt, heeft het label **Gemaakt door AI**.

De code staat in `supabase/`: de database met rechten per rij in `migrations/`, de serverfuncties `kind` (apparaat van het kind) en `ouder` in `functions/`, en de gedeelde logica (beheersing, budget, prompts, controle van AI-items) in `functions/_shared/`. De Anthropic-sleutel staat alleen in de geheimen van Supabase, nooit in de site.

### Online zetten

1. Maak een project op [supabase.com](https://supabase.com), in een EU-regio.
2. Koppel en zet de database klaar: `npx supabase link --project-ref <ref>` en `npx supabase db push`.
3. Geheimen: `npx supabase secrets set ANTHROPIC_API_KEY=... KID_SESSION_SECRET=<minstens 32 willekeurige tekens> ALLOWED_ORIGINS=<adres van de site, zonder / aan het eind>`.
4. Functies: `npx supabase functions deploy kind --no-verify-jwt` en `npx supabase functions deploy ouder`.
5. In het dashboard bij **Authentication → URL Configuration**: zet de **Site URL** op het adres van de site; laat **Confirm email** aan.
6. Vul in `frontend/js/config.js` de Project URL en de publishable key in (die is openbaar).

### Lokaal testen (zonder kosten)

```
npx supabase start
npx supabase functions serve --env-file <bestand met AI_MOCK=1, WEEK_POLL_MS=0 en KID_SESSION_SECRET=...>
python -m http.server 8765 --bind 127.0.0.1 -d frontend
```

Met `AI_MOCK=1` antwoordt een nep-Claude: geen sleutel nodig. In de browser: `localStorage.setItem('stampy-cloud-dev', JSON.stringify({ url: 'http://127.0.0.1:54321', anonKey: '<publishable key>' }))` en herladen.

## Testen

```
node --test tests/*.test.mjs          # inhoud, nakijken, kaart, kennisbank, privacy, serverlogica
python tools/build_content.py --check  # vragen geldig en content.js up-to-date
SB_ANON=... SB_SECRET=... node --test tests/integration/supabase.itest.mjs   # tegen een lokale Supabase
```

## Een nieuwe week toevoegen

Een nieuwe themaweek wordt de volgende wereld. Voor wereld 2:

1. Maak `content/w2.json`. Kopieer de opzet van `content/w1.json`. Alle velden zijn verplicht, een lijst mag leeg zijn:
   - `week`: `2`;
   - `title`: het thema;
   - `level`: bijvoorbeeld `"Leerplan week 6"`;
   - `topics`: één zin over wat erin zit;
   - `questions`: voor de levels, de quiz, de speedrun en de draak;
   - `typing`: extra typvragen;
   - `flashcards`: de kaarten;
   - `puzzles`: `fill` (gat invullen) of `parsons` (op volgorde zetten).
2. Geef elke vraag een `section`: `"2.1"` voor maandag tot en met `"2.5"` voor vrijdag. Elke sectie wordt een level.
3. Geef elke vraag een eigen, nieuwe `id`. Verander nooit een bestaande id: de voortgang hangt eraan.
4. Maak `frontend/data/kb/lessons/w2.json` met vijf lessen, `2.1` tot en met `2.5`. Zet de plaatjes in `frontend/data/kb/img/w2/`.
5. Draai `python tools/build_content.py` en daarna de tests.

De draak, kleuren en eilanddecoratie voor wereld 2 tot en met 6 staan al klaar in `dragon.js` en `map.js`. Geef de draak een naam en zinnen die bij het nieuwe thema passen.

Velden per soort vraag:

| `type`      | Verplicht                                     | Optioneel                     |
|-------------|-----------------------------------------------|-------------------------------|
| `choice`    | `question`, `correct`, `wrong`, `explanation` | `simple`, `why_wrong`         |
| `truefalse` | `question`, `answer`, `explanation`           | `simple`                      |
| `type`      | `question`, `answers`, `explanation`          | `simple`, `exact`             |
| `sentence`  | `question`, `model`, `points`                 |                               |

`why_wrong` geeft per fout antwoord uit `wrong`, in dezelfde volgorde, uitleg waarom het niet klopt.

### Velden van een les

| Veld | Wat |
|------|-----|
| `id`, `title`, `summary`, `simple` | Dagnummer (`"2.1"`), titel, één zin samenvatting en de uitleg "Simpel gezegd" |
| `blocks` | De les zelf, in volgorde: `h`, `p`, `list`, `note`, `table`, `img` en `code` |
| `takeaways` | Kernpunten onder "Onthoud" |
| `checklist` | Wat er op papier moet gebeuren, om af te vinken |
| `minutes`, `tags`, `links` | Optioneel |

Velden per bloktype:

| Bloktype | Velden |
|----------|--------|
| `img` | `src` (`data/kb/img/...`), `alt` en optioneel `caption` |
| `table` | `head` en `rows` (elke rij evenveel cellen als `head`) |
| `list` | `items` en optioneel `ordered` |
| `note` | `tone` (`tip`, `info` of `warn`) en `text` |
| `code` | `lang` (`scratch` of `text`) en `code`, bijvoorbeeld voor Scratch-blokken |

In alle tekstvelden mag je `**vet**` gebruiken. Andere opmaak of HTML wordt niet uitgevoerd: alles wordt ge-escaped.

## GitHub Pages

De workflow `.github/workflows/pages.yml` publiceert de map `frontend/` bij elke push naar `main`. Vooraf controleert hij met `build_content.py --check` of `content.js` klopt, en of alle tests slagen. Faalt er een van de twee, dan gaat er niets online.

Eén keer instellen: ga op GitHub naar **Settings → Pages** en kies bij **Source** voor **GitHub Actions**.
