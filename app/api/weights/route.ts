// GET/PUT /api/weights — pesos do critério de priorização (protegido por login).
import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { getWeights } from "@/lib/dashboard";
import { apiError } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const score = z.number().min(0).max(1);
const schema = z.object({
  w_time: z.number().min(0).max(100), w_road: z.number().min(0).max(100),
  w_bus: z.number().min(0).max(100), w_recurrence: z.number().min(0).max(100),
  time_cap_hours: z.number().positive().max(720),
  bus_cap: z.number().positive().max(500),
  recurrence_cap: z.number().positive().max(100),
  recurrence_days: z.number().int().min(1).max(365),
  road_scores: z.object({ transito_rapido: score, arterial: score, coletora: score, local: score }),
}).refine((w) => w.w_time + w.w_road + w.w_bus + w.w_recurrence > 0, { message: "Algum peso deve ser > 0" });

export async function GET() {
  return NextResponse.json(await getWeights());
}

export async function PUT(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_weights", "Pesos inválidos",
    parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  const w = parsed.data;
  await query(`update priority_weights set w_time=$1, w_road=$2, w_bus=$3, w_recurrence=$4,
      time_cap_hours=$5, bus_cap=$6, recurrence_cap=$7, recurrence_days=$8, road_scores=$9, updated_at=now() where id=1`,
    [w.w_time, w.w_road, w.w_bus, w.w_recurrence, w.time_cap_hours, w.bus_cap, w.recurrence_cap, w.recurrence_days,
     JSON.stringify(w.road_scores)]);
  return NextResponse.json(await getWeights());
}
