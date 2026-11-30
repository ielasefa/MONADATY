export function readMoney(value: unknown): number | null {
  if (typeof value !== "string") return null;

  let amount = value.normalize("NFKC")
    .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15))
    .replace(/٫/g, ".")
    .replace(/٬/g, "")
    .replace(/[^0-9.,+-]/g, "");
  if (!/[0-9]/.test(amount)) return null;

  const comma = amount.lastIndexOf(",");
  const dot = amount.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    amount = comma > dot
      ? amount.replace(/\./g, "").replace(",", ".")
      : amount.replace(/,/g, "");
  } else if (comma >= 0) {
    amount = /^[+-]?[1-9]\d{0,2}(,\d{3})+$/.test(amount)
      ? amount.replace(/,/g, "")
      : amount.replace(",", ".");
  }

  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(amount)) return null;
  const parsed = Number(amount);
  return Number.isSafeInteger(Math.round(parsed * 100)) ? parsed : null;
}

export function parseMoney(value: unknown) {
  return readMoney(value) ?? 0;
}

export function getProductPricing(product: { price: string; salePrice?: string | null; comparePrice?: string }) {
  const regular = readMoney(product.price);
  const salePrice = product.salePrice?.trim();
  const sale = readMoney(salePrice);
  if (salePrice && regular !== null && sale !== null && sale > 0 && sale < regular) {
    return { price: salePrice, comparePrice: product.price };
  }
  return { price: product.price, comparePrice: product.comparePrice ?? "" };
}

export function formatMoney(value: number) {
  return `${value.toFixed(2)} DH`;
}

export function formatPrice(price: string) {
  const num = parseMoney(price);
  return `${num.toFixed(2)} DH`;
}
