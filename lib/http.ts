import { NextResponse } from "next/server";

// Formato padronizado de erro para todas as APIs:
// { "error": { "code": "invalid_payload", "message": "...", "details": [...] } }
export function apiError(status: number, code: string, message: string, details?: unknown, headers?: HeadersInit) {
  return NextResponse.json({ error: { code, message, ...(details ? { details } : {}) } }, { status, headers });
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Chave por header x-api-key (ou Authorization: Bearer <chave>)
export function readApiKey(req: Request): string | null {
  const k = req.headers.get("x-api-key");
  if (k) return k.trim();
  const auth = req.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return null;
}
