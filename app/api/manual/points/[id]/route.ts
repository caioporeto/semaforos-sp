// DELETE /api/manual/points/:id — exclui um ponto criado MANUALMENTE (protegido por login).
// Pontos com sensor não podem ser excluídos por aqui.
import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { apiError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return apiError(400, "invalid_id", "Id inválido");
  const rows = await query<{ code: string }>(
    "delete from intersections where id = $1 and source = 'manual' returning code", [id]);
  if (!rows.length) return apiError(404, "not_found", "Ponto manual não encontrado (pontos com sensor não podem ser excluídos)");
  return NextResponse.json({ ok: true, deleted: rows[0].code });
}
