-- Agendamento Barbearia — banco no Supabase (Postgres)
-- Como usar: no painel do Supabase, abra SQL Editor > New query,
-- cole todo este arquivo e clique em Run. Rode 1 vez só (pode rodar
-- de novo sem apagar nada: as migrações são idempotentes).
-- Depois o app (index.html) já conecta com a URL e a chave anon
-- que estão em config.js.
--
-- MODELO DE SEGURANÇA (endurecido):
-- - A chave anon NÃO lê agendamentos, estatísticas nem a tabela
--   platform (onde fica o hash do PIN do dono). Não há acesso
--   direto de escrita do navegador em nenhuma tabela de dados.
-- - Leitura pública (anon SELECT) só do necessário para agendar:
--   shops (só lojas ativas e sem as colunas sensíveis),
--   services, barbers, working_hours e blocks.
-- - Tudo que mexe em agendamento, admin ou dono passa por funções
--   RPC SECURITY DEFINER neste arquivo (rpc_*): elas validam as
--   regras no servidor e verificam o PIN por hash dentro da função,
--   sem expor a tabela platform.
-- - Trava anti-duplicidade no banco (constraint EXCLUDE em
--   bookings): dois agendamentos confirmados não podem se sobrepor
--   no mesmo barbeiro, dia e horário, nem com cliques simultâneos.
-- - O token do WhatsApp NÃO fica mais no navegador nem na tabela
--   shops: o envio é feito por Edge Function (pasta
--   supabase/functions/notify-whatsapp) com o token guardado como
--   secret do Supabase. As colunas whatsapp_token/whatsapp_phone_id
--   continuam existindo por compatibilidade, mas o app não as usa.
-- NUNCA exponha a chave secret / service_role no código ou no GitHub.

create extension if not exists pgcrypto;
create extension if not exists btree_gist;
create extension if not exists unaccent;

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
-- LEGADO: o app não usa mais essas colunas (o token agora é secret da
-- Edge Function notify-whatsapp). Mantidas por compatibilidade.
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
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'working_hours_shop_weekday_barber_key') then
    alter table working_hours add constraint working_hours_shop_weekday_barber_key unique (shop_id, weekday, barber_id);
  end if;
end $$;

-- ============================================================
-- TRAVA ANTI-DUPLICIDADE NO BANCO
-- Decisão: constraint EXCLUDE (não UNIQUE simples), porque o
-- conflito aqui é por SOBREPOSIÇÃO de intervalos, não só por
-- horário de início igual: um corte de 40 min às 10:00 ocupa até
-- 10:40, então um de 30 min às 10:30 no mesmo barbeiro também
-- conflita. O range int4range(start_min, end_min) com && cobre
-- isso. O filtro WHERE (status = 'confirmed') faz agendamentos
-- cancelados não bloquearem o horário (o horário volta a ficar
-- livre). barber_id NULL não entra no conflito (o operador =
-- nunca é verdadeiro para NULL) — o app sempre grava barbeiro,
-- então isso só afeta linhas legadas sem barbeiro.
-- Se o projeto já tiver agendamentos confirmados sobrepostos, a
-- criação da constraint falha e só aparece um NOTICE: o app
-- continua funcionando com a validação das RPCs, e a trava passa
-- a valer para os novos agendamentos depois de resolver o conflito.
-- ============================================================
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'bookings_no_overlap') then
    begin
      alter table bookings add constraint bookings_no_overlap
        exclude using gist (
          shop_id with =,
          barber_id with =,
          date with =,
          int4range(start_min, end_min) with &&
        ) where (status = 'confirmed');
    exception when others then
      raise notice 'bookings_no_overlap não criada (%). Resolva agendamentos confirmados sobrepostos e rode o SQL de novo.', SQLERRM;
    end;
  end if;
end $$;

-- ============================================================
-- PERMISSÕES MÍNIMAS (substitui o GRANT amplo + policies
-- permissivas do SQL antigo — removidos abaixo)
-- anon SELECT: só shops (lojas ativas), services, barbers,
-- working_hours e blocks — o necessário para agendar.
-- anon NÃO tem acesso a bookings, daily_stats nem platform
-- (nem leitura, nem escrita): tudo isso passa pelas RPCs.
-- As colunas sensíveis de shops (hash do PIN do admin e os
-- campos legados do token do WhatsApp) são revogadas por coluna:
-- mesmo um SELECT * em shops não as devolve ao anon.
-- ============================================================
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
-- shops: SELECT só nas colunas públicas. O hash do PIN do admin e
-- os campos legados do token do WhatsApp NUNCA são concedidos ao
-- anon (um GRANT de tabela inteira cobriria as colunas, então o
-- acesso aqui é por coluna, e um revoke por coluna não bastaria).
grant select (id, code, name, tagline, address, whatsapp, instagram, timezone, max_days_ahead, active, created_at) on shops to anon;
grant select on services, barbers, working_hours, blocks to anon;

alter table platform enable row level security;
alter table shops enable row level security;
alter table services enable row level security;
alter table barbers enable row level security;
alter table working_hours enable row level security;
alter table blocks enable row level security;
alter table bookings enable row level security;
alter table daily_stats enable row level security;

-- Remove as policies permissivas antigas (se existirem).
drop policy if exists anon_all_platform on platform;
drop policy if exists anon_all_shops on shops;
drop policy if exists anon_all_services on services;
drop policy if exists anon_all_barbers on barbers;
drop policy if exists anon_all_working_hours on working_hours;
drop policy if exists anon_all_blocks on blocks;
drop policy if exists anon_all_bookings on bookings;
drop policy if exists anon_all_daily_stats on daily_stats;

-- Leitura pública mínima. Sem policy em bookings/daily_stats/
-- platform = anon não vê nada nessas tabelas (só as RPCs, que
-- rodam como dono do banco, acessam). Em shops, a policy só
-- deixa ver lojas ativas; as colunas sensíveis nem têm GRANT
-- (ver bloco de permissões acima).
drop policy if exists anon_select_shops on shops;
create policy anon_select_shops on shops for select to anon using (active = true);
drop policy if exists anon_select_services on services;
create policy anon_select_services on services for select to anon using (true);
drop policy if exists anon_select_barbers on barbers;
create policy anon_select_barbers on barbers for select to anon using (true);
drop policy if exists anon_select_working_hours on working_hours;
create policy anon_select_working_hours on working_hours for select to anon using (true);
drop policy if exists anon_select_blocks on blocks;
create policy anon_select_blocks on blocks for select to anon using (true);

