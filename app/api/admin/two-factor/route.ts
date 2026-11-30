import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { toDataURL } from "qrcode";
import { prisma } from "@/lib/prisma";
import { authGuard } from "@/lib/inventory-api";
import { createAuditLog } from "@/lib/audit";
import { logError } from "@/lib/logger";
import { consumeRateLimit, getTrustedClientIp } from "@/lib/shared-rate-limit";
import { logRateLimitResult } from "@/lib/rate-limit-log";
import {
  consumeAuthenticator, createAuthenticator, createRecoveryCodes, getAuthenticatorStep,
  isAuthenticatorConfigured, lockAdmin,
} from "@/lib/admin-two-factor";

const setupLifetime = 10 * 60_000;

export async function GET(request: Request) {
  const auth = await authGuard(request);
  if (auth instanceof NextResponse) return auth;
  const factor = await prisma.twoFactor.findUnique({
    where: { adminId: auth.admin.id },
    select: { enabled: true },
  });
  return NextResponse.json({ enabled: Boolean(factor?.enabled), configured: isAuthenticatorConfigured() });
}

export async function POST(request: Request) {
  const auth = await authGuard(request);
  if (auth instanceof NextResponse) return auth;
  const startedAt = Date.now();
  const ip = getTrustedClientIp(request);
  const response = await updateAuthenticator(request, auth.admin);
  await logRateLimitResult("/api/admin/two-factor", ip, response.status, startedAt);
  return response;
}

async function updateAuthenticator(request: Request, admin: { id: string; email: string }) {
  try {
    const limit = await consumeRateLimit("admin-two-factor", admin.id, 10);
    if (!limit.allowed) {
      return NextResponse.json({ code: "RATE_LIMITED" }, { status: 429, headers: { "Retry-After": String(limit.retryAfter) } });
    }

    const body = await request.json().catch(() => null);
    const action = body?.action;
    const password = body?.password;
    const code = typeof body?.code === "string" && body.code.length <= 64 ? body.code.trim() : "";
    if (!["setup", "confirm", "disable"].includes(action) || typeof password !== "string" || !password || password.length > 512) {
      return NextResponse.json({ code: "INVALID_REQUEST" }, { status: 400 });
    }
    if (action !== "disable" && !isAuthenticatorConfigured()) {
      return NextResponse.json({ code: "AUTHENTICATOR_UNAVAILABLE" }, { status: 503 });
    }

    const credentials = await prisma.admin.findUnique({
      where: { id: admin.id }, select: { passwordHash: true },
    });
    if (!credentials || !await bcrypt.compare(password, credentials.passwordHash)) {
      return NextResponse.json({ code: "INVALID_PASSWORD" }, { status: 403 });
    }

    const nextFactor = action === "setup" ? createAuthenticator(admin) : null;
    const result = await prisma.$transaction(async tx => {
      await lockAdmin(tx, admin.id);
      const current = await tx.admin.findUnique({
        where: { id: admin.id }, select: { passwordHash: true, mustChangePassword: true },
      });
      if (!current || current.mustChangePassword || current.passwordHash !== credentials.passwordHash) {
        return { status: 403, code: "INVALID_PASSWORD" } as const;
      }
      const factor = await tx.twoFactor.findUnique({ where: { adminId: admin.id } });

      if (nextFactor) {
        if (factor?.enabled) return { status: 409, code: "ALREADY_ENABLED" } as const;
        const pending = { secret: nextFactor.encryptedSecret, enabled: false, verified: false, lastUsedStep: -1 };
        await tx.twoFactor.upsert({
          where: { adminId: admin.id }, create: { adminId: admin.id, ...pending }, update: pending,
        });
        return { status: 200 } as const;
      }

      if (action === "confirm") {
        if (!factor || factor.enabled || Date.now() - factor.updatedAt.getTime() > setupLifetime) {
          return { status: 409, code: "SETUP_EXPIRED" } as const;
        }
        const lastUsedStep = getAuthenticatorStep(factor, code);
        if (lastUsedStep === null) return { status: 400, code: "INVALID_CODE" } as const;
        await tx.twoFactor.update({
          where: { id: factor.id }, data: { enabled: true, verified: true, lastUsedStep },
        });
        return { status: 200, enabled: true, recoveryCodes: await createRecoveryCodes(tx, admin.id) } as const;
      }

      if (!factor?.enabled || !await consumeAuthenticator(tx, factor, code)) {
        return { status: 400, code: "INVALID_CODE" } as const;
      }
      await tx.twoFactor.delete({ where: { id: factor.id } });
      await tx.recoveryCode.deleteMany({ where: { adminId: admin.id } });
      return { status: 200, enabled: false } as const;
    });

    if ("code" in result) return NextResponse.json({ code: result.code }, { status: result.status });
    if (nextFactor) {
      return NextResponse.json({ setupKey: nextFactor.setupKey, qrCode: await toDataURL(nextFactor.uri, { width: 192 }) });
    }
    await createAuditLog({ adminId: admin.id, action: "security_change", entity: "TwoFactor", newValue: String(result.enabled) });
    return NextResponse.json({ enabled: result.enabled, recoveryCodes: "recoveryCodes" in result ? result.recoveryCodes : undefined });
  } catch (error) {
    logError(error, "ADMIN_TWO_FACTOR");
    return NextResponse.json({ code: "SERVER_ERROR" }, { status: 500 });
  }
}
