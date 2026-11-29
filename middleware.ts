import { NextResponse, type NextRequest } from "next/server";
import {
  MUST_CHANGE_COOKIE,
  SESSION_COOKIE,
  SESSION_COOKIE_OPTIONS,
  verifySessionToken,
} from "@/lib/session-token";

function contentSecurityPolicy(nonce: string): string {
  const development = process.env.NODE_ENV === "development";
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "form-action 'self'",
    "manifest-src 'self'",
    `script-src 'self' 'nonce-${nonce}'${development ? " 'unsafe-eval'" : ""}`,
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "worker-src 'self'",
    "connect-src 'self'" + (development ? " ws: wss:" : ""),
  ].join("; ");
}

function preventCaching(response: NextResponse): NextResponse {
  response.headers.set(
    "Cache-Control",
    "no-cache, no-store, max-age=0, must-revalidate, s-maxage=0, proxy-revalidate",
  );
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Expires", "0");
  response.headers.set("Surrogate-Control", "no-store");
  return response;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete("x-admin-pathname");
  requestHeaders.delete("x-admin-route");
  requestHeaders.delete("x-nonce");
  requestHeaders.delete("content-security-policy");

  const isAdminPage = pathname === "/admin" || pathname.startsWith("/admin/");
  const isAdminApi = pathname === "/api/admin" || pathname.startsWith("/api/admin/");
  if (isAdminPage || isAdminApi) {
    requestHeaders.set("x-admin-pathname", pathname);
    requestHeaders.set("x-admin-route", "1");
  }

  const nonce = btoa(crypto.randomUUID());
  const policy = contentSecurityPolicy(nonce);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", policy);
  const responseWithPolicy = (response: NextResponse) => {
    response.headers.set("Content-Security-Policy", policy);
    return isAdminPage || isAdminApi ? preventCaching(response) : response;
  };

  const res = responseWithPolicy(NextResponse.next({ request: { headers: requestHeaders } }));
  if (!isAdminPage) return res;

  const signed = request.cookies.get(SESSION_COOKIE)?.value;
  const mustChange = request.cookies.get(MUST_CHANGE_COOKIE)?.value === "1";

  if (pathname === "/admin/login") {
    if (signed) {
      const token = await verifySessionToken(signed);
      if (!token) {
        const staleRes = responseWithPolicy(
          NextResponse.next({ request: { headers: requestHeaders } }),
        );
        const delOpts = { ...SESSION_COOKIE_OPTIONS, maxAge: 0 };
        staleRes.cookies.set(SESSION_COOKIE, "", delOpts);
        staleRes.cookies.set(MUST_CHANGE_COOKIE, "", delOpts);
        return staleRes;
      }
    }
    // The middleware cannot verify DB revocation. Always permit the login page;
    // a current session may simply authenticate again, and a revoked token cannot loop.
    return res;
  }

  if (!signed) {
    const loginUrl = new URL("/admin/login", request.url);
    loginUrl.searchParams.set("redirect", pathname);
    const redirectRes = responseWithPolicy(NextResponse.redirect(loginUrl));
    redirectRes.cookies.set("x-admin-pathname", "", { path: "/", maxAge: 0 });
    return redirectRes;
  }

  const token = await verifySessionToken(signed);
  if (!token) {
    const redirectRes = responseWithPolicy(
      NextResponse.redirect(new URL("/admin/login", request.url)),
    );
    const delOpts = { ...SESSION_COOKIE_OPTIONS, maxAge: 0 };
    redirectRes.cookies.set(SESSION_COOKIE, "", delOpts);
    redirectRes.cookies.set(MUST_CHANGE_COOKIE, "", delOpts);
    redirectRes.cookies.set("x-admin-pathname", "", { path: "/", maxAge: 0 });
    return redirectRes;
  }

  if (mustChange && pathname !== "/admin/change-password") {
    const redirectRes = responseWithPolicy(
      NextResponse.redirect(new URL("/admin/change-password", request.url)),
    );
    redirectRes.cookies.set("x-admin-pathname", "", { path: "/", maxAge: 0 });
    return redirectRes;
  }

  return res;
}

export const config = {
  matcher: [
    "/admin/:path*",
    "/api/admin/:path*",
    "/((?!api/|_next/|uploads/|images/|icons/|fonts/|sw\\.js|favicon\\.ico|robots\\.txt|sitemap\\.xml|manifest\\.webmanifest).*)",
  ],
};
