// POST /api/manual/report — reporta falha manualmente (protegido por login).
// Em ponto existente: { intersection_id, status, failed_lamps?, note?, head_ids? }
// Em ponto novo:      { new_point: {...}, status, failed_lamps?, note? }
import { NextResponse } from "next/server";
import { z } from "zod";
import { getPool } from "@/lib/db";
import { apiError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const lamp = z.enum(["red", "yellow", "green"]);
const schema = z.object({
  intersection_id: z.uuid().optional(),
  new_point: z.object({
    name: z.string().trim().min(3).max(120),
    address: z.string().trim().max(200).optional(),
    lat: z.number().min(-24.1).max(-23.3),
    lon: z.number().min(-47.0).max(-46.3),
    location_type: z.enum(["rua", "avenida", "cruzamento"]).default("cruzamento"),
    road_hierarchy: z.enum(["transito_rapido", "arterial", "coletora", "local"]).default("local"),
    district: z.string().trim().max(60).optional(),
    traffic_level: z.number().int().min(1).max(5).default(3),
  }).optional(),
  status: z.enum(["flashing_yellow", "lamp_failure", "dark", "monitoring_fault"]),
  failed_lamps: z.array(lamp).max(3).default([]),
  note: z.string().trim().max(500).optional(),
  head_ids: z.array(z.uuid()).min(1).optional(),
}).refine((b) => !!b.intersection_id !== !!b.new_point, { message: "Informe um ponto existente OU um ponto novo" })
  .refine((b) => b.status !== "lamp_failure" || b.failed_lamps.length > 0, { message: "Informe qual LED está queimado" });

export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_report", parsed.error.issues[0]?.message ?? "Dados inválidos",
    parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  const b = parsed.data;
  const client = await getPool().connect();
  try {
    await client.query("begin");
    let id = b.intersection_id;
    if (b.new_point) {
      const p = b.new_point;
      const r = await client.query<{ id: string }>(
        `select manual_create_point($1, $2, $3, $4, $5::location_type, $6::road_hierarchy, $7, $8) as id`,
        [p.name, p.address ?? null, p.lat, p.lon, p.location_type, p.road_hierarchy, p.district ?? null, p.traffic_level]);
      id = r.rows[0].id;
    }
    await client.query(`select manual_set_status($1, $2::head_status, $3::lamp_color[], $4, $5::uuid[])`,
      [id, b.status, b.status === "lamp_failure" ? b.failed_lamps : [], b.note ?? null, b.head_ids ?? null]);
    await client.query("commit");
    return NextResponse.json({ ok: true, intersection_id: id });
  } catch (e) {
    await client.query("rollback");
    const msg = e instanceof Error ? e.message : "erro";
    console.error("manual report", e);
    return apiError(400, "report_failed", msg);
  } finally {
    client.release();
  }
}
