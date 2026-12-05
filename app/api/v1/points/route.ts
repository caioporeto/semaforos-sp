// GET /api/v1/points — API pública (somente leitura) em GeoJSON.
// Pensada para consumidores externos (apps de navegação) desviarem de semáforos com falha.
// Autenticação por chave (x-api-key) + limite de requisições por minuto.
//
// Parâmetros: lat, lon, radius_m (máx. 50 km), only_failures (padrão true),
//             include_simulated (padrão false), limit (máx. 2000)
import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { apiError, readApiKey, sha256Hex } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const params = z.object({
  lat: z.coerce.number().min(-90).max(90).optional(),
  lon: z.coerce.number().min(-180).max(180).optional(),
  radius_m: z.coerce.number().positive().max(50_000).optional(),
  only_failures: z.enum(["true", "false"]).default("true"),
  include_simulated: z.enum(["true", "false"]).default("false"),
  limit: z.coerce.number().int().min(1).max(2000).default(500),
});

type Auth = { allowed: boolean; error?: string; limit?: number; remaining?: number; reset_at?: string };

export async function GET(req: Request) {
  const key = readApiKey(req);
  if (!key) return apiError(401, "missing_api_key", "Envie sua chave no header x-api-key");

  const [{ auth }] = await query<{ auth: Auth }>("select api_authorize($1) as auth", [await sha256Hex(key)]);
  const rl = auth.limit !== undefined ? {
    "X-RateLimit-Limit": String(auth.limit), "X-RateLimit-Remaining": String(auth.remaining),
    "X-RateLimit-Reset": String(auth.reset_at),
  } : undefined;
  if (!auth.allowed) {
    return auth.error === "rate_limited"
      ? apiError(429, "rate_limited", "Limite de requisições por minuto excedido", undefined, rl)
      : apiError(401, "unauthorized", "Chave inválida ou revogada");
  }

  const p = params.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!p.success) return apiError(400, "invalid_params", "Parâmetros inválidos",
    p.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })), rl);
  const q = p.data;

  const [{ fc }] = await query<{ fc: object }>(
    "select api_v1_points($1, $2, $3, $4, $5, $6) as fc",
    [q.lat ?? null, q.lon ?? null, q.radius_m ?? null, q.only_failures === "true", q.include_simulated === "true", q.limit]);

  return NextResponse.json({ ...fc, api_version: "v1", generated_at: new Date().toISOString() },
    { headers: { ...rl, "Cache-Control": "no-store" } });
}
