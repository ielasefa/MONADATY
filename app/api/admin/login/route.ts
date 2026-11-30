import { NextResponse } from "next/server";
import { validateCredentials, createSessionDB, SESSION_COOKIE, MUST_CHANGE_COOKIE, SESSION_COOKIE_OPTIONS } from "@/lib/auth";
import { consumeRateLimit, getTrustedClientIp } from "@/lib/shared-rate-limit";
import { requireOrigin } from "@/lib/csrf";
import { createAuditLog } from "@/lib/audit";
import { logError } from "@/lib/logger";
import { createDeviceSession } from "@/lib/device-sessions";
import { verifySessionToken } from "@/lib/session-token";
import { recordLogin } from "@/lib/login-history";
import { prisma } from "@/lib/prisma";
import { consumeAuthenticator, lockAdmin } from "@/lib/admin-two-factor";
import { logRateLimitResult } from "@/lib/rate-limit-log";

export async function POST(request: Request) {
  const originCheck = requireOrigin(request);
  if (originCheck) return originCheck;
  const startedAt = Date.now();
  const ip = getTrustedClientIp(request);
  const response = await signIn(request, ip);
  await logRateLimitResult("/api/admin/login", ip, response.status, startedAt);
  return response;
}

async function signIn(request: Request, ip: string | null) {
  try {
    const globalLimit = await consumeRateLimit("login", "all", 180);
    const networkLimit = globalLimit.allowed && ip ? await consumeRateLimit("login-network", ip, 45) : globalLimit;
    if (!networkLimit.allowed) {
      return NextResponse.json({ error: "Too many attempts" }, { status: 429, headers: { "Retry-After": String(networkLimit.retryAfter) } });
    }

    let body: { email?: string; password?: string; code?: unknown };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const { email, password } = body;

    if (!email || !password) {
      return NextResponse.json({ error: "Email and password are required" }, { status: 400 });
    }

    if (typeof email !== "string" || email.length > 254 || typeof password !== "string" || password.length > 512) {
      return NextResponse.json({ error: "Invalid input format" }, { status: 400 });
    }

    if (!email.includes("@") || !email.includes(".")) {
      return NextResponse.json({ error: "Invalid email format" }, { status: 400 });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const rateCheck = await consumeRateLimit("login-account", normalizedEmail, 10);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: `Too many attempts. Retry after ${rateCheck.retryAfter} seconds.` },
        { status: 429, headers: { "Retry-After": String(rateCheck.retryAfter) } },
      );
    }

    const { admin, valid } = await validateCredentials(normalizedEmail, password);
    const attempt = { adminId: admin?.id ?? "", ip: ip || "", userAgent: request.headers.get("user-agent") ?? "Unknown" };
    if (!valid || !admin) {
      await recordLogin({ ...attempt, success: false });
      return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
    }

    const code = typeof body.code === "string" && body.code.length <= 64 ? body.code.trim() : "";
    const result = await prisma.$transaction(async tx => {
      await lockAdmin(tx, admin.id);
      const current = await tx.admin.findUnique({
        where: { id: admin.id },
        select: { passwordHash: true, mustChangePassword: true },
      });
      if (!current || current.passwordHash !== admin.passwordHash) return { error: "INVALID_CREDENTIALS" } as const;

      const factor = await tx.twoFactor.findUnique({ where: { adminId: admin.id } });
      if (factor?.enabled && !code) return { error: "TWO_FACTOR_REQUIRED" } as const;
      if (factor?.enabled && !await consumeAuthenticator(tx, factor, code)) {
        return { error: "INVALID_TWO_FACTOR_CODE" } as const;
      }

      return { signed: await createSessionDB(admin.id, tx), mustChangePassword: current.mustChangePassword };
    });
    if ("error" in result) {
      if (result.error !== "TWO_FACTOR_REQUIRED") await recordLogin({ ...attempt, success: false });
      return NextResponse.json({ error: "Sign-in verification required", code: result.error }, { status: 401 });
    }

    const { signed, mustChangePassword } = result;
    const verified = await verifySessionToken(signed);
    if (verified) {
      try {
        await createDeviceSession({
          adminId: admin.id,
          token: verified.sessionId,
          ip: ip || "",
          userAgent: request.headers.get("user-agent") ?? "Unknown",
        });
      } catch (error) {
        logError(error, "DEVICE_SESSION_CREATE");
      }
    }
    await recordLogin({ ...attempt, success: true });

    const res = NextResponse.json({ success: true, mustChangePassword });
    res.cookies.set(SESSION_COOKIE, signed, SESSION_COOKIE_OPTIONS);
    res.cookies.set(MUST_CHANGE_COOKIE, mustChangePassword ? "1" : "0", SESSION_COOKIE_OPTIONS);
    res.headers.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");

    createAuditLog({ adminId: admin.id, action: "login", entity: "Admin", entityId: admin.id, ip: ip || "" });
    return res;
  } catch (e) {
    logError(e, "ADMIN_LOGIN");
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
