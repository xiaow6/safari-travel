/**
 * Optimistic page guard for SAFIRI_AUTH_MODE=required: without a session
 * cookie the home page redirects to /login. This only checks presence; every
 * API route still validates the session itself. /collect/[token] traveller
 * links are not matched and stay token-only.
 */
import { NextResponse, type NextRequest } from "next/server";
import { getAuthMode } from "@/lib/server/config";

const SESSION_COOKIE = "safiri_session";

export function proxy(request: NextRequest) {
  if (getAuthMode() !== "required") return NextResponse.next();
  if (request.cookies.get(SESSION_COOKIE)?.value) return NextResponse.next();
  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = {
  matcher: ["/"],
};
