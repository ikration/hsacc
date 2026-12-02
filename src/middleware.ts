import { NextResponse, type NextRequest } from "next/server";
// Cheap first gate: no session cookie means go to login. The real check happens on the server for every page and action.
// The Android app's API (/api/mobile) signs in with a bearer token instead and checks it in each endpoint.
export function middleware(req: NextRequest) {
  const open = ["/login", "/setup", "/_next", "/logo.png", "/hs-logo.png", "/icons/", "/icon.png", "/apple-icon.png", "/manifest.webmanifest", "/favicon.ico", "/api/mobile/"];
  if (open.some((p) => req.nextUrl.pathname.startsWith(p))) return NextResponse.next();
  if (!req.cookies.get("hs_session")) return NextResponse.redirect(new URL("/login", req.url));
  return NextResponse.next();
}
export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
