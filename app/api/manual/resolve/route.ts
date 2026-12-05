// POST /api/manual/resolve — marca um ponto como resolvido (protegido por login).
// { intersection_id, note? } → fecha os casos abertos e volta os focos em falha para "ok".
import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { apiError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({ intersection_id: z.uuid(), note: z.string().trim().max(500).optional() });

export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_request", "Informe o ponto a resolver");
  try {
    const [{ n }] = await query<{ n: number }>("select manual_resolve($1, $2) as n",
      [parsed.data.intersection_id, parsed.data.note || null]);
    return NextResponse.json({ ok: true, heads_resolved: n });
  } catch (e) {
    console.error("manual resolve", e);
    return apiError(400, "resolve_failed", e instanceof Error ? e.message : "erro");
  }
}
