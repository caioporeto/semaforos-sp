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

-- road_hierarchy: classificação viária da CET (GeoSampa). bus_lines: linhas de ônibus que passam no cruzamento.
-- ⚠ Valores PROVISÓRIOS, como as coordenadas: confira e ajuste no banco.
insert into intersections (code, name, address, location, location_type, road_hierarchy, district, bus_lines, controller_id)
select v.code, v.name, v.address, st_setsrid(st_makepoint(v.lon, v.lat), 4326)::geography,
       v.lt::location_type, v.rh::road_hierarchy, 'Butantã', v.bus_lines, c.id
from controllers c,
(values
  ('USP-P01', 'Av. Prof. Luciano Gualberto × Av. Prof. Mello Moraes (provisório)',
   'Cidade Universitária, Butantã, São Paulo', -23.5566, -46.7303, 'cruzamento', 'coletora', 0),
  ('USP-P02', 'Av. Prof. Lineu Prestes × Av. Prof. Almeida Prado (provisório)',
   'Cidade Universitária, Butantã, São Paulo', -23.5615, -46.7353, 'cruzamento', 'coletora', 0)
) as v(code, name, address, lat, lon, lt, rh, bus_lines)
where c.code = 'CTRL-USP-01'
on conflict (code) do nothing;

insert into signal_heads (intersection_id, controller_id, code, description)
select i.id, i.controller_id, v.head, v.descr
from (values ('USP-P01', 'F1', 'Foco 1 — piloto'), ('USP-P02', 'F2', 'Foco 2 — piloto')) as v(point, head, descr)
join intersections i on i.code = v.point
on conflict (controller_id, code) do nothing;
