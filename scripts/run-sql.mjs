// Executa um arquivo .sql no banco. Uso: node scripts/run-sql.mjs caminho.sql
import fs from "node:fs";
import pg from "pg";
const client = new pg.Client({ connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL });
await client.connect();
await client.query(fs.readFileSync(process.argv[2], "utf8"));
console.log("✔ executado", process.argv[2]);
await client.end();
