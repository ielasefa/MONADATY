import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { getAuthenticatedAdmin, MUST_CHANGE_COOKIE, SESSION_COOKIE_OPTIONS } from "@/lib/auth";
import { requireOrigin } from "@/lib/csrf";
import { consumeRateLimit, getTrustedClientIp } from "@/lib/shared-rate-limit";
import { createAuditLog } from "@/lib/audit";
import { logError } from "@/lib/logger";
import { logRateLimitResult } from "@/lib/rate-limit-log";

export async function POST(request: Request) {
  const originCheck = requireOrigin(request);
  if (originCheck) return originCheck;

  const startedAt = Date.now();
  const ip = getTrustedClientIp(request);
  const response = await changePassword(request, ip || "");
  await logRateLimitResult("/api/admin/change-password", ip, response.status, startedAt);
  return response;
}

async function changePassword(request: Request, ip: string) {
  try {
    const globalLimit = await consumeRateLimit("change-pw", "all", 120);
    if (!globalLimit.allowed) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": String(globalLimit.retryAfter) } });
    }
    const admin = await getAuthenticatedAdmin({ allowPasswordChange: true });
    if (!admin) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const accountLimit = await consumeRateLimit("change-pw-account", admin.id, 5);
    if (!accountLimit.allowed) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": String(accountLimit.retryAfter) } });
    }

    const { currentPassword, newPassword, confirmPassword } = await request.json();

    if (!currentPassword || !newPassword || !confirmPassword) {
      return NextResponse.json({ error: "All fields are required" }, { status: 400 });
    }

    if (newPassword.length < 12) {
      return NextResponse.json({ error: "New password must be at least 12 characters" }, { status: 400 });
    }

    if (newPassword !== confirmPassword) {
      return NextResponse.json({ error: "Passwords do not match" }, { status: 400 });
    }

    const adminRecord = await prisma.admin.findUnique({ where: { id: admin.id } });
    if (!adminRecord) {
      return NextResponse.json({ error: "Admin not found" }, { status: 404 });
    }

    const valid = await bcrypt.compare(currentPassword, adminRecord.passwordHash);
    if (!valid) {
      return NextResponse.json({ error: "Current password is incorrect" }, { status: 400 });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);

    await prisma.admin.update({
      where: { id: admin.id },
      data: {
        passwordHash,
        mustChangePassword: false,
        updatedAt: new Date(),
      },
    });

    createAuditLog({ adminId: admin.id, action: "password_change", entity: "Admin", entityId: admin.id, ip });

    const res = NextResponse.json({ success: true });
    res.cookies.set(MUST_CHANGE_COOKIE, "0", SESSION_COOKIE_OPTIONS);
    return res;
  } catch (e) {
    logError(e, "CHANGE_PASSWORD");
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
