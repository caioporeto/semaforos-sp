-- =====================================================================
-- 004 · Operações manuais (plano B quando sensor/comunicação falham)
--   • reportar falha manualmente em ponto existente ou em ponto novo
--   • marcar ponto como resolvido manualmente
--   • excluir ponto criado manualmente
-- Toda ação manual vira um EVENTO (source = 'manual') e passa pela mesma
-- regra de estado/casos da ingestão: histórico e auditoria preservados.
-- =====================================================================

-- Origem do ponto e dos eventos
alter table intersections add column source text not null default 'sensor'
  check (source in ('sensor', 'manual'));
alter table events add column source text not null default 'controller'
  check (source in ('controller', 'manual'));
alter table events add column note text;

-- Controladora virtual para pontos sem sensor: nunca fica "sem comunicação"
alter table controllers add column is_virtual boolean not null default false;
insert into controllers (code, name, heartbeat_interval_s, is_virtual, notes)
values ('MANUAL', 'Pontos cadastrados manualmente (sem sensor)', 86400, true,
        'Controladora virtual: não envia dados, não tem chave')
on conflict (code) do nothing;

-- ---------- Núcleo comum: aplica UM evento a um foco ----------
-- Grava o evento (idempotente) e atualiza estado atual + casos.
-- Retorna o id do evento, ou null se for duplicado.
create or replace function apply_head_event(
  p_head_id uuid, p_controller_id uuid, p_event_uid text,
  p_ts timestamptz, p_received timestamptz, p_synced boolean,
  p_mode head_mode, p_lamps jsonb, p_node_ok boolean, p_raw jsonb,
  p_source text default 'controller', p_note text default null)
returns bigint
language plpgsql volatile set search_path = public
as $$
declare
  v_head     signal_heads%rowtype;
  v_status   head_status;
  v_failed   lamp_color[];
  v_event_id bigint;
  v_state    signal_head_state%rowtype;
begin
  select * into v_head from signal_heads where id = p_head_id;
  select d.status, d.failed_lamps into v_status, v_failed
    from derive_head_status(p_mode, p_lamps, p_node_ok) d;

  insert into events (controller_id, signal_head_id, event_uid, source_ts, received_at, clock_synced,
                      mode, lamps, node_ok, status, failed_lamps, raw, is_simulated, source, note)
  values (p_controller_id, p_head_id, p_event_uid, p_ts, p_received, p_synced,
          p_mode, coalesce(p_lamps, '{}'::jsonb), p_node_ok, v_status, v_failed, p_raw,
          v_head.is_simulated, p_source, p_note)
  on conflict (controller_id, event_uid) do nothing
  returning id into v_event_id;
  if v_event_id is null then return null; end if;

  select * into v_state from signal_head_state where signal_head_id = p_head_id for update;

  if not found then
    insert into signal_head_state (signal_head_id, status, mode, failed_lamps, status_since, failing_since,
                                   last_source_ts, last_event_id, is_simulated)
    values (p_head_id, v_status, p_mode, v_failed, p_ts, case when v_status <> 'ok' then p_ts end,
            p_ts, v_event_id, v_head.is_simulated);
    if v_status <> 'ok' then
      insert into incidents (signal_head_id, intersection_id, type, failed_lamps, opened_at, opened_event_id, is_simulated, notes)
      values (p_head_id, v_head.intersection_id, v_status, v_failed, p_ts, v_event_id, v_head.is_simulated, p_note);
    end if;

  elsif p_ts > v_state.last_source_ts then
    if v_state.status = 'ok' and v_status <> 'ok' then
      insert into incidents (signal_head_id, intersection_id, type, failed_lamps, opened_at, opened_event_id, is_simulated, notes)
      values (p_head_id, v_head.intersection_id, v_status, v_failed, p_ts, v_event_id, v_head.is_simulated, p_note);
    elsif v_state.status <> 'ok' and v_status = 'ok' then
      update incidents
         set closed_at = p_ts, closed_event_id = v_event_id,
             notes = case when p_note is null then notes
                          else coalesce(notes || E'\n', '') || p_note end
       where signal_head_id = p_head_id and closed_at is null;
    elsif v_status <> 'ok' then
      update incidents
         set type = v_status,
             failed_lamps = (select coalesce(array_agg(distinct l order by l), '{}')
                               from unnest(failed_lamps || v_failed) l)
       where signal_head_id = p_head_id and closed_at is null;
    end if;

    update signal_head_state
       set status         = v_status,
           mode           = p_mode,
           failed_lamps   = v_failed,
           status_since   = case when v_status <> v_state.status then p_ts else status_since end,
           failing_since  = case when v_status = 'ok' then null
                                 else coalesce(v_state.failing_since, p_ts) end,
           last_source_ts = p_ts,
           last_event_id  = v_event_id,
           updated_at     = p_received
     where signal_head_id = p_head_id;
  end if;
  -- else: evento antigo (fora de ordem) → só histórico
  return v_event_id;
