# Contrato de ingestão v1: controladora → plataforma

Documento para a **equipe de hardware**. Descreve como a controladora (ESP32 concentradora) envia dados à plataforma.

```
ESP32 sensores (corrente dos LEDs) ──► ESP32 controladora ──HTTPS──► POST /api/v1/ingest ──► banco
```

## 1. Protocolo escolhido

| | **HTTPS POST (escolhido p/ piloto)** | MQTT (recomendado p/ escala) |
|---|---|---|
| Infra extra | nenhuma (mesmo servidor do dashboard) | broker MQTT (HiveMQ, EMQX, Mosquitto) |
| Custo no piloto | R$ 0 (Vercel grátis) | broker grátis limitado ou servidor próprio |
| ESP32 | `HTTPClient` + TLS nativo | `PubSubClient`/esp-mqtt + TLS |
| Conexão instável | cada lote é uma requisição independente; retry simples | sessão persistente, QoS 1, mais eficiente em rede ruim |
| Milhares de controladoras | ok até centenas (uma requisição/min cada) | melhor: conexão aberta, menos overhead, push do servidor p/ controladora |
| Depuração | `curl`, logs HTTP | ferramentas MQTT |

**Para o piloto escolhemos HTTPS**: zero infraestrutura nova, o ESP32 suporta nativamente e a depuração é fácil. **Na escala**, migrar ou complementar com MQTT. Como a regra de negócio fica na função `ingest_batch()` do banco, o adaptador MQTT só precisa validar o JSON e chamar a mesma função. **O payload abaixo continua igual** (vira a mensagem MQTT no tópico `semaforos/v1/<controller>/ingest`).

## 2. Endpoint

```
POST https://<seu-domínio>/api/v1/ingest
Content-Type: application/json
x-api-key: sk_ctrl_...            ← chave da controladora
```

- **Autenticação:** cada controladora tem uma chave própria, gerada com `npm run key:controller -- CTRL-USP-01`. O servidor guarda só o hash (SHA-256). Para revogar: `npm run key:controller -- CTRL-USP-01 --revoke`. Grave a chave na NVS/flash do ESP32, **nunca no código-fonte versionado**.
- **TLS obrigatório** em produção (HTTPS). Use o bundle de certificados raiz do ESP-IDF/Arduino (`esp_crt_bundle`) ou fixe a CA raiz do domínio. Não use `setInsecure()` em produção.
- Tamanho máximo por requisição: **256 KB / 500 eventos**. Para lotes maiores, divida.
- `GET /api/v1/health` responde `{ "ok": true, "server_time": "..." }` e serve como teste de conectividade e relógio de referência.

## 3. Payload

```json
{
  "v": 1,
  "controller": "CTRL-USP-01",
  "sent_at": "2026-12-05T14:30:05Z",
  "events": [
    {
      "event_id": "a1b2c3-1042",
      "head": "F1",
      "ts": "2026-12-05T14:29:58.120Z",
      "mode": "normal",
      "lamps": {
        "red":    { "state": "burnt", "current_ma": 2 },
        "yellow": { "state": "ok",    "current_ma": 171 },
        "green":  { "state": "ok",    "current_ma": 168 }
      },
      "node_ok": true
    }
  ],
  "heartbeat": {
    "ts": "2026-12-05T14:30:05Z",
    "uptime_s": 86400,
    "rssi_dbm": -61,
    "fw": "1.0.3",
    "free_heap": 123456,
    "buffered": 0,
    "nodes_online": 2
  }
}
```

### Campos

