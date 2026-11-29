import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { parseMoney } from "@/lib/money";

const phonePattern = "^(00212|212|0)([567][0-9]{8})$";
const localPhone = new RegExp(phonePattern);

type CustomerIdentity = { orderNumber: string; phone: string; customerEmail: string };

export function orderCustomerKey(order: CustomerIdentity): string {
  const phone = order.phone.replace(/[^0-9]/g, "").match(localPhone)?.[2];
  if (phone) return `phone:${phone}`;
  const email = order.customerEmail.trim().toLowerCase();
  return email ? `email:${email}` : `order:${order.orderNumber}`;
}

export async function getOrderCustomerKey(orderNumber: string): Promise<string | null> {
  if (!orderNumber || orderNumber.length > 200) return null;
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    select: { orderNumber: true, phone: true, customerEmail: true },
  });
  return order ? orderCustomerKey(order) : null;
}

export async function getCustomerOrderIds(key: string): Promise<string[]> {
  const split = key.indexOf(":");
  const type = key.slice(0, split);
  const value = key.slice(split + 1);
  const digits = Prisma.sql`regexp_replace(phone, '[^0-9]', '', 'g')`;
  const email = Prisma.sql`lower(btrim("customerEmail"))`;
  let filter: Prisma.Sql;

  if (type === "phone" && /^[567][0-9]{8}$/.test(value)) {
    filter = Prisma.sql`${digits} IN (${"0" + value}, ${"212" + value}, ${"00212" + value})`;
  } else if (type === "email" && value.length > 0 && value.length <= 254) {
    filter = Prisma.sql`${digits} !~ ${phonePattern} AND ${email} = ${value}`;
  } else if (type === "order" && value.length > 0 && value.length <= 200) {
    filter = Prisma.sql`"orderNumber" = ${value} AND ${digits} !~ ${phonePattern} AND ${email} = ''`;
  } else {
    return [];
  }

  const rows = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM orders WHERE ${filter}`;
  return rows.map(row => row.id);
}

export interface CustomerData {
  key: string;
  email: string;
  name: string;
  firstName: string;
  lastName: string;
  phone: string;
  city: string;
  address: string;
  postalCode: string;
  totalOrders: number;
  totalSpent: number;
  avgOrderValue: number;
  lastOrderNumber: string;
  lastOrderDate: string;
  createdAt: string;
}

export type CustomerInfo = CustomerData;

export function groupCustomers(orders: (CustomerIdentity & {
  customerName: string; city: string; address: string; postalCode: string; total: string; createdAt: Date;
})[]): CustomerData[] {
  const grouped = new Map<string, CustomerData>();

  for (const o of orders) {
    const key = orderCustomerKey(o);
    const email = o.customerEmail.trim();
    const total = parseMoney(o.total);

    const nameParts = o.customerName.split(" ");
    const firstName = nameParts[0] || "";
    const lastName = nameParts.slice(1).join(" ") || "";

    const existing = grouped.get(key);
    if (existing) {
      existing.totalOrders += 1;
      existing.totalSpent += total;
      existing.avgOrderValue = existing.totalSpent / existing.totalOrders;
      if (!existing.email) existing.email = email;
      existing.createdAt = o.createdAt.toISOString();
    } else {
      grouped.set(key, {
        key,
        email,
        name: o.customerName,
        firstName,
        lastName,
        phone: o.phone,
        city: o.city,
        address: o.address,
        postalCode: o.postalCode,
        totalOrders: 1,
        totalSpent: total,
        avgOrderValue: total,
        lastOrderNumber: o.orderNumber,
        lastOrderDate: o.createdAt.toISOString(),
        createdAt: o.createdAt.toISOString(),
      });
    }
  }

  const customers = Array.from(grouped.values());

  return customers.sort(
    (a, b) => new Date(b.lastOrderDate).getTime() - new Date(a.lastOrderDate).getTime()
  );
}

export async function getCustomers(): Promise<CustomerData[]> {
  return groupCustomers(await prisma.order.findMany({ orderBy: { createdAt: "desc" } }));
}
