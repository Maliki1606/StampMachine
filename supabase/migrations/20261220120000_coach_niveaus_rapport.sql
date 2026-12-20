-- AI-coach, niveaus per vaardigheid, nagekeken uitlegvragen en een leerprofiel met weekrapport.
--
-- Alles wat de AI doet staat in ai_sets, ook de kleine dingen (een hint, het nakijken van één antwoord, het weekrapport).
-- Zo telt elke euro mee in hetzelfde maandbudget en ziet de ouder alles terug.

-- ---------------------------------------------------------------- soorten AI-werk

alter table public.ai_sets drop constraint ai_sets_kind_check;
alter table public.ai_sets add constraint ai_sets_kind_check
  check (kind in ('practice', 'challenge', 'week', 'hint', 'review', 'report'));

-- Niveau van de oefenstof: 1 brons (lesmateriaal), 2 zilver, 3 goud, 4 pro.
alter table public.ai_sets add column level smallint not null default 1 check (level between 1 and 4);

-- ---------------------------------------------------------------- niveaus

-- Hoogste niveau dat het kind op deze vaardigheid heeft gehaald: 0 nog geen, 1 brons ... 4 pro.
alter table public.skill_state add column level smallint not null default 0 check (level between 0 and 4);

-- Per antwoord: op welk niveau de vraag was, en hoeveel hints het kind had bekeken.
alter table public.attempts add column level smallint not null default 1 check (level between 1 and 4);
alter table public.attempts add column hints smallint not null default 0 check (hints between 0 and 2);

-- ---------------------------------------------------------------- hints bij vaste vragen

-- Hints bij een vraag uit het lesmateriaal worden één keer gemaakt en nagekeken, en daarna voor iedereen bewaard.
-- Ze bevatten niets over een kind. Alleen de server leest en schrijft deze tabel.
create table public.item_hints (
  item_id text primary key check (char_length(item_id) <= 80),
  hints jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.item_hints enable row level security;
revoke all on public.item_hints from anon, authenticated;

-- ---------------------------------------------------------------- interesses

-- Waar het kind van houdt (door de ouder ingevuld), zodat de AI voorbeelden kiest die aanspreken. Geen persoonsgegevens.
alter table public.children add column interests text not null default '' check (char_length(interests) <= 120);

grant select (interests) on public.children to authenticated;
grant insert (interests) on public.children to authenticated;
grant update (interests) on public.children to authenticated;