| Campo | Tipo | Obrig. | Descrição |
|---|---|---|---|
| `v` | int | sim | Versão do contrato. Sempre `1`. |
| `controller` | string | sim | Código da controladora (`[A-Za-z0-9_-]{3,40}`). Deve corresponder à chave. |
| `sent_at` | ISO-8601 | não | Momento do envio (diagnóstico). |
| `events[]` | array | * | 0–500 eventos. *Envie ao menos um evento **ou** um heartbeat. |
| `event_id` | string | sim | **Único por controladora, para sempre.** Formato recomendado: `<boot_id>-<seq>` (ver §4). |
| `head` | string | sim | Código do foco cadastrado (ex.: `F1`). |
| `ts` | ISO-8601 com fuso | sim | **Timestamp de origem**: quando a leitura aconteceu, não quando foi enviada. Use UTC (`Z`). |
| `clock_synced` | bool | não | `false` se o relógio ainda não sincronizou via NTP. O servidor usa então a hora de recebimento. |
| `mode` | enum | sim | `normal` \| `flashing_yellow` (amarelo piscante/contingência) \| `off` (semáforo apagado). |
| `lamps.<cor>.state` | enum | — | `ok` \| `burnt` (queimado) \| `unknown`. Cores: `red`, `yellow`, `green`. |
| `lamps.<cor>.current_ma` | número | não | Corrente medida (mA), para diagnóstico e calibração. |
| `node_ok` | bool | não (padrão `true`) | `false` se o **ESP32 sensor** do foco está com defeito ou sem resposta. |
| `node_error` | string | não | Descrição curta do defeito do sensor. |
| `heartbeat` | objeto | — | Sinal de vida da controladora (ver §5). |

### Como o servidor interpreta um evento

1. `node_ok = false` → **Falha no sensor** (falha do monitoramento, não do semáforo)
2. `mode = off` → **Apagado**
3. `mode = flashing_yellow` → **Amarelo piscante**
4. alguma lâmpada `burnt` → **LED queimado**
5. senão → **Funcionando**

> **Regra para o firmware:** só marque uma cor como `burnt` quando ela **deveria estar acesa** (fase comandada) e a corrente medida estiver abaixo do limiar. Ex.: no amarelo piscante, vermelho e verde apagados são esperados, não queimados. Se o sensor não consegue medir, use `unknown` ou `node_ok: false`.

## 4. Quando enviar, idempotência e conexão instável

- **Envie um evento sempre que o estado de um foco mudar.** Envie também uma leitura periódica de cada foco (sugestão: a cada 5 min), mesmo sem mudança.
- **`event_id` único:** gere um `boot_id` aleatório a cada inicialização (ex.: 6 hex) e um contador `seq` crescente → `"a1b2c3-1042"`. Se a mesma mensagem for reenviada, o servidor a reconhece como **duplicata** e não a grava de novo. **É seguro reenviar sempre que houver dúvida.**
- **Offline:** guarde os eventos num buffer circular (RAM ou flash). Quando a conexão voltar, envie o buffer em lotes de até 200 eventos, **com os `ts` originais**. A ordem dentro do lote não importa, porque o servidor ordena por `ts`.
- **Eventos fora de ordem:** o estado atual só muda se o evento for **mais novo** que o último já recebido. Eventos antigos entram só no histórico.
- **Relógio:** sincronize por NTP (`pool.ntp.br`) no boot e a cada hora. Sem NTP, envie `clock_synced: false`. Eventos com `ts` mais de 5 min no futuro são rejeitados.

## 5. Heartbeat

- Envie `heartbeat` **a cada 60 s** (pode ir junto com eventos no mesmo POST).
- Se a plataforma ficar **mais de 3 min (3 × 60 s) sem nenhuma mensagem** da controladora, todos os pontos dela aparecem como **"Sem comunicação"**, nunca como "funcionando".
- `nodes_online`, `buffered`, `free_heap` e `rssi_dbm` ajudam a diagnosticar problemas no equipamento de monitoramento.

## 6. Respostas

| HTTP | Significado | O que o firmware faz |
|---|---|---|
| **200** | Lote processado. Corpo: `accepted`, `duplicates`, `rejected[]`, `server_time` | Remove **todo** o lote do buffer (inclusive rejeitados, que são erros permanentes, então registre no log). |
| 400 | JSON inválido ou fora do contrato (`error.details` diz o campo) | Não reenvie igual: é bug de firmware. Descarte e registre. |
| 401 | Chave ausente, inválida ou revogada | Pare de enviar e sinalize (LED/log). |
| 403 | `controller` não corresponde à chave | Corrija a configuração. |
| 413 | Lote grande demais | Divida o lote. |
| 5xx / timeout / sem rede | Erro temporário | **Mantenha o buffer** e tente de novo com backoff (5 s, 10 s, 30 s, 60 s…). |

