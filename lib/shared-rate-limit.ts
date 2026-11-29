import { createHmac, randomInt } from "node:crypto";
import { isIP } from "node:net";
import { prisma } from "@/lib/prisma";
import { getSessionSecret } from "@/lib/env-validator";

export function getTrustedClientIp(request: Request): string | null {
  const hops = Number(process.env.TRUSTED_PROXY_HOPS || "0");
  if (!Number.isInteger(hops) || hops < 1 || hops > 10) return null;
  const forwarded = request.headers.get("x-forwarded-for");
  if (!forwarded || forwarded.length > 1024) return null;
  const address = forwarded.split(",").at(-hops)?.trim();
  if (!address) return null;
  if (isIP(address)) return address.toLowerCase();
  const withPort = address.match(/^\[([^\]]+)\]:\d+$/)?.[1] ?? address.match(/^([\d.]+):\d+$/)?.[1];
  return withPort && isIP(withPort) ? withPort.toLowerCase() : null;
}

export async function consumeRateLimit(scope: string, identity: string, limit: number, seconds = 60) {
  const key = createHmac("sha256", getSessionSecret()).update(`rate-limit:${scope}:${identity}`).digest("hex");
  const [row] = await prisma.$queryRaw<{ count: number; retryAfter: number }[]>`
    INSERT INTO "rate_limit_windows" ("key", "count", "expiresAt")
    VALUES (${key}, 1, timezone('UTC', statement_timestamp()) + make_interval(secs => ${seconds}))
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "rate_limit_windows"."expiresAt" <= timezone('UTC', statement_timestamp())
        THEN 1 ELSE LEAST("rate_limit_windows"."count" + 1, ${limit + 1}) END,
      "expiresAt" = CASE WHEN "rate_limit_windows"."expiresAt" <= timezone('UTC', statement_timestamp())
        THEN EXCLUDED."expiresAt" ELSE "rate_limit_windows"."expiresAt" END
    RETURNING "count", GREATEST(1, ceil(EXTRACT(EPOCH FROM "expiresAt" - timezone('UTC', statement_timestamp())))::int) AS "retryAfter"
  `;

  if (randomInt(64) === 0) {
    void prisma.$executeRaw`
      DELETE FROM "rate_limit_windows" WHERE "key" IN (
        SELECT "key" FROM "rate_limit_windows"
        WHERE "expiresAt" <= timezone('UTC', statement_timestamp())
        ORDER BY "expiresAt" LIMIT 500 FOR UPDATE SKIP LOCKED
      )
    `.catch(() => undefined);
  }
  return { allowed: row.count <= limit, retryAfter: row.retryAfter };
}
