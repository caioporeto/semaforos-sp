# Modelo de dados

Postgres 16 + PostGIS. Migrations versionadas em `db/migrations/` (aplicadas por `npm run db:migrate`, registradas em `schema_migrations`).

```
controllers ──< intersections ──< signal_heads ──< events          (histórico, append-only)
    │                                  │ └──── signal_head_state    (estado atual, 1 por foco)
    │                                  └────< incidents             (casos de falha)
    ├──< controller_credentials  (hash das chaves)
    └──< heartbeats
pois (hospitais/escolas) · priority_weights (linha única) · api_clients ──< api_usage
```

## Tabelas

| Tabela | Papel | Pontos-chave |
|---|---|---|
| `controllers` | Controladora (quem envia dados) | `last_seen_at` = recebimento da última mensagem; `heartbeat_interval_s` define o "sem comunicação" (3×). |
| `controller_credentials` | Chaves por controladora | Só o **hash SHA-256**; `revoked_at` revoga. Nunca exposta ao dashboard. |
| `intersections` | Ponto semafórico | `location geography(Point,4326)` + índice GiST; `location_type` (rua/avenida/cruzamento, usado nos KPIs); `road_hierarchy` e `traffic_level` (usados na prioridade); `district` (filtro). |
| `signal_heads` | Foco semafórico | `code` (ex.: `F1`) é único **por controladora**: é o id que vem no payload. |
| `events` | Histórico de leituras | `unique(controller_id, event_uid)` → **idempotência**. Guarda `source_ts` (origem) e `received_at` (recebimento), o status derivado e o JSON bruto. |
| `signal_head_state` | Estado atual | Só é atualizado por evento com `source_ts` **mais novo** → resiste a eventos fora de ordem. `failing_since` = quando saiu de "ok". |
| `incidents` | Casos de manutenção | **1 caso por episódio** (sai de ok → volta a ok). Se a falha muda de tipo, o caso continua e o tempo de espera não zera. Índice único garante ≤ 1 caso aberto por foco. |
| `heartbeats` | Sinais de vida | RSSI, uptime, firmware, buffer. Diagnóstico do monitoramento. |
| `pois` | Hospitais e escolas | Usados no fator de proximidade (raio configurável, `ST_DWithin`). |
| `priority_weights` | Critério de prioridade | Linha única, editável na tela "Critério de prioridade". |
| `api_clients`, `api_usage` | API pública | Chave por consumidor (hash) + contagem por minuto (rate limit). |

Todas as tabelas de dados têm **`is_simulated`**. O dashboard filtra por ela (Piloto / Simulados / Todos) e a API pública exclui simulados por padrão.

## Status

| Status | Origem | Significado |
|---|---|---|
| `ok` | evento | Funcionando |
| `lamp_failure` | evento | ≥ 1 LED queimado (`failed_lamps` diz qual) |
| `flashing_yellow` | evento | Amarelo piscante (contingência) |
| `dark` | evento | Apagado (`mode = off`). Sugestão minha, além das 2 falhas pedidas. |
| `monitoring_fault` | evento | O **sensor** (ESP32) está com defeito: falha do monitoramento, não do semáforo |
| `no_communication` | **derivado** | Controladora sem mensagem há > 3 × heartbeat. Nunca gravado. |
| `unknown` | **derivado** | Foco cadastrado que nunca enviou evento |

Um ponto com vários focos assume o status **mais grave**: apagado > amarelo piscante > LED queimado > sem comunicação > falha no sensor.

## Views e funções

| Objeto | Uso |
|---|---|
| `apply_head_event(...)` | Núcleo comum: grava 1 evento (idempotente) e atualiza estado e casos. Usado pela ingestão e pelas ações manuais. |
| `manual_set_status` / `manual_resolve` / `manual_create_point` | Operações manuais do dashboard (migration 004). Eventos com `source = 'manual'` e `note`. |
| `ingest_batch(key_hash, jsonb)` | **Único caminho de escrita das controladoras.** Autentica, valida, grava eventos de forma idempotente, ordena lotes por `ts`, atualiza estado e casos. Independe do protocolo. |
| `derive_head_status(...)` | Regra evento → status. |
| `v_head_status` | Status efetivo por foco (inclui "sem comunicação"). |
| `v_intersection_status` | Status por ponto + tempo em falha + **nota de prioridade** + link do Google Maps. |
| `dashboard_kpis(scope)` | KPIs do protótipo em um JSON. |
| `api_authorize(key_hash)` / `api_v1_points(...)` | Autenticação, rate limit e GeoJSON da API pública. |

## Critério de priorização (0–100)

```
nota = 100 × Σ (peso_i × fator_i) / Σ peso_i         fatores normalizados em [0, 1]
```

| Fator | Peso padrão | Cálculo |
|---|---|---|
| Tempo em falha | 35 | `min(horas / 24, 1)` (teto ajustável) |
| Tipo de falha | 30 | apagado 1,0 · amarelo piscante 0,9 · LED vermelho 0,85 · outro LED 0,6 · sem comunicação 0,4 · falha no sensor 0,3 |
| Importância da via | 15 | trânsito rápido 1,0 · arterial 0,8 · coletora 0,5 · local 0,25 |
| Volume de tráfego | 10 | `(nível − 1) / 4`, nível 1–5 por ponto |
| Hospital/escola próximos | 10 | hospital no raio → 1,0; escola → 0,6 (raio padrão 300 m) |

Tudo é editável em **/config** (pesos, notas, teto de tempo e raio). O ranking é recalculado na consulta, sem reprocessamento.

## Para a escala (não feito no piloto, de propósito)

- Particionar `events` por mês e definir a retenção de `heartbeats` (~30 dias).
- Usuários individuais com papéis (leitor/gestor) e RLS por papel no banco.
- Importar a hierarquia viária e as contagens de tráfego da CET e os equipamentos de saúde e educação do GeoSampa (hoje cadastrados manualmente ou simulados).
- Adaptador MQTT chamando a mesma `ingest_batch()`.
- Push em tempo real (SSE/WebSocket) no lugar do polling de 15 s.
