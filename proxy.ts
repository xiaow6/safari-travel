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
  const login = new URL("/login", request.url);
  // A failed single sign-on returns to /?signin_error=<code>: keep the code for the sign-in page.
  const signInError = request.nextUrl.searchParams.get("signin_error");
  if (signInError && /^[a-z_]{1,40}$/.test(signInError)) login.searchParams.set("signin_error", signInError);
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ["/"],
};