end;
$$;

-- ---------- ingest_batch passa a usar o núcleo comum (mesmo contrato) ----------
create or replace function ingest_batch(p_key_sha256_hex text, p_batch jsonb)
returns jsonb
language plpgsql volatile set search_path = public
as $$
declare
  v_controller   controllers%rowtype;
  v_now          timestamptz := now();
  v_accepted     int := 0;
  v_duplicates   int := 0;
  v_rejected     jsonb := '[]'::jsonb;
  r              record;
  v_head         signal_heads%rowtype;
  v_ts           timestamptz;
  v_synced       boolean;
  v_event_id     bigint;
  v_hb           jsonb;
begin
  select c.* into v_controller
    from controllers c
   where c.id = authenticate_controller(p_key_sha256_hex);
  if not found then
    return jsonb_build_object('ok', false, 'error', 'unauthorized');
  end if;
  if p_batch ? 'controller' and p_batch->>'controller' <> v_controller.code then
    return jsonb_build_object('ok', false, 'error', 'controller_mismatch');
  end if;

  for r in
    select e.value as ev, (e.ordinality - 1)::int as idx
      from jsonb_array_elements(coalesce(p_batch->'events', '[]'::jsonb)) with ordinality e
     order by try_timestamptz(e.value->>'ts') nulls last, e.ordinality
  loop
    begin
      select * into v_head from signal_heads
       where controller_id = v_controller.id and code = r.ev->>'head';
      if not found then
        v_rejected := v_rejected || jsonb_build_object('index', r.idx, 'event_id', r.ev->>'event_id', 'reason', 'unknown_head');
        continue;
      end if;

      v_synced := coalesce((r.ev->>'clock_synced')::boolean, true);
      v_ts := (r.ev->>'ts')::timestamptz;
      if not v_synced or v_ts < timestamptz '2024-01-01' then
        v_ts := v_now; v_synced := false;
      elsif v_ts > v_now + interval '5 minutes' then
        v_rejected := v_rejected || jsonb_build_object('index', r.idx, 'event_id', r.ev->>'event_id', 'reason', 'timestamp_in_future');
        continue;
      end if;

      v_event_id := apply_head_event(
        v_head.id, v_controller.id, r.ev->>'event_id', v_ts, v_now, v_synced,
        (r.ev->>'mode')::head_mode, r.ev->'lamps', coalesce((r.ev->>'node_ok')::boolean, true), r.ev);

      if v_event_id is null then v_duplicates := v_duplicates + 1;
      else v_accepted := v_accepted + 1; end if;

    exception
      when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
        v_rejected := v_rejected || jsonb_build_object('index', r.idx, 'event_id', r.ev->>'event_id', 'reason', 'invalid_value');
    end;
  end loop;

  v_hb := p_batch->'heartbeat';
  if v_hb is not null and jsonb_typeof(v_hb) = 'object' then
    begin
      v_ts := coalesce((v_hb->>'ts')::timestamptz, v_now);
      if v_ts < timestamptz '2024-01-01' or v_ts > v_now + interval '5 minutes' then v_ts := v_now; end if;
      insert into heartbeats (controller_id, source_ts, received_at, uptime_s, rssi_dbm, firmware_version, extra, is_simulated)
      values (v_controller.id, v_ts, v_now, (v_hb->>'uptime_s')::bigint, (v_hb->>'rssi_dbm')::smallint,
              v_hb->>'fw', v_hb - array['ts','uptime_s','rssi_dbm','fw'], v_controller.is_simulated);
      update controllers
         set last_heartbeat_at = greatest(coalesce(last_heartbeat_at, v_ts), v_ts),
             firmware_version = coalesce(v_hb->>'fw', firmware_version),
             last_rssi_dbm = coalesce((v_hb->>'rssi_dbm')::smallint, last_rssi_dbm)
       where id = v_controller.id;
    exception when others then
      v_rejected := v_rejected || jsonb_build_object('index', -1, 'reason', 'invalid_heartbeat');
    end;
  end if;

  update controllers set last_seen_at = v_now where id = v_controller.id;

  return jsonb_build_object(
    'ok', true, 'controller', v_controller.code,
    'accepted', v_accepted, 'duplicates', v_duplicates, 'rejected', v_rejected,
    'server_time', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
end;
$$;

-- ---------- Ações manuais ----------
-- Monta modo/lâmpadas a partir do status escolhido pelo operador
create or replace function manual_event_payload(p_status head_status, p_failed lamp_color[],
  out mode head_mode, out lamps jsonb, out node_ok boolean)
language plpgsql immutable set search_path = public
as $$
begin
  mode := case p_status when 'flashing_yellow' then 'flashing_yellow' when 'dark' then 'off' else 'normal' end::head_mode;
  node_ok := p_status <> 'monitoring_fault';
  select jsonb_object_agg(c, jsonb_build_object('state',
           case when p_status = 'lamp_failure' and c = any(coalesce(p_failed, '{}')) then 'burnt' else 'ok' end))
    into lamps
    from unnest(enum_range(null::lamp_color)) c;
end;
$$;

-- Reporta falha (ou qualquer status) em focos de um ponto. p_head_ids null = todos os focos.
create or replace function manual_set_status(
  p_intersection_id uuid, p_status head_status, p_failed lamp_color[] default '{}',
  p_note text default null, p_head_ids uuid[] default null)
returns int
language plpgsql volatile set search_path = public
as $$
declare h record; p record; n int := 0; v_now timestamptz := clock_timestamp();
begin
  if p_status = 'lamp_failure' and cardinality(coalesce(p_failed, '{}')) = 0 then
    raise exception 'Informe qual LED está queimado' using errcode = 'check_violation';
  end if;
  select * into p from manual_event_payload(p_status, p_failed);
  for h in select * from signal_heads
            where intersection_id = p_intersection_id
              and (p_head_ids is null or id = any(p_head_ids))
  loop
    perform apply_head_event(
      h.id, h.controller_id, 'manual-' || gen_random_uuid(), v_now, v_now, true,
      p.mode, p.lamps, p.node_ok,
      jsonb_build_object('source', 'manual', 'status', p_status, 'failed_lamps', p_failed, 'note', p_note),
      'manual', p_note);
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'Ponto sem focos ou inexistente' using errcode = 'no_data_found'; end if;
  return n;
end;
$$;

-- Marca como resolvido: volta a "ok" apenas os focos que estão em falha
create or replace function manual_resolve(p_intersection_id uuid, p_note text default null)
returns int
language plpgsql volatile set search_path = public
as $$
declare v_heads uuid[];
begin
  select array_agg(h.id) into v_heads
    from signal_heads h join signal_head_state s on s.signal_head_id = h.id
   where h.intersection_id = p_intersection_id and s.status <> 'ok';
  if v_heads is null then return 0; end if;
  return manual_set_status(p_intersection_id, 'ok', '{}', coalesce(p_note, 'Resolvido manualmente'), v_heads);
end;
$$;

-- Cria ponto manual (sem sensor) com 1 foco na controladora virtual
create or replace function manual_create_point(
  p_name text, p_address text, p_lat double precision, p_lon double precision,
  p_location_type location_type default 'cruzamento', p_road road_hierarchy default 'local',
  p_district text default null, p_traffic integer default 3)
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
                             traffic_level, controller_id, source)
  values (v_code, p_name, p_address, st_setsrid(st_makepoint(p_lon, p_lat), 4326)::geography,
          p_location_type, p_road, p_district, p_traffic, v_ctrl, 'manual')
  returning id into v_id;
  insert into signal_heads (intersection_id, controller_id, code, description)
  values (v_id, v_ctrl, v_code || '-F1', 'Foco cadastrado manualmente');
  return v_id;
end;
$$;

-- ---------- Views: controladora virtual nunca perde comunicação; expõe origem ----------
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
  select (not c.is_virtual
          and (c.last_seen_at is null
               or now() - c.last_seen_at > make_interval(secs => c.heartbeat_interval_s * 3))) as comm_lost
) x;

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
  i.is_simulated,
  i.source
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
