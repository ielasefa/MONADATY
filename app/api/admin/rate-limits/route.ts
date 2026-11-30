import { logError } from "@/lib/logger";
import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedAdmin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET(_request: NextRequest) {
  const admin = await getAuthenticatedAdmin();
  if (!admin) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const now = new Date();
    const hourAgo = new Date(now.getTime() - 3600000);
    const dayAgo = new Date(now.getTime() - 86400000);

    const [totalRequests, blockedCount, slowCount, recentLogs, topIps] = await Promise.all([
      prisma.rateLimitLog.aggregate({ where: { createdAt: { gte: dayAgo } }, _sum: { requestCount: true } }),
      prisma.rateLimitLog.aggregate({ where: { blocked: true, createdAt: { gte: dayAgo } }, _sum: { requestCount: true } }),
      prisma.rateLimitLog.aggregate({ where: { duration: { gt: 1000 }, createdAt: { gte: hourAgo } }, _sum: { requestCount: true } }),
      prisma.rateLimitLog.findMany({
        where: { createdAt: { gte: hourAgo } },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
      prisma.rateLimitLog.groupBy({
        by: ["ip"],
        where: { createdAt: { gte: dayAgo }, blocked: true, ip: { not: "" } },
        _sum: { requestCount: true },
        orderBy: { _sum: { requestCount: "desc" } },
        take: 10,
      }),
    ]);

    return NextResponse.json({
      totalRequests: totalRequests._sum.requestCount ?? 0,
      blockedCount: blockedCount._sum.requestCount ?? 0,
      slowCount: slowCount._sum.requestCount ?? 0,
      recentLogs,
      topAttackers: topIps.map(i => ({ ip: i.ip, count: i._sum.requestCount ?? 0 })),
    });
  } catch (err) {
    logError(err, "Failed to fetch rate limits:");
    return NextResponse.json({ error: "Failed to fetch rate limits" }, { status: 500 });
  }
}