-- ============================================================
-- FUNÇÕES INTERNAS (prefixo _) — NÃO são chamáveis pelo anon
-- (EXECUTE revogado de public no fim do arquivo). Só as RPCs
-- SECURITY DEFINER abaixo as usam. Todas fixam search_path para
-- não depender do search_path de quem chama.
-- ============================================================

create or replace function _hhmm_to_min(p_hhmm text) returns integer
language sql immutable as $$
  select case when p_hhmm is null or btrim(p_hhmm) = '' then null
    else split_part(p_hhmm, ':', 1)::integer * 60 + split_part(p_hhmm, ':', 2)::integer end;
$$;

create or replace function _min_to_hhmm(p_min integer) returns text
language sql immutable as $$
  select lpad((p_min / 60)::text, 2, '0') || ':' || lpad((p_min % 60)::text, 2, '0');
$$;

-- Mesmo formato de hash do app: "sha256:" + hex (crypto.subtle).
create or replace function _sha256_pin(p_pin text) returns text
language sql immutable as $$
  select 'sha256:' || encode(digest(coalesce(p_pin, ''), 'sha256'), 'hex');
$$;

-- "Hoje" e "agora em minutos" no fuso da loja (padrão America/Sao_Paulo).
create or replace function _shop_today(p_shop_id uuid) returns date
language sql stable security definer set search_path = public, extensions as $$
  select ((now() at time zone coalesce(nullif((select timezone from shops where id = p_shop_id), ''), 'America/Sao_Paulo'))::date);
$$;

create or replace function _shop_now_min(p_shop_id uuid) returns integer
language sql stable security definer set search_path = public, extensions as $$
  select (extract(hour from (now() at time zone coalesce(nullif((select timezone from shops where id = p_shop_id), ''), 'America/Sao_Paulo')))::integer * 60
       + extract(minute from (now() at time zone coalesce(nullif((select timezone from shops where id = p_shop_id), ''), 'America/Sao_Paulo')))::integer);
$$;

create or replace function _owner_pin_ok(p_pin text) returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select exists(select 1 from platform where key = 'owner_pin_hash' and value = _sha256_pin(p_pin));
$$;

-- Aceita o PIN da loja OU o PIN master do dono (como o app já fazia).
create or replace function _admin_pin_ok(p_shop_id uuid, p_pin text) returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select exists(select 1 from shops where id = p_shop_id and admin_pin_hash = _sha256_pin(p_pin))
      or _owner_pin_ok(p_pin);
$$;