Exemplo de resposta 200:

```json
{ "ok": true, "controller": "CTRL-USP-01", "accepted": 3, "duplicates": 1,
  "rejected": [ { "index": 2, "event_id": "a1b2c3-9", "reason": "unknown_head" } ],
  "server_time": "2026-12-05T14:30:05.412Z" }
```

Motivos de rejeição por evento: `unknown_head` (foco não cadastrado nesta controladora), `timestamp_in_future`, `invalid_value`.

## 7. Teste rápido com curl

```bash
curl -X POST https://<seu-domínio>/api/v1/ingest \
  -H "content-type: application/json" -H "x-api-key: $CONTROLLER_KEY" \
  -d '{"v":1,"controller":"CTRL-USP-01","events":[{"event_id":"teste-1","head":"F1",
       "ts":"2026-12-05T14:29:58Z","mode":"normal","lamps":{"red":{"state":"ok"}}}],
       "heartbeat":{"ts":"2026-12-05T14:30:00Z","uptime_s":120,"rssi_dbm":-60,"fw":"0.1"}}'
```

O simulador (`npm run sim`) implementa exatamente este comportamento e serve de **referência executável**: `simulator/controller-sim.mjs`.

## 8. Esqueleto de firmware (Arduino-ESP32, referência)

```cpp
#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <ArduinoJson.h>   // v7
#include <time.h>

const char* INGEST_URL = "https://<seu-domínio>/api/v1/ingest";
String API_KEY;            // carregue da NVS (Preferences), não do código
String BOOT_ID;            // gerado no setup()
uint32_t seq = 0;

String isoNow() {
  struct timeval tv; gettimeofday(&tv, nullptr);
  struct tm t; gmtime_r(&tv.tv_sec, &t);
  char buf[32]; strftime(buf, sizeof buf, "%Y-%m-%dT%H:%M:%S", &t);
  char out[40]; snprintf(out, sizeof out, "%s.%03ldZ", buf, tv.tv_usec / 1000);
  return out;
}

// Adiciona um evento ao documento (chamado quando o estado de um foco muda)
void addEvent(JsonArray events, const char* head, const char* mode,
              bool redBurnt, bool yellowBurnt, bool greenBurnt, bool nodeOk) {
  JsonObject e = events.add<JsonObject>();
  e["event_id"] = BOOT_ID + "-" + String(++seq);
  e["head"] = head;
  e["ts"] = isoNow();
  e["mode"] = mode;                       // "normal" | "flashing_yellow" | "off"
  JsonObject l = e["lamps"].to<JsonObject>();
  l["red"]["state"]    = redBurnt    ? "burnt" : "ok";
  l["yellow"]["state"] = yellowBurnt ? "burnt" : "ok";
  l["green"]["state"]  = greenBurnt  ? "burnt" : "ok";
  e["node_ok"] = nodeOk;
}

int postBatch(const String& body) {
  WiFiClientSecure client;
  client.setCACert(ROOT_CA_PEM);          // ou o bundle de CAs do core
  HTTPClient http;
  http.begin(client, INGEST_URL);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-api-key", API_KEY);
  http.setTimeout(10000);
  int code = http.POST(body);
  http.end();
  return code;                             // 200 → limpa buffer; 5xx/<0 → mantém e tenta depois
}

void setup() {
  BOOT_ID = String(esp_random() & 0xFFFFFF, HEX);
  configTime(0, 0, "pool.ntp.br", "a.st1.ntp.br");
  // ... WiFi.begin(), carregar API_KEY da NVS ...
}
```

> **Wi-Fi da USP:** a rede `eduroam` usa WPA2-Enterprise (usuário/senha), que o ESP32 suporta (`esp_eap_client`), mas é mais trabalhoso. Para o piloto, um roteador 4G ou um hotspot WPA2-PSK é mais simples.
