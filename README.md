# Monitoramento de Semáforos · São Paulo (piloto)

Plataforma que mapeia pontos semafóricos com **falhas críticas** (amarelo piscante, LED queimado e, como sugestão, semáforo apagado), prioriza a manutenção e deixa os dados prontos para uma **API pública** futura.

```
ESP32 sensores ─► ESP32 controladora ─HTTPS─► POST /api/v1/ingest ─► ingest_batch() ─► Postgres + PostGIS
                                                                                            │
                     Dashboard (Next.js, polling 15 s) ◄── /api/dashboard ◄─────────────────┤
                     Apps de navegação (futuro)       ◄── /api/v1/points (GeoJSON) ◄────────┘
```

## Stack (100% gratuita) e por quê

| Camada | Escolha | Motivo |
|---|---|---|
| App (front + API) | **Next.js 16 + TypeScript** | Dashboard e endpoints no mesmo projeto, deploy em um clique |
| Hospedagem | **Vercel** (Hobby) | Grátis, HTTPS automático, integra com GitHub |
| Banco | **Postgres + PostGIS na Neon** (Free) | Consultas por raio/região, mesmo SQL local e em produção |
| Mapa | **MapLibre + OpenFreeMap** | Grátis, sem chave de API |
| Validação | **zod** | Validação rigorosa do payload da controladora |

Operações manuais (reportar/resolver/excluir) no dashboard: ver [docs/api.md](docs/api.md#operações-manuais). Simplificações do piloto (e o que muda na escala) estão em [docs/schema.md](docs/schema.md#para-a-escala-não-feito-no-piloto-de-propósito).

## Documentação

- [docs/contrato-ingestao.md](docs/contrato-ingestao.md): **para a equipe de hardware** (protocolo, payload, autenticação, timestamps, buffer offline, respostas, exemplo de firmware)
- [docs/schema.md](docs/schema.md): modelo de dados, status, critério de prioridade
- [docs/api.md](docs/api.md): endpoints (ingestão, API pública v1, dashboard)

## Rodar localmente

Requisitos: Node 20+ e Docker (ou um Postgres com PostGIS).

```bash
npm install
cp .env.example .env.local          # ajuste DASHBOARD_PASSWORD e SESSION_SECRET
docker compose up -d                # Postgres + PostGIS em localhost:5432
npm run db:migrate                  # cria o schema
npm run db:seed:pilot               # controladora + 2 focos reais do piloto (USP)
npm run db:seed:sim                 # ~60 pontos SIMULADOS pela cidade
npm run key:controller -- CTRL-USP-01   # gera a chave da controladora (mostrada uma vez)
npm run dev                         # http://localhost:3000
```

Em outro terminal, simule a controladora:

```bash
CONTROLLER_KEY=sk_ctrl_... npm run sim -- --scenario test   # 12 verificações automáticas
CONTROLLER_KEY=sk_ctrl_... npm run sim -- --scenario live   # envia eventos, quedas de Wi-Fi e heartbeats continuamente
```

## Produção (como está configurado)

- **Site:** https://semaforos-sp.vercel.app, na Vercel da conta caioporeto@gmail.com, projeto `semaforos-sp`.
- **Código:** repositório privado `caioporeto/semaforos-sp`. Cada push na `main` gera um deploy automático.
- **Banco:** Neon criado pela integração da Vercel (`neon-cobalt-blanket`). A integração injeta `DATABASE_URL` (pooled) e `DATABASE_URL_UNPOOLED` (direta).
- **Build:** o `vercel.json` roda `scripts/setup-db.mjs` antes do `next build`. Ele aplica migrations pendentes, garante os dados do piloto e a chave da controladora e, se `SEED_SIMULATED=true`, recria os dados simulados. Ou seja, **não há passo manual de banco**.
- **Variáveis na Vercel:** `DASHBOARD_PASSWORD`, `SESSION_SECRET` (segredos, definidos pelo dono do projeto) e `SEED_SIMULATED=true`.
- **Trocar a senha do dashboard:** em *Settings → Environment Variables → DASHBOARD_PASSWORD → Edit*, e depois *Redeploy*.

Para rodar scripts contra o banco de produção no seu computador: `npx vercel link && npx vercel env pull .env.local` e depois `node --env-file=.env.local scripts/setup-db.mjs`.

> **Antes de apresentar:** rode `npm run db:seed:sim` de novo para "rejuvenescer" os simulados (o tempo em falha é relativo ao momento do seed, e os simulados ficam "vivos" por 3 dias). Os dados reais do piloto não são tocados.

**Limites gratuitos relevantes:** a Neon Free suspende o banco quando ocioso (a 1ª requisição demora ~1 s) e tem limite de armazenamento por branch, folgado para o piloto com 2 focos. O plano Hobby da Vercel é para uso não comercial (ok para projeto acadêmico).

## Scripts

| Comando | O que faz |
|---|---|
| `npm run db:migrate` | Aplica migrations pendentes de `db/migrations/` |
| `npm run db:seed:pilot` | Dados reais do piloto (idempotente) |
| `npm run db:seed:sim` | Recria só os dados simulados |
| `npm run key:controller -- <código> [--revoke]` | Gera ou revoga a chave de uma controladora |
| `npm run key:api -- "<nome>" [req/min]` | Gera a chave de um consumidor da API pública |
| `npm run sim -- --scenario test\|live [--url ...]` | Simulador de controladora |

## Protótipo × sugestões

Abra o dashboard com **`?sugestoes`** na URL (ex.: `/?scope=simulated&sugestoes`) para ver, com contorno azul tracejado, o que **não estava no protótipo**:

- **Do protótipo:** mapa municipal; lista "Pontos de Falha" com endereço, link do Maps e tempo em espera; KPIs de pontos críticos (ruas/avenidas/cruzamentos), tempo médio de espera (maior tempo e 3 maiores) e casos abertos há > 10 h.
- **Sugestões:** seletor Piloto/Simulados/Todos; lista ordenada pela nota de prioridade; filtros por região, tipo e tempo; card "Saúde do monitoramento" (sem comunicação ≠ OK); reparo médio em 30 dias; tela de critério de prioridade; status "Apagado".

## Estrutura

```
app/                 páginas (dashboard, login, config) e rotas de API
components/          Dashboard, MapView, WeightsForm
lib/                 acesso ao banco, autenticação, validação do contrato
db/migrations/       schema versionado (SQL)
db/seed/pilot.sql    dados reais do piloto
scripts/             migrate, seeds, geração de chaves
simulator/           simulador de controladora
docs/                documentação
```

⚠ **Pendente:** coordenadas exatas dos 2 focos do piloto. As de `db/seed/pilot.sql` são provisórias (Cidade Universitária).
