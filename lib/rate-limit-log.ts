import { createHash, randomInt } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";

export async function logRateLimitResult(endpoint: string, ip: string | null, status: number, startedAt: number) {
  try {
    const duration = Date.now() - startedAt;
    const minute = Math.floor(startedAt / 60_000);
    const id = createHash("sha256").update(JSON.stringify([endpoint, ip, status, minute, duration > 1000])).digest("hex");
    await prisma.rateLimitLog.upsert({
      where: { id },
      create: { id, endpoint, ip: ip ?? "", method: "POST", status, blocked: status === 429, duration, createdAt: new Date(minute * 60_000) },
      update: { requestCount: { increment: 1 } },
    });
    if (randomInt(64) === 0) {
      await prisma.$executeRaw`
        DELETE FROM rate_limit_logs WHERE id IN (
          SELECT id FROM rate_limit_logs
          WHERE "createdAt" < NOW() - interval '7 days'
          ORDER BY "createdAt" LIMIT 500 FOR UPDATE SKIP LOCKED
        )
      `;
    }
  } catch (error) {
    logError(error, "RATE_LIMIT_LOG");
  }
}
