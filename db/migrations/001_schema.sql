-- =====================================================================
-- 001 · Schema principal (Postgres 15+ com PostGIS — Neon ou Docker local)
--
-- Hierarquia: controllers (controladora) → intersections (ponto semafórico)
--             → signal_heads (foco) → events (histórico, append-only)
-- Estado atual separado do histórico: signal_head_state (1 linha por foco)
-- Casos de manutenção: incidents (abertos/fechados nas transições de status)
-- Todas as tabelas de dados têm is_simulated para nunca misturar simulado e real.
-- =====================================================================

create extension if not exists postgis;

-- ---------- Tipos ----------
create type lamp_color as enum ('red', 'yellow', 'green');

-- Status ARMAZENADO de um foco. 'no_communication' e 'unknown' são DERIVADOS
-- na leitura (heartbeat atrasado / nenhum evento) e nunca gravados.
create type head_status as enum (
  'ok',
  'flashing_yellow',   -- amarelo piscante (modo de falha/contingência)
  'lamp_failure',      -- um ou mais LEDs queimados
  'dark',              -- semáforo apagado (modo "off" informado pela controladora)
  'monitoring_fault'   -- falha do equipamento de monitoramento (nó sensor ESP32)
);

create type head_mode      as enum ('normal', 'flashing_yellow', 'off');
create type location_type  as enum ('rua', 'avenida', 'cruzamento');        -- KPIs do protótipo
create type road_hierarchy as enum ('transito_rapido', 'arterial', 'coletora', 'local'); -- priorização
create type poi_kind       as enum ('hospital', 'school');

-- ---------- Controladoras ----------
create table controllers (
  id                    uuid primary key default gen_random_uuid(),
  code                  text not null unique check (code ~ '^[A-Za-z0-9_-]{3,40}$'),
  name                  text not null,
  is_active             boolean not null default true,
  heartbeat_interval_s  integer not null default 60 check (heartbeat_interval_s between 10 and 86400),
  last_seen_at          timestamptz,   -- RECEBIMENTO da última mensagem autenticada
  last_heartbeat_at     timestamptz,   -- ORIGEM do último heartbeat
  firmware_version      text,
  last_rssi_dbm         smallint,
  is_simulated          boolean not null default false,
  notes                 text,
  created_at            timestamptz not null default now()
);

-- Chaves por controladora: guardamos só o hash; revogável.
create table controller_credentials (
  id             uuid primary key default gen_random_uuid(),
  controller_id  uuid not null references controllers(id) on delete cascade,
  key_prefix     text not null,            -- início da chave, para identificação
  key_hash       bytea not null unique,    -- sha256(chave)
  created_at     timestamptz not null default now(),
  revoked_at     timestamptz
);
create index on controller_credentials(controller_id);

-- ---------- Pontos semafóricos ----------
create table intersections (
  id              uuid primary key default gen_random_uuid(),
  code            text not null unique,
  name            text not null,                 -- ex.: "Av. Paulista × R. da Consolação"
  address         text,
  location        geography(Point, 4326) not null,
  location_type   location_type not null default 'cruzamento',
  road_hierarchy  road_hierarchy not null default 'local',
  district        text,                          -- região, para filtros
  traffic_level   smallint not null default 3 check (traffic_level between 1 and 5),
  controller_id   uuid references controllers(id) on delete set null,
  is_simulated    boolean not null default false,
  created_at      timestamptz not null default now()
);
create index intersections_location_gix on intersections using gist (location);
create index on intersections(controller_id);
create index on intersections(district);

-- ---------- Focos semafóricos ----------
create table signal_heads (
  id               uuid primary key default gen_random_uuid(),
  intersection_id  uuid not null references intersections(id) on delete cascade,
  controller_id    uuid not null references controllers(id) on delete restrict,
  code             text not null check (code ~ '^[A-Za-z0-9_-]{1,20}$'),  -- id usado no payload ("F1")
  description      text,
  lamps            lamp_color[] not null default '{red,yellow,green}',
  is_simulated     boolean not null default false,
  created_at       timestamptz not null default now(),
  unique (controller_id, code)
);
create index on signal_heads(intersection_id);

-- ---------- Histórico de eventos (append-only) ----------
create table events (
  id               bigint generated always as identity primary key,
  controller_id    uuid not null references controllers(id) on delete cascade,
  signal_head_id   uuid not null references signal_heads(id) on delete cascade,
  event_uid        text not null,                 -- gerado na controladora → idempotência
  source_ts        timestamptz not null,          -- quando aconteceu (relógio da controladora)
  received_at      timestamptz not null default now(),
  clock_synced     boolean not null default true, -- false → source_ts = received_at
  mode             head_mode not null,
  lamps            jsonb not null,                -- {"red":{"state":"ok","current_ma":180},...}
  node_ok          boolean not null default true,
  status           head_status not null,          -- status derivado deste evento
  failed_lamps     lamp_color[] not null default '{}',
  raw              jsonb not null,
  is_simulated     boolean not null default false,
  unique (controller_id, event_uid)
);
create index on events(signal_head_id, source_ts desc);
create index on events(received_at desc);
-- Escala: particionar por mês (source_ts).

