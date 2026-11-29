-- Daily tracker: food (calories), anxiety check-ins, saved foods, and goals.
-- day = Arizona calendar day, set by the app. Weight lives in weigh_ins (weigh_ins.sql).
create table if not exists food_logs (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  day        date not null,
  name       text not null,
  calories   integer not null check (calories between 0 and 10000),
  protein    integer check (protein between 0 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists food_logs_day on food_logs (user_id, day);

create table if not exists saved_foods (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  name       text not null,
  calories   integer not null check (calories between 0 and 10000),
  protein    integer check (protein between 0 and 1000),
  uses       integer not null default 0,
  created_at timestamptz not null default now(),
  unique (user_id, name)
);

create table if not exists anxiety_logs (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  day        date not null,
  level      smallint not null check (level between 1 and 10),
  tags       text[] not null default '{}',
  note       text,
  created_at timestamptz not null default now()
);
create index if not exists anxiety_logs_day on anxiety_logs (user_id, day);

create table if not exists user_settings (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  calorie_goal integer not null default 2500,
  protein_goal integer not null default 130,
  updated_at   timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['food_logs','saved_foods','anxiety_logs','user_settings'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id)', t);
  end loop;
end $$;
