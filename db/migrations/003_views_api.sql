-- =====================================================================
-- 003 · Leitura: status efetivo, priorização, KPIs, Realtime e API v1
-- Acesso controlado pela camada de API do app (piloto). Na escala: RLS por papel.
-- =====================================================================

-- Ordem de gravidade para agregar vários focos de um ponto
create or replace function status_rank(p_status text)
returns int language sql immutable set search_path = public
as $$
  select case p_status
    when 'dark'             then 7
    when 'flashing_yellow'  then 6
    when 'lamp_failure'     then 5
    when 'no_communication' then 4
    when 'monitoring_fault' then 3
    when 'unknown'          then 1
    else 0 end
$$;

-- ---------- Status efetivo por foco ----------
-- 'no_communication' = sem mensagem da controladora há > 3× intervalo de heartbeat.
-- Nunca mostra "ok" para um foco cuja controladora está muda.
create or replace view v_head_status
as
select
  h.id                as signal_head_id,
  h.code              as head_code,
  h.description,
  h.intersection_id,
  h.controller_id,
  c.code              as controller_code,
  c.last_seen_at,
  s.status            as last_known_status,
  s.failed_lamps,
  s.status_since,
  s.failing_since,
  s.last_source_ts,
  x.comm_lost,
  case
    when not c.is_active      then 'unknown'
    when x.comm_lost          then 'no_communication'
    when s.status is null     then 'unknown'
    else s.status::text
  end                 as effective_status,
  case
    when x.comm_lost then coalesce(s.failing_since, c.last_seen_at, h.created_at)
    else s.failing_since
  end                 as effective_since,
  h.is_simulated
from signal_heads h
join controllers c on c.id = h.controller_id
left join signal_head_state s on s.signal_head_id = h.id
cross join lateral (
  select (c.last_seen_at is null
          or now() - c.last_seen_at > make_interval(secs => c.heartbeat_interval_s * 3)) as comm_lost
) x;

-- ---------- Status + prioridade por ponto semafórico ----------
create or replace view v_intersection_status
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
  i.traffic_level,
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
  p.hospitals_nearby,
  p.schools_nearby,
  case when coalesce(a.worst_status, 'unknown') in ('ok','unknown') then null
  else round(100 * (
      w.w_time    * least(extract(epoch from now() - a.failure_since) / 3600 / w.time_cap_hours, 1)
    + w.w_type    * coalesce((w.type_scores ->> case when a.worst_status = 'lamp_failure' and a.red_lamp_failed
                                                    then 'lamp_failure_red' else a.worst_status end)::numeric, 0.5)
    + w.w_road    * coalesce((w.road_scores ->> i.road_hierarchy::text)::numeric, 0.25)
    + w.w_traffic * (i.traffic_level - 1) / 4.0
    + w.w_poi     * greatest(
                      case when p.hospitals_nearby > 0 then (w.poi_scores->>'hospital')::numeric else 0 end,
                      case when p.schools_nearby   > 0 then (w.poi_scores->>'school')::numeric   else 0 end)
    ) / nullif(w.w_time + w.w_type + w.w_road + w.w_traffic + w.w_poi, 0), 1)
  end                                  as priority_score,
  i.is_simulated
from intersections i
left join agg a on a.intersection_id = i.id
cross join priority_weights w
cross join lateral (
  select
    count(*) filter (where po.kind = 'hospital') as hospitals_nearby,
    count(*) filter (where po.kind = 'school')   as schools_nearby
  from pois po
  where st_dwithin(po.location, i.location, w.poi_radius_m)
    and (po.is_simulated = false or po.is_simulated = i.is_simulated)
) p;

