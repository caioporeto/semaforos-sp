# Endpoints

Todas as respostas são JSON. Os erros seguem um formato único:

```json
{ "error": { "code": "invalid_params", "message": "Parâmetros inválidos", "details": [ ... ] } }
```

## API externa (versionada em `/api/v1`)

| Método | Rota | Autenticação | Uso |
|---|---|---|---|
| `POST` | `/api/v1/ingest` | `x-api-key` da **controladora** | Envio de eventos e heartbeats. Ver [contrato-ingestao.md](contrato-ingestao.md). |
| `GET` | `/api/v1/health` | nenhuma | Conectividade e `server_time`. |
| `GET` | `/api/v1/points` | `x-api-key` do **consumidor** | API pública para apps de navegação (GeoJSON). |

### `GET /api/v1/points`

Pensada para serviços como Google Maps, Waze ou Uber evitarem semáforos com falha.

| Parâmetro | Padrão | Descrição |
|---|---|---|
| `lat`, `lon`, `radius_m` | — | Filtro por raio (máx. 50 km). Sem eles, retorna a cidade toda. |
| `only_failures` | `true` | `false` inclui pontos funcionando. |
| `include_simulated` | `false` | Para demonstração. Cada ponto traz `simulated`. |
| `limit` | `500` | Máx. 2000. |

```bash
curl "https://<domínio>/api/v1/points?lat=-23.5605&lon=-46.6573&radius_m=2000" -H "x-api-key: sk_api_..."
```

```json
{
  "type": "FeatureCollection",
  "features": [{
    "type": "Feature",
    "geometry": { "type": "Point", "coordinates": [-46.6491, -23.568] },
    "properties": { "id": "…", "code": "USP-P01", "name": "Av. … × …",
                    "status": "flashing_yellow", "since": "2026-12-05T12:42:05Z",
                    "impact": "high", "simulated": false }
  }],
  "api_version": "v1",
  "generated_at": "…"
}
```

- `impact`: `high` (apagado/amarelo piscante), `medium` (LED queimado), `unknown` (sem comunicação/falha no sensor). É o campo que um app de rotas usaria para penalizar o trecho.
- **Limite de uso:** por chave, por minuto (padrão 60). Cabeçalhos `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`; ao exceder, `429 rate_limited`.
- **Chaves:** `npm run key:api -- "Nome do consumidor" 120` (120 req/min).
- Só expõe dados públicos (localização, status, desde quando). Nada sobre o equipamento.
- Mudanças incompatíveis no futuro → `/api/v2`, mantendo a v1 ativa.

## API interna do dashboard (sessão de login)

| Método | Rota | Uso |
|---|---|---|
| `POST` | `/api/login`, `/api/logout` | Sessão (cookie assinado, 7 dias) |
| `GET` | `/api/dashboard?scope=real\|simulated\|all` | KPIs + pontos (o dashboard consulta a cada 15 s) |
| `GET` / `PUT` | `/api/weights` | Critério de prioridade |
