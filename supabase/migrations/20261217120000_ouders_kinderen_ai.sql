-- Stampy Leereiland: ouders, kinderen, gekoppelde apparaten, antwoorden, beheersing per vaardigheid en AI-oefenstof.
--
-- Wie mag wat:
--   * Een ouder (ingelogd) leest en beheert alleen de eigen kinderen en alles wat daarbij hoort.
--   * Een kind heeft geen account. Een gekoppeld apparaat praat alleen met de serverfunctie 'kind',
--     die met de service-rol schrijft en zelf controleert of apparaat en kind bij elkaar horen.
--   * Geheime kolommen (hash van de plaatjescode, hash van het apparaat-token) zijn voor de app onleesbaar.
--   * Instellingen (budget) zijn alleen voor de server.

-- ---------------------------------------------------------------- tabellen

create table public.parents (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default '' check (char_length(display_name) <= 40),
  -- Moment waarop de ouder toestemming gaf voor het verwerken van de leergegevens van de kinderen.
  consent_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table public.children (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid not null references public.parents (id) on delete cascade,
  -- Een roepnaam of bijnaam; geen achternaam nodig.
  nickname text not null check (char_length(btrim(nickname)) between 1 and 20),
  avatar text not null default 'robot' check (avatar ~ '^[a-z-]{1,20}$'),
  pin_hash text,
  -- Of er een plaatjescode is; de ouder ziet dit, de hash zelf niet.
  has_pin boolean generated always as (pin_hash is not null) stored,
  -- Na een afgeronde themaweek maakt de AI vanzelf de volgende.
  auto_weeks boolean not null default true,
  created_at timestamptz not null default now()
);
create index children_parent_idx on public.children (parent_id);

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid not null references public.parents (id) on delete cascade,
  token_hash text not null unique,
  label text not null default '' check (char_length(label) <= 40),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);
create index devices_parent_idx on public.devices (parent_id);

create table public.attempts (
  id bigint generated always as identity primary key,
  child_id uuid not null references public.children (id) on delete cascade,
  -- Door het apparaat gekozen id, zodat een antwoord dat twee keer wordt verstuurd maar één keer telt.
  client_id text not null check (char_length(client_id) between 8 and 64),
  item_id text not null check (char_length(item_id) <= 80),
  skill text not null check (char_length(skill) <= 60),
  outcome text not null check (outcome in ('right', 'almost', 'wrong')),
  given text check (char_length(given) <= 120),
  mode text not null check (char_length(mode) <= 20),
  answered_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (child_id, client_id)
);
create index attempts_child_skill_idx on public.attempts (child_id, skill, answered_at desc);

create table public.skill_state (
  child_id uuid not null references public.children (id) on delete cascade,
  skill text not null,
  attempts int not null default 0,
  correct int not null default 0,
  recent jsonb not null default '[]',
  status text not null default 'nieuw' check (status in ('nieuw', 'oefenen', 'moeilijk', 'beheerst')),
  -- Aantal AI-oefenrondes dat voor deze vaardigheid is gemaakt.
  rounds int not null default 0,
  -- De laatste inschatting van de AI over wat het kind nog niet snapt, voor de ouder.
  diagnosis text,
  updated_at timestamptz not null default now(),
  primary key (child_id, skill)
);