create or replace function _bump_stat(p_shop_id uuid, p_date text, p_field text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  insert into daily_stats (shop_id, date, booked, cancelled, rescheduled)
  values (p_shop_id, p_date, 0, 0, 0)
  on conflict (shop_id, date) do nothing;
  if p_field = 'booked' then
    update daily_stats set booked = booked + 1 where shop_id = p_shop_id and date = p_date;
  elsif p_field = 'cancelled' then
    update daily_stats set cancelled = cancelled + 1 where shop_id = p_shop_id and date = p_date;
  elsif p_field = 'rescheduled' then
    update daily_stats set rescheduled = rescheduled + 1 where shop_id = p_shop_id and date = p_date;
  end if;
end;
$$;

-- Validação completa de um horário no servidor. Levanta exception
-- com mensagem em português (o app mostra a mensagem ao usuário).
-- Regras: loja ativa, serviço/barbeiro válidos e ativos, duração
-- igual à do serviço, data não passada, horário de hoje com 15 min
-- de folga, dentro da antecedência do barbeiro, dia aberto com
-- horário do barbeiro (ou da loja, se ele não tiver o seu), dentro
-- do funcionamento, fora do almoço, sem bloqueio no período e sem
-- sobreposição com agendamento confirmado (a constraint EXCLUDE é
-- a segunda trava, para cliques simultâneos).
create or replace function _validate_slot(
  p_shop_id uuid, p_service_id uuid, p_barber_id uuid,
  p_date text, p_start_min integer, p_end_min integer,
  p_exclude_id uuid default null
) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
  v_svc services%rowtype;
  v_barb barbers%rowtype;
  v_today date;
  v_now_min integer;
  v_wd integer;
  v_wh working_hours%rowtype;
  v_limit integer;
  v_open integer;
  v_close integer;
  v_ls integer;
  v_le integer;
begin
  select * into v_shop from shops where id = p_shop_id;
  if v_shop.id is null then raise exception 'Barbearia não encontrada.'; end if;
  if not v_shop.active then raise exception 'Barbearia desativada.'; end if;
  select * into v_svc from services where id = p_service_id and shop_id = p_shop_id;
  if v_svc.id is null or not v_svc.active then raise exception 'Serviço inválido.'; end if;
  select * into v_barb from barbers where id = p_barber_id and shop_id = p_shop_id;
  if v_barb.id is null or not v_barb.active then raise exception 'Barbeiro inválido.'; end if;
  if p_end_min <= p_start_min then raise exception 'Horário inválido.'; end if;
  if p_end_min - p_start_min <> v_svc.duration then raise exception 'Duração inválida para o serviço.'; end if;

  v_today := _shop_today(p_shop_id);
  v_now_min := _shop_now_min(p_shop_id);
  if p_date::date < v_today then raise exception 'Data no passado.'; end if;
  if p_date::date = v_today and p_start_min <= v_now_min + 15 then raise exception 'Esse horário de hoje já passou.'; end if;

  v_limit := coalesce(v_barb.max_days_ahead, v_shop.max_days_ahead, 30);
  if p_date::date > v_today + v_limit then raise exception 'Fora do prazo de agendamento desse barbeiro.'; end if;

  v_wd := extract(dow from p_date::date)::integer;
  select * into v_wh from working_hours w
    where w.shop_id = p_shop_id and w.weekday = v_wd and coalesce(w.barber_id, '') = p_barber_id::text;
  if v_wh.id is null then
    select * into v_wh from working_hours w
      where w.shop_id = p_shop_id and w.weekday = v_wd and coalesce(w.barber_id, '') = '';
  end if;
  if v_wh.id is null or v_wh.closed or v_wh.open is null or v_wh.close is null then
    raise exception 'Loja fechada nesse dia.';
  end if;
  v_open := _hhmm_to_min(v_wh.open);
  v_close := _hhmm_to_min(v_wh.close);
  v_ls := _hhmm_to_min(v_wh.lunch_start);
  v_le := _hhmm_to_min(v_wh.lunch_end);
  if p_start_min < v_open or p_end_min > v_close then raise exception 'Fora do horário de funcionamento.'; end if;
  if v_ls is not null and v_le is not null and p_start_min < v_le and p_end_min > v_ls then
    raise exception 'Horário de almoço.';
  end if;
  if exists (select 1 from blocks b
      where b.shop_id = p_shop_id and b.date <= p_date and coalesce(b.end_date, b.date) >= p_date
        and (b.barber_id is null or b.barber_id = p_barber_id)) then
    raise exception 'Barbeiro bloqueado nesse dia.';
  end if;
  if exists (select 1 from bookings b
      where b.shop_id = p_shop_id and b.barber_id = p_barber_id and b.date = p_date
        and b.status = 'confirmed' and (p_exclude_id is null or b.id <> p_exclude_id)
        and b.start_min < p_end_min and b.end_min > p_start_min) then
    raise exception 'Esse horário já está ocupado.';
  end if;
end;
$$;

-- Horários livres de um dia, com as mesmas regras do app (passo de
-- 30 min, folga de 15 min hoje, almoço, bloqueio, antecedência do
-- barbeiro, sobreposição — sem contar o agendamento p_exclude_id,
-- usado no reagendamento). Se p_barber_id for null, vale para
-- todos os barbeiros ativos.
create or replace function _free_slots(
  p_shop_id uuid, p_service_id uuid, p_barber_id uuid, p_date text,
  p_exclude_id uuid default null
) returns table(start_min integer, end_min integer, barber_id uuid, barber_name text)
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  v_svc services%rowtype;
  v_today date;
  v_now_min integer;
  v_wd integer;
  v_limit integer;
  v_barb barbers%rowtype;
  v_wh working_hours%rowtype;
  v_open integer;
  v_close integer;
  v_ls integer;
  v_le integer;
  v_start integer;
  v_end integer;
begin
  select * into v_svc from services where id = p_service_id and shop_id = p_shop_id;
  if v_svc.id is null or not v_svc.active then return; end if;
  v_today := _shop_today(p_shop_id);
  v_now_min := _shop_now_min(p_shop_id);
  if p_date::date < v_today then return; end if;
  v_wd := extract(dow from p_date::date)::integer;
  for v_barb in select * from barbers b
      where b.shop_id = p_shop_id and b.active
        and (p_barber_id is null or b.id = p_barber_id)
      order by b.ord loop
    v_limit := coalesce(v_barb.max_days_ahead, (select max_days_ahead from shops where id = p_shop_id), 30);
    if p_date::date > v_today + v_limit then continue; end if;
    select * into v_wh from working_hours w
      where w.shop_id = p_shop_id and w.weekday = v_wd and coalesce(w.barber_id, '') = v_barb.id::text;
    if v_wh.id is null then
      select * into v_wh from working_hours w
        where w.shop_id = p_shop_id and w.weekday = v_wd and coalesce(w.barber_id, '') = '';
    end if;
    if v_wh.id is null or v_wh.closed or v_wh.open is null or v_wh.close is null then continue; end if;
    v_open := _hhmm_to_min(v_wh.open);
    v_close := _hhmm_to_min(v_wh.close);
    v_ls := _hhmm_to_min(v_wh.lunch_start);
    v_le := _hhmm_to_min(v_wh.lunch_end);
    if exists (select 1 from blocks b
        where b.shop_id = p_shop_id and b.date <= p_date and coalesce(b.end_date, b.date) >= p_date
          and (b.barber_id is null or b.barber_id = v_barb.id)) then continue; end if;
    v_start := v_open;
    while v_start + v_svc.duration <= v_close loop
      v_end := v_start + v_svc.duration;
      if not (p_date::date = v_today and v_start <= v_now_min + 15)
        and not (v_ls is not null and v_le is not null and v_start < v_le and v_end > v_ls)
        and not exists (select 1 from bookings b
          where b.shop_id = p_shop_id and b.barber_id = v_barb.id and b.date = p_date
            and b.status = 'confirmed' and (p_exclude_id is null or b.id <> p_exclude_id)
            and b.start_min < v_end and b.end_min > v_start) then
        start_min := v_start;
        end_min := v_end;
        barber_id := v_barb.id;
        barber_name := v_barb.name;
        return next;
      end if;
      v_start := v_start + 30;
    end loop;
  end loop;
end;
$$;

-- Insere um agendamento já validado (com trava de concorrência por
-- barbeiro+dia e a constraint EXCLUDE como segunda trava). Usado
-- pela criação do cliente e pela marcação manual do admin.
create or replace function _insert_booking(
  p_shop_id uuid, p_service_id uuid, p_barber_id uuid, p_date text,
  p_start_min integer, p_customer_name text, p_phone text
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
  v_svc services%rowtype;
  v_barb barbers%rowtype;
  v_start integer;
  v_end integer;
  v_id uuid;
  v_code text;
  v_phone text;
begin
  select * into v_shop from shops where id = p_shop_id;
  if v_shop.id is null or not v_shop.active then raise exception 'Barbearia não encontrada.'; end if;
  select * into v_svc from services where id = p_service_id and shop_id = p_shop_id;
  if v_svc.id is null or not v_svc.active then raise exception 'Serviço inválido.'; end if;
  select * into v_barb from barbers where id = p_barber_id and shop_id = p_shop_id;
  if v_barb.id is null or not v_barb.active then raise exception 'Barbeiro inválido.'; end if;
  if btrim(coalesce(p_customer_name, '')) = '' then raise exception 'Informe o nome.'; end if;
  v_phone := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  if v_phone = '' then raise exception 'Informe o WhatsApp.'; end if;
  v_start := p_start_min;
  v_end := p_start_min + v_svc.duration;
  -- Trava por barbeiro+dia: dois pedidos ao mesmo tempo esperam
  -- um ao outro aqui, então a validação + inserção não se cruzam.
  perform pg_advisory_xact_lock(hashtext(p_shop_id::text || p_barber_id::text || p_date));
  perform _validate_slot(p_shop_id, p_service_id, p_barber_id, p_date, v_start, v_end);
  v_id := gen_random_uuid();
  v_code := upper(substr(encode(gen_random_bytes(3), 'hex'), 1, 6));
  while exists (select 1 from bookings where shop_id = p_shop_id and code = v_code) loop
    v_code := upper(substr(encode(gen_random_bytes(3), 'hex'), 1, 6));
  end loop;
  begin
    insert into bookings (id, shop_id, code, customer_name, phone, service_id, service_name, service_price, barber_id, barber_name, date, start_min, end_min, status)
    values (v_id, p_shop_id, v_code, btrim(p_customer_name), v_phone, v_svc.id, v_svc.name, v_svc.price, v_barb.id, v_barb.name, p_date, v_start, v_end, 'confirmed');
  exception when exclusion_violation then
    raise exception 'Esse horário já está ocupado.';
  end;
  perform _bump_stat(p_shop_id, _shop_today(p_shop_id)::text, 'booked');
  return jsonb_build_object('ok', true, 'id', v_id, 'code', v_code,
    'barber_id', v_barb.id, 'barber_name', v_barb.name, 'date', p_date,
    'start', _min_to_hhmm(v_start), 'end', _min_to_hhmm(v_end));
end;
$$;

-- ============================================================
-- RPCs PÚBLICAS (prefixo rpc_) — chamadas pelo app via
-- supabase.rpc(). São SECURITY DEFINER (rodam como dono do
-- banco e furam o RLS), mas cada uma só faz o que precisa e
-- verifica PIN por hash dentro da função quando é ação de
-- admin/dono. O anon tem EXECUTE só nelas (ver fim do arquivo).
-- ============================================================

create or replace function rpc_owner_exists() returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select jsonb_build_object('exists', exists(select 1 from platform where key = 'owner_pin_hash'));
$$;

-- Define o PIN do dono SÓ se ainda não existir um (o app mostra
-- a tela de login quando já existe; ninguém redefine por cima).
create or replace function rpc_owner_setup(p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  if exists (select 1 from platform where key = 'owner_pin_hash') then
    raise exception 'PIN do dono já definido.';
  end if;
  if p_pin is null or length(btrim(p_pin)) < 4 then
    raise exception 'PIN do dono precisa ter ao menos 4 dígitos.';
  end if;
  insert into platform (key, value) values ('owner_pin_hash', _sha256_pin(p_pin));
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function rpc_owner_login(p_pin text) returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select jsonb_build_object('ok', _owner_pin_ok(p_pin));
$$;

create or replace function rpc_admin_login(p_shop_code text, p_pin text) returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select jsonb_build_object(
    'ok', coalesce((select _admin_pin_ok(s.id, p_pin) from shops s where s.code = p_shop_code), false),
    'master', _owner_pin_ok(p_pin));
$$;

-- Cria o agendamento com validação total no servidor. Se o
-- barbeiro for null ("Sem preferência"), o servidor escolhe o
-- primeiro barbeiro livre (por ordem), como o app fazia.
create or replace function rpc_create_booking(
  p_shop_code text, p_customer_name text, p_phone text,
  p_service_id uuid, p_barber_id uuid, p_date text, p_start_min integer
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
  v_barb barbers%rowtype;
  v_found boolean := false;
begin
  select * into v_shop from shops where code = p_shop_code;
  if v_shop.id is null or not v_shop.active then raise exception 'Barbearia não encontrada.'; end if;
  if p_barber_id is not null then
    return _insert_booking(v_shop.id, p_service_id, p_barber_id, p_date, p_start_min, p_customer_name, p_phone);
  end if;
  for v_barb in select * from barbers where shop_id = v_shop.id and active order by ord loop
    if exists (select 1 from _free_slots(v_shop.id, p_service_id, v_barb.id, p_date, null) s where s.start_min = p_start_min) then
      v_found := true;
      exit;
    end if;
  end loop;
  if not v_found then raise exception 'Esse horário acabou de ser ocupado. Escolha outro horário.'; end if;
  return _insert_booking(v_shop.id, p_service_id, v_barb.id, p_date, p_start_min, p_customer_name, p_phone);
end;
$$;

-- "Meus horários": só os agendamentos confirmados daquele
-- WhatsApp, a partir de hoje. O telefone é a "senha" aqui — o
-- anon nunca lista agendamentos de outra pessoa.
create or replace function rpc_my_bookings(p_shop_code text, p_phone text) returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id, 'code', b.code, 'customer_name', b.customer_name, 'phone', b.phone,
      'service_id', b.service_id, 'service_name', b.service_name, 'service_price', b.service_price,
      'barber_id', b.barber_id, 'barber_name', b.barber_name, 'date', b.date,
      'start', _min_to_hhmm(b.start_min), 'end', _min_to_hhmm(b.end_min), 'status', b.status)
    order by b.date, b.start_min), '[]'::jsonb)
  from bookings b
  join shops s on s.id = b.shop_id
  where s.code = p_shop_code
    and b.phone = regexp_replace(coalesce(p_phone, ''), '\D', '', 'g')
    and b.status = 'confirmed'
    and b.date >= _shop_today(s.id)::text;
$$;

create or replace function rpc_cancel_booking(p_booking_id uuid, p_phone text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_b bookings%rowtype;
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
begin
  select * into v_b from bookings where id = p_booking_id;
  if v_b.id is null or v_b.phone <> v_phone then raise exception 'Agendamento não encontrado.'; end if;
  if v_b.status <> 'confirmed' then raise exception 'Esse agendamento já não está ativo.'; end if;
  update bookings set status = 'cancelled' where id = p_booking_id;
  perform _bump_stat(v_b.shop_id, _shop_today(v_b.shop_id)::text, 'cancelled');
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function rpc_reschedule_booking(p_booking_id uuid, p_phone text, p_date text, p_start_min integer) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_b bookings%rowtype;
  v_svc services%rowtype;
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_start integer;
  v_end integer;
begin
  select * into v_b from bookings where id = p_booking_id;
  if v_b.id is null or v_b.phone <> v_phone then raise exception 'Agendamento não encontrado.'; end if;
  if v_b.status <> 'confirmed' then raise exception 'Esse agendamento já não está ativo.'; end if;
  select * into v_svc from services where id = v_b.service_id and shop_id = v_b.shop_id;
  if v_svc.id is null then raise exception 'Serviço inválido.'; end if;
  v_start := p_start_min;
  v_end := p_start_min + v_svc.duration;
  perform pg_advisory_xact_lock(hashtext(v_b.shop_id::text || v_b.barber_id::text || p_date));
  perform _validate_slot(v_b.shop_id, v_b.service_id, v_b.barber_id, p_date, v_start, v_end, p_booking_id);
  begin
    update bookings set date = p_date, start_min = v_start, end_min = v_end where id = p_booking_id;
  exception when exclusion_violation then
    raise exception 'Esse horário já está ocupado.';
  end;
  perform _bump_stat(v_b.shop_id, _shop_today(v_b.shop_id)::text, 'rescheduled');
  return jsonb_build_object('ok', true, 'id', v_b.id, 'date', p_date,
    'start', _min_to_hhmm(v_start), 'end', _min_to_hhmm(v_end));
end;
$$;

-- Dias (próximos 14, dentro do limite do barbeiro) com ao menos
-- um horário livre. O app só cria botão para esses dias.
create or replace function rpc_days_with_slots(p_shop_code text, p_service_id uuid, p_barber_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
  v_today date;
  v_out jsonb := '[]'::jsonb;
  v_d date;
  v_i integer;
begin
  select * into v_shop from shops where code = p_shop_code;
  if v_shop.id is null or not v_shop.active then return '[]'::jsonb; end if;
  v_today := _shop_today(v_shop.id);
  for v_i in 0..13 loop
    v_d := v_today + v_i;
    if exists (select 1 from _free_slots(v_shop.id, p_service_id, p_barber_id, v_d::text, null) limit 1) then
      v_out := v_out || jsonb_build_array(v_d::text);
    end if;
  end loop;
  return v_out;
end;
$$;

-- Horários livres de um dia (para "Sem preferência", de todos os
-- barbeiros). p_exclude_id ignora um agendamento (reagendamento).
create or replace function rpc_free_slots(
  p_shop_code text, p_service_id uuid, p_date text,
  p_barber_id uuid default null, p_exclude_id uuid default null
) returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'start', _min_to_hhmm(s.start_min), 'end', _min_to_hhmm(s.end_min),
      'barber_id', s.barber_id, 'barber_name', s.barber_name)
    order by s.barber_name, s.start_min), '[]'::jsonb)
  from shops sh, _free_slots(sh.id, p_service_id, p_barber_id, p_date, p_exclude_id) s
  where sh.code = p_shop_code;
