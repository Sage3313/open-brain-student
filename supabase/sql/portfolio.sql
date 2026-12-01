-- Portfolio: holdings Sage enters by hand, an ideas journal, and a daily value snapshot.
create table if not exists holdings (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  symbol     text not null,
  kind       text not null default 'stock' check (kind in ('stock','etf','crypto','cash')),
  shares     numeric(18,6) not null check (shares >= 0),
  avg_cost   numeric(14,4) not null default 0 check (avg_cost >= 0),
  updated_at timestamptz not null default now(),
  unique (user_id, symbol)
);

create table if not exists invest_ideas (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  symbol     text,
  thesis     text not null,
  status     text not null default 'watching' check (status in ('watching','bought','passed','sold')),
  price_at   numeric(14,4),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists portfolio_snapshots (
  user_id    uuid not null references auth.users(id) on delete cascade,
  day        date not null,
  value      numeric(16,2) not null,
  cost       numeric(16,2) not null,
  primary key (user_id, day)
);

do $$
declare t text;
begin
  foreach t in array array['holdings','invest_ideas','portfolio_snapshots'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id)', t);
  end loop;
end $$;
