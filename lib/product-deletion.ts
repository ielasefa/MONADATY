import { NextResponse } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { cleanupUnreferencedProductImages } from "@/lib/product-upload-lifecycle";

export async function deleteProducts(ids: string[]): Promise<NextResponse | null> {
  const uniqueIds = [...new Set(ids)];
  const images = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM products WHERE id IN (${Prisma.join(uniqueIds)}) ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM product_variants WHERE "productId" IN (${Prisma.join(uniqueIds)}) ORDER BY id FOR UPDATE`;
    const related = await tx.product.findFirst({
      where: {
        id: { in: uniqueIds },
        OR: [
          { stock: { not: 0 } },
          { variants: { some: { stock: { not: 0 } } } },
          { warehouseStocks: { some: {} } },
          { inventoryMovements: { some: {} } },
          { inventoryReservations: { some: {} } },
          { purchaseOrderItems: { some: {} } },
          { orderItems: { some: {} } },
          { history: { some: { field: "stock" } } },
        ],
      },
      select: { id: true },
    });
    if (related) return null;

    const productImages = await tx.productImage.findMany({
      where: { productId: { in: uniqueIds } },
      select: { publicId: true, url: true },
    });
    await tx.product.deleteMany({ where: { id: { in: uniqueIds } } });
    return productImages;
  });
  if (!images) {
    return NextResponse.json({
      code: "PRODUCT_HAS_INVENTORY_HISTORY",
      error: "Archive products with stock, orders, or inventory history to preserve their records.",
    }, { status: 409 });
  }

  await cleanupUnreferencedProductImages(images);
  return null;
}
