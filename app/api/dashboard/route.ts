// GET /api/dashboard?scope=real|simulated|all — dados do dashboard (protegido por login).
import { NextResponse } from "next/server";
import { getDashboardData, parseScope } from "@/lib/dashboard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const scope = parseScope(new URL(req.url).searchParams.get("scope"));
  return NextResponse.json(await getDashboardData(scope), { headers: { "Cache-Control": "no-store" } });
}
