-- =====================================================================
-- 002 · Ingestão (núcleo independente de protocolo)
--
-- ingest_batch() é o ÚNICO caminho de escrita das controladoras.
-- Qualquer adaptador de transporte (HTTPS hoje, MQTT amanhã) apenas:
--   1) valida o formato do payload; 2) calcula sha256 da chave;
--   3) chama ingest_batch(). Toda regra de negócio está aqui.
--
-- Garantias:
--   • Autenticação por controladora (hash da chave, revogável)
--   • Idempotência: unique (controller_id, event_uid) + ON CONFLICT DO NOTHING
--   • Lotes offline: eventos processados em ordem de timestamp de ORIGEM
--   • Fora de ordem: estado atual só muda se source_ts > last_source_ts
--   • Casos (incidents): 1 por episódio de falha (sai de ok → volta a ok)
-- =====================================================================

-- Conversão segura de texto → timestamptz (null se inválido)
create or replace function try_timestamptz(p text)
returns timestamptz language plpgsql immutable set search_path = public
as $$ begin return p::timestamptz; exception when others then return null; end $$;

-- ---------- Derivação de status de um evento ----------
create or replace function derive_head_status(
  p_mode head_mode, p_lamps jsonb, p_node_ok boolean,
  out status head_status, out failed_lamps lamp_color[])
language plpgsql immutable set search_path = public
as $$
begin
  select coalesce(array_agg(k::lamp_color order by k), '{}')
    into failed_lamps
    from jsonb_each(coalesce(p_lamps, '{}'::jsonb)) as e(k, v)
   where v->>'state' = 'burnt';

  status := case
    when not p_node_ok                 then 'monitoring_fault'   -- dado do sensor não é confiável
    when p_mode = 'off'                then 'dark'
    when p_mode = 'flashing_yellow'    then 'flashing_yellow'
    when cardinality(failed_lamps) > 0 then 'lamp_failure'
    else 'ok'
  end::head_status;
end;
$$;

-- ---------- Autenticação da controladora ----------
create or replace function authenticate_controller(p_key_sha256_hex text)
returns uuid
language sql stable set search_path = public
as $$
  select c.id
    from controller_credentials k
    join controllers c on c.id = k.controller_id
   where k.key_hash = decode(p_key_sha256_hex, 'hex')
     and k.revoked_at is null
     and c.is_active
$$;

-- ---------- Ingestão de lote ----------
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
  v_mode         head_mode;
  v_node_ok      boolean;
  v_status       head_status;
  v_failed       lamp_color[];
  v_event_id     bigint;
  v_state        signal_head_state%rowtype;
  v_hb           jsonb;
