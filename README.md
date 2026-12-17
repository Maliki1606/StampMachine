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

- De voortgang staat alleen in de `localStorage` van je eigen browser, onder de sleutel `stampy-leerplan-v1`. Er is geen server en geen database.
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

## Testen

```
node --test tests/*.test.mjs          # inhoud, nakijken, kaart, kennisbank, privacy
python tools/build_content.py --check  # vragen geldig en content.js up-to-date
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
