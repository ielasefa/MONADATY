import { logError } from "@/lib/logger";
import { NextRequest, NextResponse } from "next/server";
import { authGuard, errorResponse, successResponse } from "@/lib/inventory-api";
import { prisma } from "@/lib/prisma";
import { getAdminPermissions, setAdminPermissions } from "@/lib/inventory";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const guard = await authGuard(request);
    if (guard instanceof NextResponse) return guard;
    const { admin } = guard;

    const targetId = request.nextUrl.searchParams.get("adminId") || admin.id;
    if (targetId !== admin.id && admin.role !== "SUPER_ADMIN") return errorResponse("Forbidden", 403);
    const permissions = await getAdminPermissions(targetId);

    return successResponse({ permissions });
  } catch (err) {
    logError(err, "Failed to fetch permissions:");
    return errorResponse("Failed to fetch permissions", 500);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const guard = await authGuard(request);
    if (guard instanceof NextResponse) return guard;
    const { admin } = guard;

    if (admin.role !== "SUPER_ADMIN") {
      return errorResponse("Only SUPER_ADMIN can update permissions", 403);
    }

    const body = await request.json();
    const { inventory, warehouse, purchasing, adminId = admin.id } = body ?? {};

    if (inventory === undefined && warehouse === undefined && purchasing === undefined) {
      return errorResponse("At least one permission field is required");
    }

    if (typeof adminId !== "string" || adminId.length > 100 ||
        [inventory, warehouse, purchasing].some(value => value !== undefined && typeof value !== "boolean")) {
      return errorResponse("Invalid permissions");
    }
    const target = await prisma.admin.findUnique({ where: { id: adminId }, select: { id: true } });
    if (!target) return errorResponse("Admin not found", 404);

    const result = await setAdminPermissions(target.id, {
      inventory,
      warehouse,
      purchasing,
    });

    return successResponse({ success: true, permissions: result });
  } catch (err) {
    logError(err, "Failed to update permissions:");
    return errorResponse("Failed to update permissions", 500);
  }
}
