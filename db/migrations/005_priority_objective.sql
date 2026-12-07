-- =====================================================================
-- 005 — Critério de prioridade só com dados objetivos
--
-- Antes: tempo em falha, tipo de falha, hierarquia da via, nível de
-- tráfego (1–5, subjetivo) e hospitais/escolas próximos.
-- Agora (pesos padrão, somam 100):
--   tempo em falha          40  automático       min(horas / time_cap_hours, 1)
--   classificação viária    25  cadastro         nota por classe (CET, portaria DSV.G 018/19)
--   linhas de ônibus        20  cadastro         min(linhas / bus_cap, 1)       (GTFS SPTrans)
--   reincidência            15  automático       min(casos encerrados no ponto nos últimos
--                                                     recurrence_days dias / recurrence_cap, 1)
-- O tipo de falha continua decidindo QUEM recebe nota (só apagado, amarelo
-- piscante e LED queimado; ok, sem dados, sem comunicação e falha do sensor
-- ficam sem nota), mas não muda a ordem entre os pontos em falha.
-- =====================================================================

-- A view depende das colunas que saem; é recriada no fim.
drop view if exists v_intersection_status;

-- ---------- Ponto semafórico: sai o tráfego 1–5, entra o nº de linhas de ônibus ----------
alter table intersections
  add column bus_lines integer not null default 0 check (bus_lines between 0 and 500);
comment on column intersections.bus_lines is
  'Linhas de ônibus que passam pelo cruzamento (contagem; fonte: GTFS da SPTrans ou consulta no mapa)';
alter table intersections drop column traffic_level;
comment on column intersections.road_hierarchy is
  'Classificação viária da CET (portaria DSV.G 018/19, camada "Classificação Viária CET" do GeoSampa)';

-- ---------- Hospitais e escolas deixam de existir no critério ----------
drop table if exists pois;
drop type if exists poi_kind;

-- ---------- Pesos ----------
alter table priority_weights
  add column w_bus            numeric not null default 20 check (w_bus >= 0),
  add column w_recurrence     numeric not null default 15 check (w_recurrence >= 0),
  add column bus_cap          numeric not null default 20 check (bus_cap > 0),
  add column recurrence_cap   numeric not null default 3  check (recurrence_cap > 0),
  add column recurrence_days  integer not null default 30 check (recurrence_days between 1 and 365);

alter table priority_weights
  drop column w_type,
  drop column w_traffic,
  drop column w_poi,
  drop column poi_radius_m,
  drop column type_scores,
  drop column poi_scores;

alter table priority_weights alter column w_time set default 40;
alter table priority_weights alter column w_road set default 25;
update priority_weights set w_time = 40, w_road = 25, updated_at = now() where id = 1;

-- ---------- Cadastro manual de ponto: p_traffic → p_bus_lines ----------
drop function if exists manual_create_point(text, text, double precision, double precision,
                                            location_type, road_hierarchy, text, integer);

create function manual_create_point(
  p_name text, p_address text, p_lat double precision, p_lon double precision,
  p_location_type location_type default 'cruzamento', p_road road_hierarchy default 'local',
  p_district text default null, p_bus_lines integer default 0)
returns uuid
language plpgsql volatile set search_path = public
as $$
declare v_ctrl uuid; v_id uuid; v_code text;
begin
  if p_lat not between -24.1 and -23.3 or p_lon not between -47.0 and -46.3 then
    raise exception 'Coordenadas fora da região de São Paulo' using errcode = 'check_violation';
  end if;
  select id into v_ctrl from controllers where code = 'MANUAL';
  v_code := 'MAN-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
  insert into intersections (code, name, address, location, location_type, road_hierarchy, district,
                             bus_lines, controller_id, source)
  values (v_code, p_name, p_address, st_setsrid(st_makepoint(p_lon, p_lat), 4326)::geography,
          p_location_type, p_road, p_district, coalesce(p_bus_lines, 0), v_ctrl, 'manual')
  returning id into v_id;
  insert into signal_heads (intersection_id, controller_id, code, description)
  values (v_id, v_ctrl, v_code || '-F1', 'Foco cadastrado manualmente');
  return v_id;
end;
$$;

-- ---------- Status por ponto + nota de prioridade ----------
create view v_intersection_status
as
with agg as (
  select
    hs.intersection_id,
    count(*)                                                            as heads_total,
    count(*) filter (where hs.effective_status not in ('ok','unknown'))  as heads_failing,
    (array_agg(hs.effective_status order by status_rank(hs.effective_status) desc))[1] as worst_status,
    min(hs.effective_since) filter (where hs.effective_status not in ('ok','unknown'))       as failure_since,
    bool_or(hs.effective_status = 'lamp_failure' and 'red' = any(hs.failed_lamps))           as red_lamp_failed,
    bool_or(hs.comm_lost)                                                                    as comm_lost,
    max(hs.last_seen_at)                                                                     as last_seen_at
  from v_head_status hs
  group by hs.intersection_id
)
select
  i.id                as intersection_id,
  i.code,
  i.name,
  i.address,
  i.district,
  i.location_type,
  i.road_hierarchy,
  i.bus_lines,
  st_y(i.location::geometry) as lat,
  st_x(i.location::geometry) as lon,
  'https://www.google.com/maps/search/?api=1&query='
    || st_y(i.location::geometry) || ','
    || st_x(i.location::geometry)  as maps_url,
  coalesce(a.worst_status, 'unknown')  as status,
  coalesce(a.heads_total, 0)           as heads_total,
  coalesce(a.heads_failing, 0)         as heads_failing,
  a.red_lamp_failed,
  a.comm_lost,
  a.last_seen_at,
  a.failure_since,
  round((extract(epoch from now() - a.failure_since) / 3600)::numeric, 2) as hours_in_failure,
  r.recent_failures,
  -- Só falha real do semáforo recebe nota. Sem comunicação e falha do sensor são
  -- problemas do monitoramento: aparecem na lista, sem nota (ficam no fim).
  case when coalesce(a.worst_status, 'unknown') not in ('dark','flashing_yellow','lamp_failure') then null
  else round(100 * (
      w.w_time       * least(extract(epoch from now() - a.failure_since) / 3600 / w.time_cap_hours, 1)
    + w.w_road       * coalesce((w.road_scores ->> i.road_hierarchy::text)::numeric, 0.25)
    + w.w_bus        * least(i.bus_lines / w.bus_cap, 1)
    + w.w_recurrence * least(r.recent_failures / w.recurrence_cap, 1)
    ) / nullif(w.w_time + w.w_road + w.w_bus + w.w_recurrence, 0), 1)
  end                                  as priority_score,
  i.is_simulated,
  i.source
from intersections i
left join agg a on a.intersection_id = i.id
cross join priority_weights w
cross join lateral (
  -- Falhas anteriores já encerradas no ponto (a atual não conta). Falha do
  -- equipamento de monitoramento não é falha do semáforo e fica de fora.
  select count(*)::int as recent_failures
    from incidents inc
   where inc.intersection_id = i.id
     and inc.closed_at is not null
     and inc.type <> 'monitoring_fault'
     and inc.opened_at >= now() - make_interval(days => w.recurrence_days)
) r;
