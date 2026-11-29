import { NextResponse } from "next/server";
import { requireOrigin } from "@/lib/csrf";
import { getAuthenticatedAdmin } from "@/lib/auth";
import { getAdminPermissions } from "@/lib/inventory";

export type HandlerContext = {
  admin: { id: string; name: string; email: string; role: string };
};

export type InventoryPermission = keyof Awaited<ReturnType<typeof getAdminPermissions>>;

export async function hasInventoryPermission(
  admin: HandlerContext["admin"], required: InventoryPermission | readonly InventoryPermission[],
): Promise<boolean> {
  if (admin.role === "SUPER_ADMIN") return true;
  const grants = await getAdminPermissions(admin.id);
  return (typeof required === "string" ? [required] : required).every(key => grants[key]);
}

export async function authGuard(request: Request, permission?: InventoryPermission | readonly InventoryPermission[]): Promise<NextResponse | HandlerContext> {
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase())) {
    const originCheck = requireOrigin(request);
    if (originCheck) return originCheck;
  }

  const admin = await getAuthenticatedAdmin();
  if (!admin) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (permission && !await hasInventoryPermission(admin, permission)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  return { admin };
}

export function errorResponse(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export function successResponse(data: Record<string, unknown>, status = 200) {
  return NextResponse.json(data, { status });
}
