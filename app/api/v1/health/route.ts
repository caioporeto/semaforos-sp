// GET /api/v1/health — teste de conectividade e relógio de referência para a controladora.
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({ ok: true, api_version: "v1", server_time: new Date().toISOString() });
}
