// Protege o dashboard e suas APIs internas. As APIs /api/v1/* têm autenticação própria por chave.
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth";

export async function proxy(req: NextRequest) {
  const ok = await verifySessionToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (ok) return NextResponse.next();
  if (req.nextUrl.pathname.startsWith("/api/"))
    return NextResponse.json({ error: { code: "unauthenticated", message: "Faça login" } }, { status: 401 });
  const url = new URL("/login", req.url);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/", "/config", "/api/dashboard/:path*", "/api/weights/:path*", "/api/manual/:path*"],
};