begin
  -- 1) Autenticação
  select c.* into v_controller
    from controllers c
   where c.id = authenticate_controller(p_key_sha256_hex);
  if not found then
    return jsonb_build_object('ok', false, 'error', 'unauthorized');
  end if;
  if p_batch ? 'controller' and p_batch->>'controller' <> v_controller.code then
    return jsonb_build_object('ok', false, 'error', 'controller_mismatch');
  end if;

  -- 2) Eventos, em ordem de timestamp de origem (lotes acumulados offline)
  for r in
    select e.value as ev, (e.ordinality - 1)::int as idx
      from jsonb_array_elements(coalesce(p_batch->'events', '[]'::jsonb)) with ordinality e
     order by try_timestamptz(e.value->>'ts') nulls last, e.ordinality
  loop
    begin
      -- foco
      select * into v_head from signal_heads
       where controller_id = v_controller.id and code = r.ev->>'head';
      if not found then
        v_rejected := v_rejected || jsonb_build_object('index', r.idx, 'event_id', r.ev->>'event_id', 'reason', 'unknown_head');
        continue;
      end if;

      -- relógio: sem sincronismo (ou data absurda) → usa horário de recebimento
      v_synced := coalesce((r.ev->>'clock_synced')::boolean, true);
      v_ts := (r.ev->>'ts')::timestamptz;
      if not v_synced or v_ts < timestamptz '2024-01-01' then
        v_ts := v_now; v_synced := false;
      elsif v_ts > v_now + interval '5 minutes' then
        v_rejected := v_rejected || jsonb_build_object('index', r.idx, 'event_id', r.ev->>'event_id', 'reason', 'timestamp_in_future');
        continue;
      end if;

      v_mode    := (r.ev->>'mode')::head_mode;
      v_node_ok := coalesce((r.ev->>'node_ok')::boolean, true);
      select d.status, d.failed_lamps into v_status, v_failed
        from derive_head_status(v_mode, r.ev->'lamps', v_node_ok) d;

      -- histórico (idempotente)
      insert into events (controller_id, signal_head_id, event_uid, source_ts, received_at, clock_synced,
                                 mode, lamps, node_ok, status, failed_lamps, raw, is_simulated)
      values (v_controller.id, v_head.id, r.ev->>'event_id', v_ts, v_now, v_synced,
              v_mode, coalesce(r.ev->'lamps', '{}'::jsonb), v_node_ok, v_status, v_failed, r.ev, v_controller.is_simulated)
      on conflict (controller_id, event_uid) do nothing
      returning id into v_event_id;

      if v_event_id is null then
        v_duplicates := v_duplicates + 1;
        continue;
      end if;
      v_accepted := v_accepted + 1;

      -- estado atual (com lock por foco)
      select * into v_state from signal_head_state where signal_head_id = v_head.id for update;

      if not found then
        insert into signal_head_state (signal_head_id, status, mode, failed_lamps, status_since, failing_since,
                                       last_source_ts, last_event_id, is_simulated)
        values (v_head.id, v_status, v_mode, v_failed, v_ts, case when v_status <> 'ok' then v_ts end,
                v_ts, v_event_id, v_head.is_simulated);
        if v_status <> 'ok' then
          insert into incidents (signal_head_id, intersection_id, type, failed_lamps, opened_at, opened_event_id, is_simulated)
          values (v_head.id, v_head.intersection_id, v_status, v_failed, v_ts, v_event_id, v_head.is_simulated);
        end if;

      elsif v_ts > v_state.last_source_ts then
        if v_state.status = 'ok' and v_status <> 'ok' then
          -- ok → falha: abre caso
          insert into incidents (signal_head_id, intersection_id, type, failed_lamps, opened_at, opened_event_id, is_simulated)
          values (v_head.id, v_head.intersection_id, v_status, v_failed, v_ts, v_event_id, v_head.is_simulated);
        elsif v_state.status <> 'ok' and v_status = 'ok' then
          -- falha → ok: fecha caso
          update incidents set closed_at = v_ts, closed_event_id = v_event_id
           where signal_head_id = v_head.id and closed_at is null;
        elsif v_status <> 'ok' then
          -- falha → falha: mesmo caso; atualiza tipo atual e LEDs (união)
          update incidents
             set type = v_status,
                 failed_lamps = (select coalesce(array_agg(distinct l order by l), '{}')
                                   from unnest(failed_lamps || v_failed) l)
           where signal_head_id = v_head.id and closed_at is null;
        end if;

        update signal_head_state
           set status         = v_status,
               mode           = v_mode,
               failed_lamps   = v_failed,
               status_since   = case when v_status <> v_state.status then v_ts else status_since end,
               failing_since  = case when v_status = 'ok' then null
                                     else coalesce(v_state.failing_since, v_ts) end,
               last_source_ts = v_ts,
               last_event_id  = v_event_id,
               updated_at     = v_now
         where signal_head_id = v_head.id;
      end if;
      -- else: evento antigo (fora de ordem) → fica só no histórico

    exception
      when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
        v_rejected := v_rejected || jsonb_build_object('index', r.idx, 'event_id', r.ev->>'event_id', 'reason', 'invalid_value');
    end;
  end loop;

  -- 3) Heartbeat (opcional no lote; obrigatório periodicamente)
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

  -- Qualquer mensagem autenticada prova que a controladora está viva
  update controllers set last_seen_at = v_now where id = v_controller.id;

  return jsonb_build_object(
    'ok', true,
    'controller', v_controller.code,
    'accepted', v_accepted,
    'duplicates', v_duplicates,
    'rejected', v_rejected,
    'server_time', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
end;
$$;



create or replace function revoke_controller_keys(p_controller_code text)
returns int
language sql volatile set search_path = public
as $$
  with u as (
    update controller_credentials k set revoked_at = now()
      from controllers c
     where c.id = k.controller_id and c.code = p_controller_code and k.revoked_at is null
    returning 1)
  select count(*)::int from u
$$;
