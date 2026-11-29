import { logError } from "@/lib/logger";
import { NextRequest, NextResponse } from "next/server";
import { hasInventoryPermission } from "@/lib/inventory-api";
import { getAuthenticatedAdmin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET(request: NextRequest) {
  const admin = await getAuthenticatedAdmin();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!await hasInventoryPermission(admin, "inventory")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { searchParams } = new URL(request.url);
  const from = searchParams.get("from") ? new Date(searchParams.get("from")!) : new Date(0);
  const to = searchParams.get("to") ? new Date(searchParams.get("to")!) : new Date();

  try {
    const [totalProducts, totalStock, lowStockCount, outOfStockCount, movements] = await Promise.all([
      prisma.product.count(),
      prisma.product.aggregate({ _sum: { stock: true } }),
      prisma.product.count({ where: { stock: { gt: 0, lte: prisma.product.fields.lowStockThreshold } } }),
      prisma.product.count({ where: { stock: { lte: 0 } } }),
      prisma.inventoryMovement.findMany({
        where: { createdAt: { gte: from, lte: to } },
        include: {
          product: { select: { name: true } },
          warehouse: { select: { name: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    ]);

    return NextResponse.json({
      totalProducts,
      totalStock: totalStock._sum.stock ?? 0,
      lowStockCount,
      outOfStockCount,
      movementCount: movements.length,
      recentMovements: movements,
    });
  } catch (err) {
    logError(err, "Failed to get inventory report:");
    return NextResponse.json({ error: "Failed to get inventory report" }, { status: 500 });
  }
}
