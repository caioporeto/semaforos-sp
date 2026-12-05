import { attachDatabasePool } from "@vercel/functions";
import { Pool } from "pg";

// Neon + Vercel (Fluid compute): node-postgres em TCP com pool, como recomenda a Neon.
// DATABASE_URL = string *pooled* da Neon; migrations usam DATABASE_URL_UNPOOLED.
// O pool é criado no PRIMEIRO uso (não na importação), para o build não depender do banco.
// attachDatabasePool fecha conexões ociosas antes de a Vercel suspender a função.
const globalForPg = globalThis as unknown as { pgPool?: Pool };

export function getPool(): Pool {
  if (globalForPg.pgPool) return globalForPg.pgPool;
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL não definida (configure na Vercel ou rode `neon env pull`)");
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL, // inclui sslmode=require na Neon
    max: 5,
    idleTimeoutMillis: 10_000,
  });
  attachDatabasePool(pool);
  globalForPg.pgPool = pool;
  return pool;
}

export async function query<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const res = await getPool().query(text, params);
  return res.rows as T[];
}
