-- Agendamento Barbearia — banco no Supabase (Postgres)
-- Como usar: no painel do Supabase, abra SQL Editor > New query,
-- cole todo este arquivo e clique em Run. Rode 1 vez só.
-- Depois o app (index.html) já conecta com a URL e a chave anon
-- que estão em config.js.

-- ATENÇÃO (segurança): as políticas abaixo são permissivas de
-- propósito para o app estático funcionar no GitHub Pages sem
-- servidor: qualquer visitante com a chave anon pode ler e gravar
-- as tabelas. Isso é nível protótipo. Para vender com segurança,
-- o próximo passo é apertar as políticas (RLS por loja) ou usar
-- Edge Functions para as ações de admin/dono. NUNCA exponha a
-- chave secret / service_role no código ou no GitHub.

create extension if not exists pgcrypto;

create table if not exists platform (
  key text primary key,
  value text
);

create table if not exists shops (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  tagline text default '',
  address text default '',
  whatsapp text default '',
  whatsapp_token text default '',
  whatsapp_phone_id text default '',
  instagram text default '',
  timezone text default 'America/Sao_Paulo',
  admin_pin_hash text not null,
  active boolean not null default true,
  max_days_ahead integer not null default 30,
  created_at timestamptz not null default now()
);

-- WhatsApp automático do barbeiro (API do WhatsApp Business): token e ID do número
do $$ begin
  alter table shops add column if not exists whatsapp_token text default '';
  alter table shops add column if not exists whatsapp_phone_id text default '';
exception when duplicate_column then null; end $$;

create table if not exists services (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops(id) on delete cascade,
  name text not null,
  price numeric not null default 0,
  duration integer not null default 30,
  description text default '',
  active boolean not null default true,
  ord integer not null default 0
);

create table if not exists barbers (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops(id) on delete cascade,
  name text not null,
  specialty text default '',
  phone text default '',
  color text default '#f59e0b',
  max_days_ahead integer not null default 30,
  active boolean not null default true,
  ord integer not null default 0
);

-- Migração: quem já rodou o SQL antigo ganha a coluna phone
-- (não dá erro se a coluna já existir).
do $$
begin
  alter table barbers add column if not exists phone text default '';
exception when duplicate_column then null;
end $$;

-- Migração: quem já rodou o SQL antigo ganha a coluna max_days_ahead
-- nos barbeiros (não dá erro se a coluna já existir). O limite da
-- loja continua valendo como padrão quando o barbeiro não tem o seu.
do $$
begin
  alter table barbers add column if not exists max_days_ahead integer not null default 30;
exception when duplicate_column then null;
end $$;

create table if not exists working_hours (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops(id) on delete cascade,
  barber_id text default '',
  weekday integer not null,
  open text,
  close text,
  lunch_start text,
  lunch_end text,
  closed boolean not null default false,
  unique (shop_id, weekday, barber_id)
);

create table if not exists blocks (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops(id) on delete cascade,
  date text not null,
  end_date text,
  barber_id uuid,
  reason text default '',
  created_at timestamptz not null default now()
);

-- Migração: quem já rodou o SQL antigo ganha a coluna end_date nos bloqueios
-- (não dá erro se a coluna já existir). Bloqueios antigos, sem end_date,
-- passam a valer só o dia de início, como na versão local.
do $$
begin
  alter table blocks add column if not exists end_date text;
exception when duplicate_column then null;
end $$;
update blocks set end_date = date where end_date is null or end_date = '';

create table if not exists bookings (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references shops(id) on delete cascade,
  code text not null,
  customer_name text not null,
  phone text not null,
  service_id uuid,
  service_name text not null,
  service_price numeric not null default 0,
  barber_id uuid,
  barber_name text not null,
  date text not null,
  start_min integer not null,
  end_min integer not null,
  status text not null default 'confirmed',
  created_at timestamptz not null default now()
);

create table if not exists daily_stats (
  shop_id uuid not null references shops(id) on delete cascade,
  date text not null,
  booked integer not null default 0,
  cancelled integer not null default 0,
  rescheduled integer not null default 0,
  primary key (shop_id, date)
);

-- Índices úteis para as consultas do app
create index if not exists idx_bookings_shop_date on bookings (shop_id, date, start_min);
create index if not exists idx_bookings_phone on bookings (shop_id, phone);
create index if not exists idx_services_shop on services (shop_id, ord);
create index if not exists idx_barbers_shop on barbers (shop_id, ord);
create index if not exists idx_blocks_shop_date on blocks (shop_id, date);
create index if not exists idx_blocks_shop_end_date on blocks (shop_id, end_date);

-- Permissões: sem GRANT o anon não consegue nem ler as tabelas
-- (o erro era "permission denied for table shops"). As políticas RLS
-- acima liberam o acesso; o GRANT abaixo dá o privilégio no nível da tabela.
grant select, insert, update, delete on all tables in schema public to anon;
grant usage, select on all sequences in schema public to anon;

-- RLS ligado em todas as tabelas + políticas permissivas (anon).
-- Ver o aviso de segurança no topo deste arquivo.
alter table platform enable row level security;
alter table shops enable row level security;
alter table services enable row level security;
alter table barbers enable row level security;
alter table working_hours enable row level security;
alter table blocks enable row level security;
alter table bookings enable row level security;
alter table daily_stats enable row level security;

drop policy if exists anon_all_platform on platform;
create policy anon_all_platform on platform for all to anon using (true) with check (true);
drop policy if exists anon_all_shops on shops;
create policy anon_all_shops on shops for all to anon using (true) with check (true);
drop policy if exists anon_all_services on services;
create policy anon_all_services on services for all to anon using (true) with check (true);
drop policy if exists anon_all_barbers on barbers;
create policy anon_all_barbers on barbers for all to anon using (true) with check (true);
drop policy if exists anon_all_working_hours on working_hours;
create policy anon_all_working_hours on working_hours for all to anon using (true) with check (true);
drop policy if exists anon_all_blocks on blocks;
create policy anon_all_blocks on blocks for all to anon using (true) with check (true);
drop policy if exists anon_all_bookings on bookings;
create policy anon_all_bookings on bookings for all to anon using (true) with check (true);
drop policy if exists anon_all_daily_stats on daily_stats;
create policy anon_all_daily_stats on daily_stats for all to anon using (true) with check (true);

-- Horário por barbeiro: adiciona a coluna em projetos que já rodaram o SQL antigo
-- e troca a unicidade de (loja, dia) para (loja, dia, barbeiro)
alter table working_hours add column if not exists barber_id text default '';
do $$
declare c record;
begin
  for c in select conname from pg_constraint where conrelid = 'public.working_hours'::regclass and contype = 'u' and conname <> 'working_hours_shop_weekday_barber_key' loop
    execute 'alter table working_hours drop constraint ' || quote_ident(c.conname);
  end loop;
end $$;
alter table working_hours add constraint working_hours_shop_weekday_barber_key unique (shop_id, weekday, barber_id);
