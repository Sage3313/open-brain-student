-- Invest app: Robinhood sync (via SnapTrade, read-only) and weekly portfolio reviews.
alter table holdings add column if not exists source text not null default 'manual';

create table if not exists broker_sync (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  status     text not null,
  detail     text,
  last_sync  timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists portfolio_reviews (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  week_of    date not null,
  content    jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists portfolio_reviews_recent on portfolio_reviews (user_id, created_at desc);

do $$
declare t text;
begin
  foreach t in array array['broker_sync','portfolio_reviews'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id)', t);
  end loop;
end $$;
