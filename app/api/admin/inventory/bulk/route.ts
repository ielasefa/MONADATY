import { logError } from "@/lib/logger";
import { NextRequest, NextResponse } from "next/server";
import { authGuard, hasInventoryPermission, errorResponse, successResponse } from "@/lib/inventory-api";
import { adjustStock, removeWarehouseStock, transferStock } from "@/lib/inventory";
import { revalidatePath, revalidateTag } from "next/cache";

export const dynamic = "force-dynamic";

type BulkItem = {
  productId: string;
  variantId?: string;
  warehouseId?: string;
  quantity?: number;
  newStock?: number;
  fromWarehouseId?: string;
  toWarehouseId?: string;
  reason?: string;
};

export async function POST(request: NextRequest) {
  try {
    const guard = await authGuard(request, "inventory");
    if (guard instanceof NextResponse) return guard;
    const { admin } = guard;

    const body = await request.json();
    const { action, items } = body as { action: string; items: BulkItem[] };

    if (!action || !Array.isArray(items) || items.length === 0) {
      return errorResponse("action and items array are required");
    }

    if ((action === "transfer" || action === "delete") && !await hasInventoryPermission(admin, "warehouse")) {
      return errorResponse("Forbidden", 403);
    }

    const results: { index: number; success: boolean; error?: string }[] = [];

    if (action === "adjust") {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        try {
          if (!item.productId || !item.warehouseId || item.newStock === undefined) {
            throw new Error("productId, warehouseId, and newStock are required");
          }
          await adjustStock({
            productId: item.productId,
            variantId: item.variantId,
            warehouseId: item.warehouseId,
            newStock: item.newStock,
            reason: item.reason || "Bulk adjustment",
            adminId: admin.id,
          });
          results.push({ index: i, success: true });
        } catch (err) {
          results.push({ index: i, success: false, error: err instanceof Error ? err.message : "Unknown error" });
        }
      }
    } else if (action === "transfer") {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        try {
          if (!item.productId || !item.fromWarehouseId || !item.toWarehouseId || !item.quantity) {
            throw new Error("productId, fromWarehouseId, toWarehouseId, and quantity are required");
          }
          await transferStock({
            productId: item.productId,
            variantId: item.variantId,
            fromWarehouseId: item.fromWarehouseId,
            toWarehouseId: item.toWarehouseId,
            quantity: item.quantity,
            reason: item.reason || "Bulk transfer",
            adminId: admin.id,
          });
          results.push({ index: i, success: true });
        } catch (err) {
          results.push({ index: i, success: false, error: err instanceof Error ? err.message : "Unknown error" });
        }
      }
    } else if (action === "delete") {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        try {
          if (!item.productId) {
            throw new Error("productId is required");
          }
          await removeWarehouseStock({ ...item, adminId: admin.id });
          results.push({ index: i, success: true });
        } catch (err) {
          results.push({ index: i, success: false, error: err instanceof Error ? err.message : "Unknown error" });
        }
      }
    } else {
      return errorResponse(`Unknown action: ${action}. Supported: adjust, transfer, delete`);
    }

    const successCount = results.filter((r) => r.success).length;
    const failCount = results.filter((r) => !r.success).length;
    if (successCount > 0 && action !== "transfer") {
      try {
        revalidatePath("/");
        revalidatePath("/shop");
        revalidatePath("/product/[id]", "page");
        revalidateTag("landing");
      } catch (err) {
        logError(err, "Inventory stock cache refresh failed:");
      }
    }

    return successResponse({
      success: failCount === 0,
      total: items.length,
      successCount,
      failCount,
      results,
    });
  } catch (err) {
    logError(err, "Bulk operation failed:");
    return errorResponse("Bulk operation failed", 500);
  }
}
