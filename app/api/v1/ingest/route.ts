// POST /api/v1/ingest — adaptador HTTPS da ingestão.
// Só valida transporte/formato; a regra de negócio está em ingest_batch() no banco.
// Para adicionar MQTT no futuro: um assinante que faça exatamente estes 3 passos.
import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { apiError, readApiKey, sha256Hex } from "@/lib/http";
import { batchSchema, MAX_BODY_BYTES } from "@/lib/ingest-schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type IngestResult = {
  ok: boolean; error?: string; controller?: string; accepted?: number; duplicates?: number;
  rejected?: { index: number; event_id?: string; reason: string }[]; server_time?: string;
};

export async function POST(req: Request) {
  const key = readApiKey(req);
  if (!key) return apiError(401, "missing_api_key", "Envie a chave da controladora no header x-api-key");

  const raw = await req.text();
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES)
    return apiError(413, "payload_too_large", `Máximo ${MAX_BODY_BYTES} bytes por requisição; divida o lote`);

  let json: unknown;
  try { json = JSON.parse(raw); }
  catch { return apiError(400, "invalid_json", "Corpo não é JSON válido"); }

  const parsed = batchSchema.safeParse(json);
  if (!parsed.success) {
    return apiError(400, "invalid_payload", "Payload fora do contrato v1",
      parsed.error.issues.slice(0, 20).map((i) => ({ path: i.path.join("."), message: i.message })));
  }

  try {
    const [row] = await query<{ res: IngestResult }>("select ingest_batch($1, $2::jsonb) as res",
      [await sha256Hex(key), JSON.stringify(parsed.data)]);
    const res = row.res;
    if (!res.ok) {
      if (res.error === "unauthorized") return apiError(401, "unauthorized", "Chave inválida, revogada ou controladora inativa");
      if (res.error === "controller_mismatch") return apiError(403, "controller_mismatch", "O campo controller não corresponde à chave");
      return apiError(400, res.error ?? "rejected", "Lote rejeitado");
    }
    return NextResponse.json(res, { status: 200 });
  } catch (e) {
    console.error("ingest error", e);
    return apiError(500, "internal_error", "Erro interno; reenvie o mesmo lote mais tarde (é idempotente)");
  }
}