$$;

-- Lista do dia do barbeiro (com PIN da loja ou PIN master do dono):
-- só hoje, só confirmados. O PIN é verificado dentro da função;
-- sem PIN (ou com PIN errado) a função recusa e não devolve nada.
drop function if exists rpc_today_list(text, uuid);
create or replace function rpc_today_list(p_shop_code text, p_barber_id uuid, p_pin text) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
begin
  select * into v_shop from shops where code = p_shop_code;
  if v_shop.id is null then raise exception 'Barbearia não encontrada.'; end if;
  if not _admin_pin_ok(v_shop.id, p_pin) then raise exception 'PIN incorreto.'; end if;
  return (select jsonb_build_object(
    'barber_name', (select name from barbers where id = p_barber_id),
    'barber_phone', coalesce((select phone from barbers where id = p_barber_id), ''),
    'date', _shop_today(sh.id)::text,
    'bookings', coalesce(jsonb_agg(jsonb_build_object(
        'id', b.id, 'customer_name', b.customer_name, 'service_name', b.service_name,
        'start', _min_to_hhmm(b.start_min), 'end', _min_to_hhmm(b.end_min))
      order by b.start_min) filter (where b.id is not null), '[]'::jsonb))
  from shops sh
  left join bookings b on b.shop_id = sh.id and b.barber_id = p_barber_id
    and b.date = _shop_today(sh.id)::text and b.status = 'confirmed'
  where sh.code = p_shop_code
  group by sh.id);
