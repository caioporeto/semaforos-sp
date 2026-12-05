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
  w_time: z.number().min(0).max(100), w_type: z.number().min(0).max(100), w_road: z.number().min(0).max(100),
  w_traffic: z.number().min(0).max(100), w_poi: z.number().min(0).max(100),
  time_cap_hours: z.number().positive().max(720), poi_radius_m: z.number().positive().max(5000),
  type_scores: z.object({ dark: score, flashing_yellow: score, lamp_failure_red: score, lamp_failure: score,
    no_communication: score, monitoring_fault: score }),
  road_scores: z.object({ transito_rapido: score, arterial: score, coletora: score, local: score }),
  poi_scores: z.object({ hospital: score, school: score }),
}).refine((w) => w.w_time + w.w_type + w.w_road + w.w_traffic + w.w_poi > 0, { message: "Algum peso deve ser > 0" });

export async function GET() {
  return NextResponse.json(await getWeights());
}

export async function PUT(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_weights", "Pesos inválidos",
    parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  const w = parsed.data;
  await query(`update priority_weights set w_time=$1, w_type=$2, w_road=$3, w_traffic=$4, w_poi=$5,
      time_cap_hours=$6, poi_radius_m=$7, type_scores=$8, road_scores=$9, poi_scores=$10, updated_at=now() where id=1`,
    [w.w_time, w.w_type, w.w_road, w.w_traffic, w.w_poi, w.time_cap_hours, w.poi_radius_m,
     JSON.stringify(w.type_scores), JSON.stringify(w.road_scores), JSON.stringify(w.poi_scores)]);
  return NextResponse.json(await getWeights());
}
