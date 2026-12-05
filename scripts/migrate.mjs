// Aplica as migrations de db/migrations em ordem, uma única vez cada.
// Uso: npm run db:migrate  (usa DATABASE_URL_UNPOOLED, a conexão direta da Neon, se existir)
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) { console.error("Defina DATABASE_URL_UNPOOLED ou DATABASE_URL (ex.: neon env pull)"); process.exit(1); }
const client = new pg.Client({ connectionString: url });
await client.connect();
await client.query(`create table if not exists schema_migrations (
  name text primary key, applied_at timestamptz not null default now())`);
const dir = path.join(process.cwd(), "db", "migrations");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const { rows } = await client.query("select name from schema_migrations");
const done = new Set(rows.map((r) => r.name));
for (const f of files) {
  if (done.has(f)) continue;
  const sql = fs.readFileSync(path.join(dir, f), "utf8");
  try {
    await client.query("begin");
    await client.query(sql);
    await client.query("insert into schema_migrations(name) values ($1)", [f]);
    await client.query("commit");
    console.log("✔ aplicada", f);
  } catch (e) {
    await client.query("rollback");
    console.error("✘ falhou", f, "\n", e.message);
    process.exit(1);
  }
}
console.log("Migrations em dia.");
await client.end();