-- ---------- Estado atual ----------
create table signal_head_state (
  signal_head_id   uuid primary key references signal_heads(id) on delete cascade,
  status           head_status not null,
  mode             head_mode not null,
  failed_lamps     lamp_color[] not null default '{}',
  status_since     timestamptz not null,   -- quando o status atual começou (origem)
  failing_since    timestamptz,            -- quando saiu de 'ok' (mantido se o tipo de falha mudar); null se ok
  last_source_ts   timestamptz not null,   -- evento mais recente por timestamp de ORIGEM
  last_event_id    bigint references events(id) on delete set null,
  is_simulated     boolean not null default false,
  updated_at       timestamptz not null default now()
);
create index on signal_head_state(status) where status <> 'ok';

-- ---------- Casos de falha ----------
-- 1 caso = 1 episódio: do momento em que o foco sai de 'ok' até voltar a 'ok'.
-- Se o tipo muda no meio (LED queimado → amarelo piscante), o caso continua
-- aberto (tempo de espera não zera) e "type" passa a ser o tipo atual.
create table incidents (
  id                bigint generated always as identity primary key,
  signal_head_id    uuid not null references signal_heads(id) on delete cascade,
  intersection_id   uuid not null references intersections(id) on delete cascade,
  type              head_status not null check (type <> 'ok'),
  failed_lamps      lamp_color[] not null default '{}',
  opened_at         timestamptz not null,
  closed_at         timestamptz,
  opened_event_id   bigint references events(id) on delete set null,
  closed_event_id   bigint references events(id) on delete set null,
  notes             text,
  is_simulated      boolean not null default false,
  check (closed_at is null or closed_at >= opened_at)
);
create unique index incidents_one_open_per_head on incidents(signal_head_id) where closed_at is null;
create index on incidents(opened_at) where closed_at is null;
create index on incidents(intersection_id, opened_at desc);
create index on incidents(closed_at) where closed_at is not null;

-- ---------- Heartbeats ----------
create table heartbeats (
  id                bigint generated always as identity primary key,
  controller_id     uuid not null references controllers(id) on delete cascade,
  source_ts         timestamptz not null,
  received_at       timestamptz not null default now(),
  uptime_s          bigint,
  rssi_dbm          smallint,
  firmware_version  text,
  extra             jsonb,
  is_simulated      boolean not null default false
);
create index on heartbeats(controller_id, received_at desc);
-- Escala: retenção de ~30 dias.

-- ---------- Pontos de interesse ----------
create table pois (
  id            uuid primary key default gen_random_uuid(),
  kind          poi_kind not null,
  name          text not null,
  location      geography(Point, 4326) not null,
  source        text,
  is_simulated  boolean not null default false
);
create index pois_location_gix on pois using gist (location);

-- ---------- Pesos de priorização (linha única, editável no dashboard) ----------
create table priority_weights (
  id               smallint primary key default 1 check (id = 1),
  w_time           numeric not null default 35 check (w_time >= 0),
  w_type           numeric not null default 30 check (w_type >= 0),
  w_road           numeric not null default 15 check (w_road >= 0),
  w_traffic        numeric not null default 10 check (w_traffic >= 0),
  w_poi            numeric not null default 10 check (w_poi >= 0),
  time_cap_hours   numeric not null default 24 check (time_cap_hours > 0),
  poi_radius_m     numeric not null default 300 check (poi_radius_m > 0),
  type_scores      jsonb not null default
    '{"dark":1.0,"flashing_yellow":0.9,"lamp_failure_red":0.85,"lamp_failure":0.6,"no_communication":0.4,"monitoring_fault":0.3}',
  road_scores      jsonb not null default
    '{"transito_rapido":1.0,"arterial":0.8,"coletora":0.5,"local":0.25}',
  poi_scores       jsonb not null default '{"hospital":1.0,"school":0.6}',
  updated_at       timestamptz not null default now()
);
insert into priority_weights default values;

-- ---------- Consumidores da API pública ----------
create table api_clients (
  id                  uuid primary key default gen_random_uuid(),
  name                text not null,
  key_prefix          text not null,
  key_hash            bytea not null unique,
  rate_limit_per_min  integer not null default 60 check (rate_limit_per_min > 0),
  is_active           boolean not null default true,
  created_at          timestamptz not null default now(),
  revoked_at          timestamptz
);

create table api_usage (
  client_id      uuid not null references api_clients(id) on delete cascade,
  window_start   timestamptz not null,
  request_count  integer not null default 0,
  primary key (client_id, window_start)
);
