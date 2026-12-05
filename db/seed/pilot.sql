-- =====================================================================
-- Dados REAIS do piloto (is_simulated = false)
-- 1 controladora (ESP32 via Wi-Fi) → 2 pontos na Cidade Universitária (USP Butantã)
-- → 1 foco em cada ponto.
-- ⚠ Coordenadas PROVISÓRIAS: substitua pelos cruzamentos reais do piloto.
-- Idempotente: pode rodar de novo sem duplicar.
-- =====================================================================

insert into controllers (code, name, heartbeat_interval_s, notes)
values ('CTRL-USP-01', 'Controladora piloto — Cidade Universitária', 60, 'ESP32 concentradora, Wi-Fi')
on conflict (code) do nothing;

insert into intersections (code, name, address, location, location_type, road_hierarchy, district, traffic_level, controller_id)
select v.code, v.name, v.address, st_setsrid(st_makepoint(v.lon, v.lat), 4326)::geography,
       v.lt::location_type, v.rh::road_hierarchy, 'Butantã', v.traffic, c.id
from controllers c,
(values
  ('USP-P01', 'Av. Prof. Luciano Gualberto × Av. Prof. Mello Moraes (provisório)',
   'Cidade Universitária, Butantã, São Paulo', -23.5566, -46.7303, 'cruzamento', 'coletora', 3),
  ('USP-P02', 'Av. Prof. Lineu Prestes × Av. Prof. Almeida Prado (provisório)',
   'Cidade Universitária, Butantã, São Paulo', -23.5615, -46.7353, 'cruzamento', 'coletora', 3)
) as v(code, name, address, lat, lon, lt, rh, traffic)
where c.code = 'CTRL-USP-01'
on conflict (code) do nothing;

insert into signal_heads (intersection_id, controller_id, code, description)
select i.id, i.controller_id, v.head, v.descr
from (values ('USP-P01', 'F1', 'Foco 1 — piloto'), ('USP-P02', 'F2', 'Foco 2 — piloto')) as v(point, head, descr)
join intersections i on i.code = v.point
on conflict (controller_id, code) do nothing;

-- Pontos de interesse próximos (coordenadas aproximadas)
insert into pois (kind, name, location, source)
select v.kind::poi_kind, v.name, st_setsrid(st_makepoint(v.lon, v.lat), 4326)::geography, 'manual (aproximado)'
from (values
  ('hospital', 'Hospital Universitário da USP', -23.5652, -46.7400),
  ('school',   'Escola de Aplicação da FE-USP', -23.5627, -46.7233)
) as v(kind, name, lat, lon)
where not exists (select 1 from pois p where p.name = v.name and not p.is_simulated);
