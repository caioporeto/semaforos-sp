// Gera uma chave nova, grava só o hash (sha256) e mostra a chave UMA vez.
//   npm run key:controller -- CTRL-USP-01           → chave da controladora
//   npm run key:controller -- CTRL-USP-01 --revoke  → revoga todas as chaves dela
//   npm run key:api -- "Nome do consumidor" [limite/min] → chave da API pública
import crypto from "node:crypto";
import pg from "pg";

const [kind, target, extra] = process.argv.slice(2);
if (!kind || !target) { console.error("Uso: issue-key.mjs controller|api <código|nome> [--revoke|limite]"); process.exit(1); }
const db = new pg.Client({ connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL });
await db.connect();

const prefix = kind === "controller" ? "sk_ctrl_" : "sk_api_";
const key = prefix + crypto.randomBytes(24).toString("hex");
const hash = crypto.createHash("sha256").update(key).digest();

if (kind === "controller") {
  if (extra === "--revoke") {
    const r = await db.query("select revoke_controller_keys($1) as n", [target]);
    console.log(`Chaves revogadas: ${r.rows[0].n}`);
  } else {
    const c = await db.query("select id from controllers where code = $1", [target]);
    if (!c.rowCount) { console.error(`Controladora ${target} não existe`); process.exit(1); }
    await db.query("insert into controller_credentials (controller_id, key_prefix, key_hash) values ($1,$2,$3)",
      [c.rows[0].id, key.slice(0, 16), hash]);
    console.log(`Chave da controladora ${target} (guarde agora, não será mostrada de novo):\n\n${key}\n`);
  }
} else {
  const limit = Number(extra) || 60;
  await db.query("insert into api_clients (name, key_prefix, key_hash, rate_limit_per_min) values ($1,$2,$3,$4)",
    [target, key.slice(0, 15), hash, limit]);
  console.log(`Chave da API para "${target}" (${limit} req/min):\n\n${key}\n`);
}
await db.end();
