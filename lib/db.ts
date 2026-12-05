import { attachDatabasePool } from "@vercel/functions";
import { Pool } from "pg";

// Neon + Vercel (Fluid compute): node-postgres em TCP com pool, como recomenda a Neon.
// DATABASE_URL = string *pooled* da Neon (host com "-pooler"), gravada por `neon env pull`
// ou pela integração Neon ↔ Vercel. Scripts de migration usam DATABASE_URL_UNPOOLED.
// attachDatabasePool fecha conexões ociosas antes de a Vercel suspender a função.
const globalForPg = globalThis as unknown as { pgPool?: Pool };

function createPool() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL não definida (rode `neon env pull` ou configure na Vercel)");
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL, // inclui sslmode=require na Neon
    max: 5,
    idleTimeoutMillis: 10_000,
  });
  attachDatabasePool(pool);
  return pool;
}

export const pool = globalForPg.pgPool ?? (globalForPg.pgPool = createPool());

export async function query<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const res = await pool.query(text, params);
  return res.rows as T[];
}
