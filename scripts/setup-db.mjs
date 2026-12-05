// Prepara o banco durante o build (Vercel, via vercel.json) ou manualmente:
//   node --env-file=.env.local scripts/setup-db.mjs
// 1) aplica migrations pendentes  2) dados reais do piloto (idempotente)
// 3) se SEED_SIMULATED=true, recria os dados simulados (rejuvenesce a demonstração)
// Sem DATABASE_URL, apenas avisa e segue (o build não quebra).
import { execFileSync } from "node:child_process";

const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  console.warn("⚠ setup-db: DATABASE_URL não definida — pulando preparação do banco.");
  process.exit(0);
}
const run = (...args) => execFileSync(process.execPath, args, { stdio: "inherit", env: process.env });
run("scripts/migrate.mjs");
run("scripts/run-sql.mjs", "db/seed/pilot.sql");
run("scripts/run-sql.mjs", "db/seed/pilot-key.sql");
if (process.env.SEED_SIMULATED === "true") run("scripts/seed-simulated.mjs");
console.log("✔ setup-db concluído");