end;
$$;

-- Próximos agendamentos do barbeiro (a partir de amanhã, máx. 60).
-- Também exige o PIN da loja ou o PIN master, como a lista do dia.
drop function if exists rpc_upcoming(text, uuid);
create or replace function rpc_upcoming(p_shop_code text, p_barber_id uuid, p_pin text) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
begin
  select * into v_shop from shops where code = p_shop_code;
  if v_shop.id is null then raise exception 'Barbearia não encontrada.'; end if;
  if not _admin_pin_ok(v_shop.id, p_pin) then raise exception 'PIN incorreto.'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id, 'customer_name', b.customer_name, 'service_name', b.service_name,
      'start', _min_to_hhmm(b.start_min), 'end', _min_to_hhmm(b.end_min), 'date', b.date)
    order by b.date, b.start_min), '[]'::jsonb)
  from bookings b
  join shops s on s.id = b.shop_id
  where s.code = p_shop_code and b.barber_id = p_barber_id
    and b.status = 'confirmed' and b.date > _shop_today(s.id)::text
  limit 60);
end;
$$;

-- Limpeza automática: apaga cancelados e agendamentos com mais de
-- 90 dias (de todas as lojas) e registra a última limpeza. É
-- seguro chamar sem PIN: só apaga o que o app apagaria de todo
-- jeito todo dia. O app chama ao abrir e o dono chama pelo botão.
create or replace function rpc_cleanup() returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_cutoff text := ((now() at time zone 'America/Sao_Paulo')::date - 90)::text;
  v_old integer;
  v_cancelled integer;
