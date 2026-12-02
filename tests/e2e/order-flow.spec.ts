import { expect, test, type Locator, type Page } from "@playwright/test";

import { signIn } from "./support/auth";

/**
 * The shop's main flow through the real UI, against a production build and the isolated e2e database:
 * add a saree with opening stock → take an order for a new customer → confirm it → record the payment →
 * hand it to a courier (manual shipment) → mark it delivered → issue the invoice → open the PDF →
 * check that the stock went down by exactly the ordered quantity.
 */

const RUN = Date.now().toString(36).slice(-5).toUpperCase();
const PRODUCT_NAME = `E2E Kanjivaram ${RUN}`;
const SKU = `E2E-${RUN}`;
const CUSTOMER_NAME = `E2E Customer ${RUN}`;
const OPENING_STOCK = 10;
const ORDERED = 2;

/** Radix Select: open the trigger by its label and pick an option by its visible name. */
async function choose(page: Page, scope: Locator | Page, label: RegExp, option: RegExp): Promise<void> {
  await scope.getByLabel(label).click();
  await page.getByRole("option", { name: option }).click();
}

/** The open dialog (Radix Dialog or AlertDialog). */
function dialog(page: Page): Locator {
  return page.getByRole("dialog").or(page.getByRole("alertdialog")).last();
}

test.describe.configure({ mode: "serial" });

test("an order goes from a new product to a delivered, invoiced order", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "/admin/products/new");

  await test.step("add a product with opening stock", async () => {
    await page.getByLabel(/^Product name/).fill(PRODUCT_NAME);
    await page.getByLabel(/^SKU/).fill(SKU);
    await choose(page, page, /^Category/, /^Silk Sarees$/);
    await page.getByLabel(/^MRP/).fill("6000");
    await page.getByLabel(/^Selling price/).fill("5000");
    await page.getByLabel(/^Cost price/).fill("3000");
    await choose(page, page, /^Status/, /^Active/);
    await page.getByLabel(/^Pieces in stock now/).fill(String(OPENING_STOCK));
    await page.getByRole("button", { name: "Save product" }).click();

    await expect(page).toHaveURL(/\/admin\/products\/[0-9a-f-]{36}/);
    await expect(page.getByRole("heading", { level: 1, name: PRODUCT_NAME })).toBeVisible();
  });

  await test.step("take an order for a new customer", async () => {
    await page.goto("/admin/orders/new");
    await page.getByRole("button", { name: "New customer" }).click();
    await page.getByLabel(/^Full name/).fill(CUSTOMER_NAME);
    await page.getByLabel(/^Phone number/).fill("9876543210");

    await page.getByRole("combobox", { name: "Add a product to the order" }).click();
    await page.getByPlaceholder(/Product name, SKU or code/).fill(SKU);
    await page.getByRole("option", { name: new RegExp(PRODUCT_NAME) }).click();
    await page.getByRole("button", { name: `Increase quantity of ${PRODUCT_NAME}` }).click();
    await expect(page.getByRole("textbox", { name: `Quantity of ${PRODUCT_NAME}` })).toHaveValue(String(ORDERED));

    await page.getByLabel(/^Recipient name/).fill(CUSTOMER_NAME);
    await page.getByLabel(/^Phone\*?$/).fill("9876543210");
    await page.getByLabel(/^Address line 1/).fill("12 MG Road");
    await page.getByLabel(/^City/).fill("Pune");
    await choose(page, page, /^State/, /^Maharashtra$/);
    await page.getByLabel(/^PIN code/).fill("411001");

    await page.getByText("Prepaid", { exact: true }).click();
    // Totals come from the server quote: 2 × ₹5,000, free shipping.
    await expect(page.getByText("₹10,000.00").first()).toBeVisible();
    await page.getByRole("button", { name: "Create order", exact: true }).click();

    await expect(page).toHaveURL(/\/admin\/orders\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1, name: /^ORD-/ })).toBeVisible();
    await expect(page.getByText("Pending", { exact: true }).first()).toBeVisible();
  });

  await test.step("confirm the order (reserves stock)", async () => {
    await page.getByRole("button", { name: "Confirm order" }).click();
    await dialog(page).getByRole("button", { name: "Confirm order" }).click();
    await expect(page.getByText("Confirmed", { exact: true }).first()).toBeVisible();
  });

  await test.step("record the full payment", async () => {
    await page.getByRole("button", { name: "Record payment" }).first().click();
    const form = dialog(page);
    await choose(page, form, /^Payment method/, /^UPI/);
    await form.getByLabel(/^Amount/).fill("10000");
    await form.getByRole("button", { name: "Record payment" }).click();
    await expect(form).toBeHidden();
    await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible();
  });

  await test.step("hand the parcel to a courier (manual shipment)", async () => {
    await page.getByRole("button", { name: "Create shipment" }).first().click();
    const form = dialog(page);
    await form.getByLabel(/^Courier name/).fill("India Post");
    await form.getByLabel(/^AWB/).fill(`EE${RUN}IN`);
    await form.getByLabel(/^Weight/).fill("800");
    await form.getByLabel(/^Length/).fill("30");
    await form.getByLabel(/^Width/).fill("25");
    await form.getByLabel(/^Height/).fill("5");
    await form.getByRole("button", { name: "Create shipment" }).click();
    await expect(form).toBeHidden();
    await expect(page.getByText(`EE${RUN}IN`).first()).toBeVisible();
  });

  await test.step("mark the parcel delivered", async () => {
    await page
      .getByRole("button", { name: /tracking update/i })
      .first()
      .click();
    const form = dialog(page);
    await choose(page, form, /^New status/, /^Delivered/);
    await form.getByRole("button", { name: "Save update" }).click();
    await expect(form).toBeHidden();
    await expect(page.getByText("Delivered", { exact: true }).first()).toBeVisible();
  });

  await test.step("issue the invoice and open its PDF", async () => {
    await page.getByRole("button", { name: "Issue invoice" }).first().click();
    await dialog(page).getByRole("button", { name: "Issue invoice" }).click();
    await expect(page.getByText(/INV\/\d{4}\/00001/).first()).toBeVisible();

    const href = await page.getByRole("link", { name: /^View PDF/ }).getAttribute("href");
    expect(href).toMatch(/^\/api\/v1\/invoices\/[0-9a-f-]{36}\/pdf/);
    const pdf = await page.request.get(href!);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toContain("application/pdf");
    expect((await pdf.body()).subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  await test.step("stock went down by the ordered quantity", async () => {
    await page.goto(`/admin/inventory?search=${encodeURIComponent(SKU)}`);
    const row = page.getByRole("row", { name: new RegExp(PRODUCT_NAME) });
    await expect(row).toBeVisible();
    // On hand 10 − 2 = 8, nothing reserved any more, 8 available.
    await expect(row.getByRole("cell", { name: String(OPENING_STOCK - ORDERED), exact: true }).first()).toBeVisible();

    const api = await page.request.get(`/api/v1/inventory?search=${encodeURIComponent(SKU)}`);
    expect(api.status()).toBe(200);
    const body = (await api.json()) as {
      data: { sku: string; physical: number; reserved: number; available: number }[];
    };
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({
      sku: SKU,
      physical: OPENING_STOCK - ORDERED,
      reserved: 0,
      available: OPENING_STOCK - ORDERED,
    });
  });
});