-- ---------- KPIs do dashboard ----------
-- p_scope: 'real' (padrão, só piloto) | 'simulated' | 'all'
create or replace function dashboard_kpis(p_scope text default 'real')
returns jsonb
language sql stable set search_path = public
as $$
  with pts as (
    select * from v_intersection_status
    where p_scope = 'all' or is_simulated = (p_scope = 'simulated')
  ),
  crit as (select * from pts where status in ('dark','flashing_yellow','lamp_failure')),
  open_inc as (
    select inc.*, i.name as intersection_name, now() - inc.opened_at as waiting
      from incidents inc
      join intersections i on i.id = inc.intersection_id
     where inc.closed_at is null
       and inc.type in ('dark','flashing_yellow','lamp_failure')
       and (p_scope = 'all' or inc.is_simulated = (p_scope = 'simulated'))
  ),
  closed_30d as (
    select closed_at - opened_at as dur
      from incidents
     where closed_at >= now() - interval '30 days'
       and type in ('dark','flashing_yellow','lamp_failure')
       and (p_scope = 'all' or is_simulated = (p_scope = 'simulated'))
  )
  select jsonb_build_object(
    'scope',                  p_scope,
    'generated_at',           now(),
    'points_total',           (select count(*) from pts),
    'points_ok',              (select count(*) from pts where status = 'ok'),
    'critical_points',        (select count(*) from crit),
    'critical_by_location',   jsonb_build_object(
                                'rua',        (select count(*) from crit where location_type = 'rua'),
                                'avenida',    (select count(*) from crit where location_type = 'avenida'),
                                'cruzamento', (select count(*) from crit where location_type = 'cruzamento')),
    'critical_by_type',       jsonb_build_object(
                                'flashing_yellow', (select count(*) from crit where status = 'flashing_yellow'),
                                'lamp_failure',    (select count(*) from crit where status = 'lamp_failure'),
                                'dark',            (select count(*) from crit where status = 'dark')),
    'no_communication',       (select count(*) from pts where status = 'no_communication'),
    'monitoring_fault',       (select count(*) from pts where status = 'monitoring_fault'),
    'open_cases',             (select count(*) from open_inc),
    'open_cases_over_10h',    (select count(*) from open_inc where waiting > interval '10 hours'),
    'avg_wait_open_s',        (select round(extract(epoch from avg(waiting))) from open_inc),
    'max_wait_open_s',        (select round(extract(epoch from max(waiting))) from open_inc),
    'top3_waits',             coalesce((select jsonb_agg(t) from (
                                select intersection_name as name, type, opened_at,
                                       round(extract(epoch from waiting)) as wait_s
                                  from open_inc order by waiting desc limit 3) t), '[]'::jsonb),
    'avg_resolution_30d_s',   (select round(extract(epoch from avg(dur))) from closed_30d),
    'resolved_30d',           (select count(*) from closed_30d)
  )
$$;


-- =====================================================================
-- API pública v1 — chamada pela rota /api/v1/points do app
-- =====================================================================

-- Rate limit por janela de 1 minuto
create or replace function api_authorize(p_key_sha256_hex text)
returns jsonb
language plpgsql volatile set search_path = public
as $$
declare v_client api_clients%rowtype; v_window timestamptz := date_trunc('minute', now()); v_count int;
begin
  select * into v_client from api_clients
   where key_hash = decode(p_key_sha256_hex, 'hex') and is_active and revoked_at is null;
  if not found then return jsonb_build_object('allowed', false, 'error', 'unauthorized'); end if;

  insert into api_usage (client_id, window_start, request_count) values (v_client.id, v_window, 1)
  on conflict (client_id, window_start) do update set request_count = api_usage.request_count + 1
  returning request_count into v_count;

  return jsonb_build_object(
    'allowed',   v_count <= v_client.rate_limit_per_min,
    'error',     case when v_count > v_client.rate_limit_per_min then 'rate_limited' end,
    'client',    v_client.name,
    'limit',     v_client.rate_limit_per_min,
    'remaining', greatest(v_client.rate_limit_per_min - v_count, 0),
    'reset_at',  v_window + interval '1 minute');
end;
$$;

-- Pontos com status, filtrados por raio. Só campos públicos.
create or replace function api_v1_points(
  p_lat double precision default null, p_lon double precision default null,
  p_radius_m double precision default null, p_only_failures boolean default true,
  p_include_simulated boolean default false, p_limit int default 500)
returns jsonb
language sql stable set search_path = public
as $$
  select jsonb_build_object(
    'type', 'FeatureCollection',
    'features', coalesce(jsonb_agg(jsonb_build_object(
      'type', 'Feature',
      'geometry', jsonb_build_object('type', 'Point', 'coordinates', jsonb_build_array(v.lon, v.lat)),
      'properties', jsonb_build_object(
        'id', v.intersection_id, 'code', v.code, 'name', v.name,
        'status', v.status, 'since', v.failure_since,
        'impact', case when v.status in ('dark','flashing_yellow') then 'high'
                       when v.status = 'lamp_failure' then 'medium'
                       when v.status in ('no_communication','monitoring_fault') then 'unknown'
                       else 'none' end,
        'simulated', v.is_simulated)
    ) order by v.priority_score desc nulls last), '[]'::jsonb))
  from (
    select * from v_intersection_status s
     where (p_include_simulated or not s.is_simulated)
       and (not p_only_failures or s.status not in ('ok'))
       and (p_lat is null or p_lon is null or p_radius_m is null or
            st_dwithin(
              st_setsrid(st_makepoint(s.lon, s.lat), 4326)::geography,
              st_setsrid(st_makepoint(p_lon, p_lat), 4326)::geography,
              least(p_radius_m, 50000)))
     limit least(greatest(p_limit, 1), 2000)
  ) v
$$;