begin
  delete from bookings where date < v_cutoff;
  get diagnostics v_old = row_count;
  delete from bookings where status = 'cancelled';
  get diagnostics v_cancelled = row_count;
  insert into platform (key, value) values ('last_cleanup', to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
  on conflict (key) do update set value = excluded.value;
  return jsonb_build_object('ok', true, 'deleted_old', v_old, 'deleted_cancelled', v_cancelled);
end;
$$;

-- ============================================================
-- RPCs DE ADMIN (PIN da loja ou PIN master) E DE DONO
-- ============================================================

-- Pacote completo do painel do admin (uma só chamada, como o
-- app já fazia com várias consultas). Não devolve hash de PIN
-- nem token do WhatsApp.
create or replace function rpc_admin_data(p_shop_code text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
  v_today date;
  v_yesterday text;
  v_out jsonb;
begin
  select * into v_shop from shops where code = p_shop_code;
  if v_shop.id is null then raise exception 'Barbearia não encontrada.'; end if;
  if not _admin_pin_ok(v_shop.id, p_pin) then raise exception 'PIN incorreto.'; end if;
  v_today := _shop_today(v_shop.id);
  v_yesterday := (v_today - 1)::text;
  select jsonb_build_object(
    'master', _owner_pin_ok(p_pin),
    'shop', jsonb_build_object('id', v_shop.id, 'code', v_shop.code, 'name', v_shop.name,
      'tagline', v_shop.tagline, 'address', v_shop.address, 'whatsapp', v_shop.whatsapp,
      'instagram', v_shop.instagram, 'timezone', v_shop.timezone, 'max_days_ahead', v_shop.max_days_ahead, 'active', v_shop.active),
    'services', coalesce((select jsonb_agg(row_to_json(s) order by s.ord) from services s where s.shop_id = v_shop.id), '[]'::jsonb),
    'barbers', coalesce((select jsonb_agg(row_to_json(b) order by b.ord) from barbers b where b.shop_id = v_shop.id), '[]'::jsonb),
    'hours', coalesce((select jsonb_agg(row_to_json(h) order by h.weekday) from working_hours h where h.shop_id = v_shop.id), '[]'::jsonb),
    'blocks', coalesce((select jsonb_agg(row_to_json(k) order by k.date) from blocks k where k.shop_id = v_shop.id and coalesce(k.end_date, k.date) >= v_today::text), '[]'::jsonb),
    'bookings', coalesce((select jsonb_agg(jsonb_build_object(
        'id', b.id, 'code', b.code, 'customer_name', b.customer_name, 'phone', b.phone,
        'service_id', b.service_id, 'service_name', b.service_name, 'service_price', b.service_price,
        'barber_id', b.barber_id, 'barber_name', b.barber_name, 'date', b.date,
        'start', _min_to_hhmm(b.start_min), 'end', _min_to_hhmm(b.end_min), 'status', b.status)
      order by b.date, b.start_min)
      from bookings b where b.shop_id = v_shop.id and b.date >= (v_today - 1)::text), '[]'::jsonb),
    'yesterday', jsonb_build_object('date', v_yesterday,
      'booked', coalesce((select booked from daily_stats where shop_id = v_shop.id and date = v_yesterday), 0),
      'cancelled', coalesce((select cancelled from daily_stats where shop_id = v_shop.id and date = v_yesterday), 0),
      'rescheduled', coalesce((select rescheduled from daily_stats where shop_id = v_shop.id and date = v_yesterday), 0)),
    'last_cleanup', (select value from platform where key = 'last_cleanup')
  ) into v_out;
  return v_out;
end;
$$;

-- Criar ou editar serviço (com id = editar, sem id = criar).
create or replace function rpc_admin_service(p_shop_code text, p_pin text, p_service jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
  v_id uuid := nullif(p_service->>'id', '')::uuid;
begin
  select * into v_shop from shops where code = p_shop_code;
  if v_shop.id is null then raise exception 'Barbearia não encontrada.'; end if;
  if not _admin_pin_ok(v_shop.id, p_pin) then raise exception 'PIN incorreto.'; end if;
  if v_id is null then
    v_id := gen_random_uuid();
    insert into services (id, shop_id, name, price, duration, description, active, ord)
    values (v_id, v_shop.id, p_service->>'name', coalesce((p_service->>'price')::numeric, 0),
      coalesce((p_service->>'duration')::integer, 30), coalesce(p_service->>'description', ''), true,
      coalesce((p_service->>'ord')::integer, 99));
  else
    update services set name = p_service->>'name', price = coalesce((p_service->>'price')::numeric, 0),
      duration = coalesce((p_service->>'duration')::integer, 30)
      where id = v_id and shop_id = v_shop.id;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

-- Criar ou editar barbeiro (com id = editar, sem id = criar).
create or replace function rpc_admin_barber(p_shop_code text, p_pin text, p_barber jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
  v_id uuid := nullif(p_barber->>'id', '')::uuid;
begin
  select * into v_shop from shops where code = p_shop_code;
  if v_shop.id is null then raise exception 'Barbearia não encontrada.'; end if;
  if not _admin_pin_ok(v_shop.id, p_pin) then raise exception 'PIN incorreto.'; end if;
  if v_id is null then
    v_id := gen_random_uuid();
    insert into barbers (id, shop_id, name, specialty, phone, color, max_days_ahead, active, ord)
    values (v_id, v_shop.id, p_barber->>'name', coalesce(p_barber->>'specialty', ''),
      coalesce(p_barber->>'phone', ''), '#f59e0b',
      coalesce((p_barber->>'max_days_ahead')::integer, 30), true,
      coalesce((p_barber->>'ord')::integer, 99));
  else
    update barbers set name = coalesce(p_barber->>'name', name),
      specialty = coalesce(p_barber->>'specialty', specialty),
      phone = coalesce(p_barber->>'phone', phone),
      max_days_ahead = coalesce((p_barber->>'max_days_ahead')::integer, max_days_ahead)
      where id = v_id and shop_id = v_shop.id;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

-- Excluir serviço, barbeiro ou bloqueio (só esses três tipos).
create or replace function rpc_admin_delete(p_shop_code text, p_pin text, p_kind text, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
begin
  select * into v_shop from shops where code = p_shop_code;
  if v_shop.id is null then raise exception 'Barbearia não encontrada.'; end if;
  if not _admin_pin_ok(v_shop.id, p_pin) then raise exception 'PIN incorreto.'; end if;
  if p_kind = 'services' then
    delete from services where id = p_id and shop_id = v_shop.id;
  elsif p_kind = 'barbers' then
    delete from barbers where id = p_id and shop_id = v_shop.id;
  elsif p_kind = 'blocks' then
    delete from blocks where id = p_id and shop_id = v_shop.id;
  else
    raise exception 'Tipo inválido.';
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- Salvar horário de um dia (da loja ou de um barbeiro).
create or replace function rpc_admin_hours(
  p_shop_code text, p_pin text, p_weekday integer, p_barber_id text, p_vals jsonb
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
  v_bid text := coalesce(nullif(p_barber_id, ''), '');
begin
  select * into v_shop from shops where code = p_shop_code;
  if v_shop.id is null then raise exception 'Barbearia não encontrada.'; end if;
  if not _admin_pin_ok(v_shop.id, p_pin) then raise exception 'PIN incorreto.'; end if;
  insert into working_hours (id, shop_id, barber_id, weekday, open, close, lunch_start, lunch_end, closed)
  values (gen_random_uuid(), v_shop.id, v_bid, p_weekday,
    nullif(p_vals->>'open', ''), nullif(p_vals->>'close', ''),
    nullif(p_vals->>'lunch_start', ''), nullif(p_vals->>'lunch_end', ''),
    coalesce((p_vals->>'closed')::boolean, false))
  on conflict (shop_id, weekday, barber_id) do update set
    open = excluded.open, close = excluded.close,
    lunch_start = excluded.lunch_start, lunch_end = excluded.lunch_end, closed = excluded.closed;
  return jsonb_build_object('ok', true);
end;
$$;

-- Criar bloqueio (com data de início e fim).
create or replace function rpc_admin_block(p_shop_code text, p_pin text, p_block jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
  v_id uuid := gen_random_uuid();
begin
  select * into v_shop from shops where code = p_shop_code;
  if v_shop.id is null then raise exception 'Barbearia não encontrada.'; end if;
  if not _admin_pin_ok(v_shop.id, p_pin) then raise exception 'PIN incorreto.'; end if;
  insert into blocks (id, shop_id, date, end_date, barber_id, reason)
  values (v_id, v_shop.id, p_block->>'date',
    coalesce(nullif(p_block->>'end_date', ''), p_block->>'date'),
    nullif(p_block->>'barber_id', '')::uuid, coalesce(p_block->>'reason', ''));
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

-- Salvar dados da loja (nome, WhatsApp geral, antecedência).
-- NÃO aceita whatsapp_token/whatsapp_phone_id: o token do
-- WhatsApp agora é secret da Edge Function, nunca vem do navegador.
create or replace function rpc_admin_shop_settings(p_shop_code text, p_pin text, p_settings jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
begin
  select * into v_shop from shops where code = p_shop_code;
  if v_shop.id is null then raise exception 'Barbearia não encontrada.'; end if;
  if not _admin_pin_ok(v_shop.id, p_pin) then raise exception 'PIN incorreto.'; end if;
  update shops set name = coalesce(p_settings->>'name', name),
    whatsapp = coalesce(p_settings->>'whatsapp', whatsapp),
    max_days_ahead = coalesce((p_settings->>'max_days_ahead')::integer, max_days_ahead)
    where id = v_shop.id;
  return jsonb_build_object('ok', true);
end;
$$;

-- Trocar o PIN do admin (exige o PIN atual; o PIN master também vale).
create or replace function rpc_admin_change_pin(p_shop_code text, p_pin text, p_new_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
begin
  select * into v_shop from shops where code = p_shop_code;
  if v_shop.id is null then raise exception 'Barbearia não encontrada.'; end if;
  if not _admin_pin_ok(v_shop.id, p_pin) then raise exception 'PIN atual incorreto.'; end if;
  if p_new_pin is null or length(btrim(p_new_pin)) < 4 then
    raise exception 'O novo PIN precisa ter ao menos 4 dígitos.';
  end if;
  update shops set admin_pin_hash = _sha256_pin(p_new_pin) where id = v_shop.id;
  return jsonb_build_object('ok', true);
end;
$$;

-- Marcar manualmente (admin): mesma validação do agendamento do cliente.
create or replace function rpc_admin_manual_book(p_shop_code text, p_pin text, p_booking jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_shop shops%rowtype;
begin
  select * into v_shop from shops where code = p_shop_code;
  if v_shop.id is null then raise exception 'Barbearia não encontrada.'; end if;
  if not _admin_pin_ok(v_shop.id, p_pin) then raise exception 'PIN incorreto.'; end if;
  return _insert_booking(v_shop.id, (p_booking->>'service_id')::uuid, (p_booking->>'barber_id')::uuid,
    p_booking->>'date', (p_booking->>'start_min')::integer,
    p_booking->>'customer_name', p_booking->>'phone');
end;
$$;

-- Lista de lojas do dono (sem hashes) + última limpeza.
create or replace function rpc_owner_shops(p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not _owner_pin_ok(p_pin) then raise exception 'PIN incorreto.'; end if;
  return jsonb_build_object(
    'last_cleanup', (select value from platform where key = 'last_cleanup'),
    'shops', coalesce((select jsonb_agg(jsonb_build_object(
        'id', s.id, 'code', s.code, 'name', s.name, 'active', s.active) order by s.name)
      from shops s), '[]'::jsonb));
end;
$$;

-- Criar loja (dono): com horários padrão e, se pedido, serviços
-- e barbeiros de exemplo — igual ao app fazia no navegador.
create or replace function rpc_owner_create_shop(p_pin text, p_shop jsonb, p_template boolean default true) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_id uuid := gen_random_uuid();
  v_code text;
  v_name text := btrim(p_shop->>'name');
  v_n integer := 2;
  v_slug text;
  v_wd integer;
  v_o text;
  v_c text;
begin
  if not _owner_pin_ok(p_pin) then raise exception 'PIN incorreto.'; end if;
  if v_name = '' or v_name is null then raise exception 'Nome da barbearia obrigatório.'; end if;
  if p_shop->>'admin_pin' is null or length(btrim(p_shop->>'admin_pin')) < 4 then
    raise exception 'PIN inicial do admin precisa ter ao menos 4 dígitos.';
  end if;
  v_slug := regexp_replace(lower(unaccent(v_name)), '[^a-z0-9]+', '-', 'g');
  v_slug := btrim(v_slug, '-');
  if v_slug = '' then v_slug := 'barbearia'; end if;
  v_code := coalesce(nullif(btrim(p_shop->>'code'), ''), v_slug);
  while exists (select 1 from shops where code = v_code) loop
    v_code := v_slug || '-' || v_n;
    v_n := v_n + 1;
  end loop;
  insert into shops (id, code, name, admin_pin_hash, max_days_ahead)
  values (v_id, v_code, v_name, _sha256_pin(p_shop->>'admin_pin'), 30);
  for v_wd in 0..6 loop
    if v_wd = 0 then v_o := null; v_c := null;
    elsif v_wd = 6 then v_o := '09:00'; v_c := '17:00';
    else v_o := '09:00'; v_c := '19:00'; end if;
    insert into working_hours (id, shop_id, weekday, open, close, lunch_start, lunch_end, closed)
    values (gen_random_uuid(), v_id, v_wd, v_o, v_c,
      case when v_wd = 0 then null else '12:00' end,
      case when v_wd = 0 then null else '13:00' end, v_wd = 0);
  end loop;
  if coalesce(p_template, true) then
    insert into services (id, shop_id, name, price, duration, ord)
    values (gen_random_uuid(), v_id, 'Corte social', 45, 40, 0),
           (gen_random_uuid(), v_id, 'Degradê', 50, 40, 1),
           (gen_random_uuid(), v_id, 'Barba', 35, 30, 2),
           (gen_random_uuid(), v_id, 'Corte + Barba', 75, 70, 3),
           (gen_random_uuid(), v_id, 'Sobrancelha', 20, 15, 4),
           (gen_random_uuid(), v_id, 'Pigmentação', 60, 45, 5);
    insert into barbers (id, shop_id, name, specialty, ord)
    values (gen_random_uuid(), v_id, 'Barbeiro 1', 'Cortes clássicos', 0),
           (gen_random_uuid(), v_id, 'Barbeiro 2', 'Degradê e barba', 1);
  end if;
  return jsonb_build_object('ok', true, 'id', v_id, 'code', v_code);
end;
$$;

-- Ações do dono numa loja: deactivate / reactivate / reset / delete.
create or replace function rpc_owner_shop_action(p_pin text, p_shop_id uuid, p_action text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not _owner_pin_ok(p_pin) then raise exception 'PIN incorreto.'; end if;
  if p_action = 'deactivate' then
    update shops set active = false where id = p_shop_id;
  elsif p_action = 'reactivate' then
    update shops set active = true where id = p_shop_id;
  elsif p_action = 'reset' then
    delete from bookings where shop_id = p_shop_id;
    delete from blocks where shop_id = p_shop_id;
    delete from services where shop_id = p_shop_id;
    delete from barbers where shop_id = p_shop_id;
    delete from daily_stats where shop_id = p_shop_id;
  elsif p_action = 'delete' then
    delete from shops where id = p_shop_id;
  else
    raise exception 'Ação inválida.';
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- ============================================================
-- QUEM PODE CHAMAR O QUÊ
-- Funções internas (_*): ninguém chama direto (só as RPCs, que
-- rodam como dono do banco). RPCs (rpc_*): o anon pode chamar —
-- a autorização (PIN) é verificada dentro de cada uma.
-- ============================================================
revoke execute on function _hhmm_to_min(text) from public;
revoke execute on function _min_to_hhmm(integer) from public;
revoke execute on function _sha256_pin(text) from public;
revoke execute on function _shop_today(uuid) from public;
revoke execute on function _shop_now_min(uuid) from public;
revoke execute on function _owner_pin_ok(text) from public;
revoke execute on function _admin_pin_ok(uuid, text) from public;
revoke execute on function _bump_stat(uuid, text, text) from public;
revoke execute on function _validate_slot(uuid, uuid, uuid, text, integer, integer, uuid) from public;
revoke execute on function _free_slots(uuid, uuid, uuid, text, uuid) from public;
revoke execute on function _insert_booking(uuid, uuid, uuid, text, integer, text, text) from public;

grant execute on function rpc_owner_exists() to anon;
grant execute on function rpc_owner_setup(text) to anon;
grant execute on function rpc_owner_login(text) to anon;
grant execute on function rpc_admin_login(text, text) to anon;
grant execute on function rpc_create_booking(text, text, text, uuid, uuid, text, integer) to anon;
grant execute on function rpc_my_bookings(text, text) to anon;
grant execute on function rpc_cancel_booking(uuid, text) to anon;
grant execute on function rpc_reschedule_booking(uuid, text, text, integer) to anon;
grant execute on function rpc_days_with_slots(text, uuid, uuid) to anon;
grant execute on function rpc_free_slots(text, uuid, text, uuid, uuid) to anon;
grant execute on function rpc_today_list(text, uuid, text) to anon;
grant execute on function rpc_upcoming(text, uuid, text) to anon;
grant execute on function rpc_cleanup() to anon;
grant execute on function rpc_admin_data(text, text) to anon;
grant execute on function rpc_admin_service(text, text, jsonb) to anon;
grant execute on function rpc_admin_barber(text, text, jsonb) to anon;
grant execute on function rpc_admin_delete(text, text, text, uuid) to anon;
grant execute on function rpc_admin_hours(text, text, integer, text, jsonb) to anon;
grant execute on function rpc_admin_block(text, text, jsonb) to anon;
grant execute on function rpc_admin_shop_settings(text, text, jsonb) to anon;
grant execute on function rpc_admin_change_pin(text, text, text) to anon;
grant execute on function rpc_admin_manual_book(text, text, jsonb) to anon;
grant execute on function rpc_owner_shops(text) to anon;
grant execute on function rpc_owner_create_shop(text, jsonb, boolean) to anon;
grant execute on function rpc_owner_shop_action(text, uuid, text) to anon;
