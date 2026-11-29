import { test, expect, Page } from "@playwright/test";

const ADMIN_EMAIL = process.env.TEST_ADMIN_EMAIL || "admin@monadaty.com";
const ADMIN_PASSWORD = process.env.TEST_ADMIN_PASSWORD || "change-this-to-a-strong-password";

async function login(page: Page) {
  await page.context().clearCookies();
  const loginRes = await page.request.post("/api/admin/login", {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    headers: { Origin: new URL(process.env.PLAYWRIGHT_BASE_URL || "http://localhost:3458").origin },
  });
  expect(loginRes.status()).toBe(200);
  await page.context().addCookies([{
    name: "admin_must_change",
    value: "0",
    domain: "localhost",
    path: "/",
  }]);
}

test("Home page loads without useCart error", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", msg => {
    if (msg.type() === "error") {
      errors.push(msg.text());
    }
  });
  page.on("pageerror", err => {
    errors.push(err.message);
  });

  await page.goto("/", { waitUntil: "networkidle" });
  await page.waitForTimeout(2000);

  const useCartErrors = errors.filter(e => e.includes("useCart must be used within CartProvider"));
  expect(useCartErrors.length).toBe(0);
  
  const hydrationErrors = errors.filter(e => e.includes("Hydration failed"));
  expect(hydrationErrors.length).toBe(0);
});

test("Language switch AR -> EN -> AR -> FR works on home page", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", msg => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", err => errors.push(err.message));

  await page.goto("/", { waitUntil: "networkidle" });
  await page.waitForTimeout(1000);

  await expect(page.locator("html")).toHaveAttribute("lang", "ar");

  // Switch to EN
  await page.click('.market-language > button');
  await page.click('button:has-text("English")');
  await expect(page.locator("html")).toHaveAttribute("lang", "en");

  // Switch to AR
  await page.click('.market-language > button');
  await page.click('button:has-text("العربية")');
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");

  // Switch to FR
  await page.click('.market-language > button');
  await page.click('button:has-text("Français")');
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");

  const useCartErrors = errors.filter(e => e.includes("useCart must be used within CartProvider"));
  expect(useCartErrors.length).toBe(0);
  
  const hydrationErrors = errors.filter(e => e.includes("Hydration failed"));
  expect(hydrationErrors.length).toBe(0);
});

test("Admin -> Logo click -> Home works without CartProvider error", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", msg => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", err => errors.push(err.message));

  await login(page);
  await page.goto("/admin/dashboard", { waitUntil: "networkidle" });
  await page.waitForTimeout(1000);

  // Click logo to go home
  await page.click('.admin-topbar-logo');
  await page.waitForURL("/");
  await page.waitForTimeout(1500);

  const useCartErrors = errors.filter(e => e.includes("useCart must be used within CartProvider"));
  expect(useCartErrors.length).toBe(0);
  
  const hydrationErrors = errors.filter(e => e.includes("Hydration failed"));
  expect(hydrationErrors.length).toBe(0);
});

test("Cart persists across language changes", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", msg => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", err => errors.push(err.message));

  await page.goto("/", { waitUntil: "networkidle" });
  await page.waitForTimeout(1000);

  await page.goto("/shop");
  await page.locator(".market-product-actions button.btn-primary:not([disabled])").first().click();
  const cartButton = page.locator("#cart-button");
  await expect(cartButton).toHaveAccessibleName(/\(1\)/);

  await page.click(".market-language > button");
  await page.getByRole("button", { name: "English", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(cartButton).toHaveAccessibleName(/\(1\)/);

  const useCartErrors = errors.filter(e => e.includes("useCart must be used within CartProvider"));
  expect(useCartErrors.length).toBe(0);
  
  const hydrationErrors = errors.filter(e => e.includes("Hydration failed"));
  expect(hydrationErrors.length).toBe(0);
});