create table public.ai_sets (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid not null references public.parents (id) on delete cascade,
  child_id uuid not null references public.children (id) on delete cascade,
  kind text not null check (kind in ('practice', 'week')),
  skill text,
  theme text,
  round int not null default 1,
  -- queued → working → ready (klaar voor het kind) → done (gespeeld); of failed.
  status text not null default 'queued' check (status in ('queued', 'working', 'ready', 'done', 'failed')),
  items jsonb not null default '[]',
  lesson jsonb,
  diagnosis text,
  -- Aantal items dat de nakijkronde heeft afgekeurd.
  dropped int not null default 0,
  cost_eur numeric(10, 4) not null default 0,
  -- Bovengrens van de kosten zolang de set wordt gemaakt; telt mee in de budgetcontrole.
  reserved_eur numeric(10, 4) not null default 0,
  error text,
  -- Themaweek: de lopende batch bij Anthropic, en welke stap dat is (maken of nakijken).
  batch_id text,
  step text check (step in ('make', 'check')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index ai_sets_child_status_idx on public.ai_sets (child_id, status);
create index ai_sets_created_idx on public.ai_sets (created_at);

create table public.ai_flags (
  set_id uuid not null references public.ai_sets (id) on delete cascade,
  item_id text not null check (char_length(item_id) <= 80),
  parent_id uuid not null references public.parents (id) on delete cascade,
  reason text not null default '' check (char_length(reason) <= 300),
  created_at timestamptz not null default now(),
  primary key (set_id, item_id)
);

create table public.app_settings (
  id boolean primary key default true check (id),
  monthly_budget_eur numeric(10, 2) not null default 10,
  -- Anthropic rekent in dollars. 1 is voorzichtig: het budget raakt dan eerder op, nooit later.
  eur_per_usd numeric(6, 4) not null default 1,
  ai_enabled boolean not null default true
);
insert into public.app_settings default values;

-- Hooguit zes kinderen per ouder.
create function public.limit_children() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.children where parent_id = new.parent_id) >= 6 then
    raise exception 'Hooguit zes kinderen per ouder';
  end if;
  return new;
end $$;
create trigger children_limit before insert on public.children
  for each row execute function public.limit_children();

-- ---------------------------------------------------------------- rechten

alter table public.parents enable row level security;
alter table public.children enable row level security;
alter table public.devices enable row level security;
alter table public.attempts enable row level security;
alter table public.skill_state enable row level security;
alter table public.ai_sets enable row level security;
alter table public.ai_flags enable row level security;
alter table public.app_settings enable row level security;

-- Supabase geeft standaard alle rechten aan anon en authenticated. We beginnen bij nul en geven per kolom terug.
revoke all on public.parents, public.children, public.devices, public.attempts, public.skill_state,
  public.ai_sets, public.ai_flags, public.app_settings from anon, authenticated;

grant select, delete on public.parents to authenticated;
grant insert (id, display_name, consent_at) on public.parents to authenticated;
grant update (display_name) on public.parents to authenticated;

grant select (id, parent_id, nickname, avatar, auto_weeks, has_pin, created_at), delete on public.children to authenticated;
grant insert (parent_id, nickname, avatar, auto_weeks) on public.children to authenticated;
grant update (nickname, avatar, auto_weeks) on public.children to authenticated;

grant select (id, parent_id, label, created_at, last_seen_at, revoked_at), delete on public.devices to authenticated;
grant update (label, revoked_at) on public.devices to authenticated;

grant select on public.attempts, public.skill_state, public.ai_sets to authenticated;
grant select, delete on public.ai_flags to authenticated;
grant insert (set_id, item_id, parent_id, reason) on public.ai_flags to authenticated;

-- Hulpfunctie: hoort dit kind bij de ingelogde ouder?
create function public.is_my_child(c uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.children where id = c and parent_id = (select auth.uid()))
$$;
revoke all on function public.is_my_child(uuid) from public, anon;
grant execute on function public.is_my_child(uuid) to authenticated;

create policy parents_own on public.parents for all to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy children_own on public.children for all to authenticated
  using (parent_id = (select auth.uid())) with check (parent_id = (select auth.uid()));

create policy devices_own on public.devices for all to authenticated
  using (parent_id = (select auth.uid())) with check (parent_id = (select auth.uid()));

create policy attempts_own on public.attempts for select to authenticated using (public.is_my_child(child_id));
create policy skill_state_own on public.skill_state for select to authenticated using (public.is_my_child(child_id));
create policy ai_sets_own on public.ai_sets for select to authenticated using (parent_id = (select auth.uid()));

create policy ai_flags_own on public.ai_flags for all to authenticated
  using (parent_id = (select auth.uid()))
  with check (
    parent_id = (select auth.uid())
    and exists (select 1 from public.ai_sets s where s.id = set_id and s.parent_id = (select auth.uid()))
  );
-- app_settings: geen policy, dus geen toegang voor de app.

-- ---------------------------------------------------------------- budget (alleen voor de server)

-- Wat er deze maand is uitgegeven, plus wat nog loopt. Kosten tellen in de maand waarin de set is aangemaakt.
create function public.ai_budget() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'budget', s.monthly_budget_eur,
    'eur_per_usd', s.eur_per_usd,
    'enabled', s.ai_enabled,
    'spent', coalesce((select sum(cost_eur) from public.ai_sets where created_at >= date_trunc('month', now())), 0),
    'reserved', coalesce((select sum(reserved_eur) from public.ai_sets where status = 'working'), 0)
  )
  from public.app_settings s
$$;

-- Neemt een set in behandeling en reserveert de hoogst mogelijke kosten, maar alleen als dat binnen het budget past.
-- De rij met instellingen wordt vergrendeld, zodat twee gelijktijdige aanvragen samen nooit over het budget gaan.
-- Antwoord: 'ok', 'budget' (set blijft in de wachtrij tot er weer budget is), 'disabled' of 'gone'.
create function public.ai_claim(p_set uuid, p_max_eur numeric) returns text
language plpgsql security definer set search_path = '' as $$
declare
  s public.app_settings;
  used numeric;
begin
  select * into s from public.app_settings where id for update;
  if not s.ai_enabled then return 'disabled'; end if;

  -- Een directe aanroep die na een kwartier nog loopt, is vastgelopen: terug in de wachtrij.
  update public.ai_sets set status = 'queued', reserved_eur = 0, updated_at = now()
    where status = 'working' and batch_id is null and updated_at < now() - interval '15 minutes';

  select coalesce((select sum(cost_eur) from public.ai_sets where created_at >= date_trunc('month', now())), 0)
       + coalesce((select sum(reserved_eur) from public.ai_sets where status = 'working'), 0)
    into used;
  if used + p_max_eur > s.monthly_budget_eur then
    update public.ai_sets set error = 'budget', updated_at = now() where id = p_set and status = 'queued';
    return 'budget';
  end if;

  update public.ai_sets set status = 'working', reserved_eur = p_max_eur, error = null, updated_at = now()
    where id = p_set and status = 'queued';
  if not found then return 'gone'; end if;
  return 'ok';
end $$;

revoke all on function public.ai_budget() from public, anon, authenticated;
revoke all on function public.ai_claim(uuid, numeric) from public, anon, authenticated;
grant execute on function public.ai_budget() to service_role;
grant execute on function public.ai_claim(uuid, numeric) to service_role;
