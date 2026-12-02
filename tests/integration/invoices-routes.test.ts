import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST as postCancel } from "@/app/api/v1/invoices/[id]/cancel/route";
import { GET as getPdf } from "@/app/api/v1/invoices/[id]/pdf/route";
import { GET as getInvoiceRoute } from "@/app/api/v1/invoices/[id]/route";
import { GET as getInvoices, POST as postInvoice } from "@/app/api/v1/invoices/route";
import { GET as getPackingSlip } from "@/app/api/v1/orders/[id]/packing-slip/route";
import { getCurrentAdmin } from "@/lib/auth/current-admin";
import type { InvoiceDto, InvoiceSummaryDto } from "@/modules/invoices/invoices.types";

import { adminContext } from "../helpers/context";
import { expectedInvoiceNumber, gstSettings, makeInvoiceOrder } from "../helpers/invoices-fixtures";
import { isPdf } from "../helpers/invoices-pdf-text";

vi.mock("@/lib/auth/current-admin", () => ({
  getCurrentAdmin: vi.fn(),
  requireAdminPage: vi.fn(),
}));

const BASE = "http://localhost:3000";
const noParams = { params: Promise.resolve({}) };
const idParams = (id: string) => ({ params: Promise.resolve({ id }) });

interface ApiError {
  code: string;
  message: string;
  details?: { issues?: { path: string; message: string }[] } & Record<string, unknown>;
  requestId: string;
}

function call(method: string, path: string, options: { body?: unknown; headers?: Record<string, string> } = {}) {
  return new NextRequest(new URL(path, BASE), {
    method,
    headers: {
      origin: BASE,
      ...(options.body !== undefined && { "content-type": "application/json" }),
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

async function dataOf<T>(response: Response): Promise<T> {
  return ((await response.json()) as { data: T }).data;
}

async function errorOf(response: Response): Promise<ApiError> {
  return ((await response.json()) as { error: ApiError }).error;
}

beforeEach(async () => {
  const ctx = await adminContext();
  vi.mocked(getCurrentAdmin).mockResolvedValue({ id: ctx.adminId!, name: "Shop Owner", email: "owner@example.com" });
  await gstSettings();
});

describe("invoices API", () => {
  it("requires an authenticated admin", async () => {
    vi.mocked(getCurrentAdmin).mockResolvedValue(null);
    const order = await makeInvoiceOrder();

    const list = await getInvoices(call("GET", `/api/v1/invoices?orderId=${order.id}`), noParams);
    expect(list.status).toBe(401);
    expect((await errorOf(list)).code).toBe("UNAUTHENTICATED");

    const issue = await postInvoice(
      call("POST", "/api/v1/invoices", {
        body: { orderId: order.id },
        headers: { "idempotency-key": "inv-key-unauth" },
      }),
      noParams,
    );
    expect(issue.status).toBe(401);
    const slip = await getPackingSlip(call("GET", `/api/v1/orders/${order.id}/packing-slip`), idParams(order.id));
    expect(slip.status).toBe(401);
  });

  it("issues an invoice idempotently and refuses a second one for the same order", async () => {
    const order = await makeInvoiceOrder();
    const body = { orderId: order.id };

    const missingKey = await postInvoice(call("POST", "/api/v1/invoices", { body }), noParams);
    expect(missingKey.status).toBe(400);
    expect((await errorOf(missingKey)).code).toBe("IDEMPOTENCY_KEY_REQUIRED");

    const created = await postInvoice(
      call("POST", "/api/v1/invoices", { body, headers: { "idempotency-key": "inv-key-0001" } }),
      noParams,
    );
    expect(created.status).toBe(201);
    const invoice = await dataOf<InvoiceDto>(created);
    expect(invoice).toMatchObject({
      invoiceNumber: expectedInvoiceNumber(1),
      orderId: order.id,
      status: "ISSUED",
      data: { title: "TAX INVOICE", invoiceNumber: expectedInvoiceNumber(1) },
    });

    const replay = await postInvoice(
      call("POST", "/api/v1/invoices", { body, headers: { "idempotency-key": "inv-key-0001" } }),
      noParams,
    );
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(await dataOf<InvoiceDto>(replay)).toEqual(invoice);

    const second = await postInvoice(
      call("POST", "/api/v1/invoices", { body, headers: { "idempotency-key": "inv-key-0002" } }),
      noParams,
    );
    expect(second.status).toBe(409);
    expect(await errorOf(second)).toMatchObject({
      code: "CONFLICT",
      details: { invoiceNumber: invoice.invoiceNumber },
    });

    const invalid = await postInvoice(
      call("POST", "/api/v1/invoices", { body: { orderId: "42" }, headers: { "idempotency-key": "inv-key-0003" } }),
      noParams,
    );
    expect(invalid.status).toBe(400);
    expect((await errorOf(invalid)).details?.issues).toEqual([{ path: "orderId", message: "Choose a valid order." }]);

    const pending = await makeInvoiceOrder({ status: "PENDING" });
    const refused = await postInvoice(
      call("POST", "/api/v1/invoices", {
        body: { orderId: pending.id },
        headers: { "idempotency-key": "inv-key-0004" },
      }),
      noParams,
    );
    expect(refused.status).toBe(422);
    expect((await errorOf(refused)).code).toBe("BUSINESS_RULE_VIOLATION");
  });

  it("lists, reads, prints and cancels invoices", async () => {
    const order = await makeInvoiceOrder();
    const invoice = await dataOf<InvoiceDto>(
      await postInvoice(
        call("POST", "/api/v1/invoices", {
          body: { orderId: order.id },
          headers: { "idempotency-key": "inv-key-0101" },
        }),
        noParams,
      ),
    );

    const list = await getInvoices(call("GET", `/api/v1/invoices?orderId=${order.id}`), noParams);
    expect(list.status).toBe(200);
    expect(await dataOf<InvoiceSummaryDto[]>(list)).toEqual([
      expect.objectContaining({ id: invoice.id, invoiceNumber: invoice.invoiceNumber, status: "ISSUED" }),
    ]);
    // Without an order: every invoice, a page at a time, with the customer's name.
    const all = await getInvoices(call("GET", "/api/v1/invoices?pageSize=10"), noParams);
    expect(all.status).toBe(200);
    const listed = (await all.json()) as { data: { id: string; customerName: string }[]; meta: { total: number } };
    expect(listed.meta.total).toBe(1);
    expect(listed.data[0]).toMatchObject({ id: invoice.id, customerName: expect.any(String) });
    const badOrder = await getInvoices(call("GET", "/api/v1/invoices?orderId=not-a-uuid"), noParams);
    expect((await errorOf(badOrder)).details?.issues).toEqual([{ path: "orderId", message: "Choose a valid order." }]);

    const detail = await getInvoiceRoute(call("GET", `/api/v1/invoices/${invoice.id}`), idParams(invoice.id));
    expect(detail.status).toBe(200);
    expect(await dataOf<InvoiceDto>(detail)).toEqual(invoice);
    const badId = await getInvoiceRoute(call("GET", "/api/v1/invoices/not-a-uuid"), idParams("not-a-uuid"));
    expect(badId.status).toBe(400);
    const unknownId = "01960000-0000-7000-8000-0000000000aa";
    const missing = await getInvoiceRoute(call("GET", `/api/v1/invoices/${unknownId}`), idParams(unknownId));
    expect(missing.status).toBe(404);

    const inline = await getPdf(call("GET", `/api/v1/invoices/${invoice.id}/pdf`), idParams(invoice.id));
    expect(inline.status).toBe(200);
    expect(inline.headers.get("content-type")).toBe("application/pdf");
    const filename = `invoice-${invoice.invoiceNumber.replaceAll("/", "-")}.pdf`;
    expect(inline.headers.get("content-disposition")).toBe(`inline; filename="${filename}"`);
    expect(inline.headers.get("cache-control")).toBe("private, no-store");
    expect(isPdf(new Uint8Array(await inline.arrayBuffer()))).toBe(true);
    const download = await getPdf(call("GET", `/api/v1/invoices/${invoice.id}/pdf?download=1`), idParams(invoice.id));
    expect(download.headers.get("content-disposition")).toBe(`attachment; filename="${filename}"`);

    // A PDF that cannot be produced, opened in a browser tab: a short page in plain words, not JSON.
    const tab = await getPdf(
      call("GET", `/api/v1/invoices/${unknownId}/pdf`, { headers: { accept: "text/html,application/xhtml+xml" } }),
      idParams(unknownId),
    );
    expect(tab.status).toBe(404);
    expect(tab.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const page = await tab.text();
    expect(page).toContain("<title>The invoice could not be opened</title>");
    expect(page).toContain("Invoice not found.");
    expect(page).not.toContain("<script");
    // Asked for by the app itself (no page wanted): the usual JSON error.
    const json = await getPdf(call("GET", `/api/v1/invoices/${unknownId}/pdf`), idParams(unknownId));
    expect(json.headers.get("content-type")).toContain("application/json");

    const noReason = await postCancel(
      call("POST", `/api/v1/invoices/${invoice.id}/cancel`, { body: {} }),
      idParams(invoice.id),
    );
    expect(noReason.status).toBe(400);
    const cancelled = await postCancel(
      call("POST", `/api/v1/invoices/${invoice.id}/cancel`, { body: { reason: "Customer asked for GST details" } }),
      idParams(invoice.id),
    );
    expect(cancelled.status).toBe(200);
    expect(await dataOf<InvoiceDto>(cancelled)).toMatchObject({
      id: invoice.id,
      status: "CANCELLED",
      cancellationReason: "Customer asked for GST details",
    });
    const again = await postCancel(
      call("POST", `/api/v1/invoices/${invoice.id}/cancel`, { body: { reason: "Twice" } }),
      idParams(invoice.id),
    );
    expect(again.status).toBe(409);
    expect((await errorOf(again)).code).toBe("INVALID_STATE_TRANSITION");

    const cancelledPdf = await getPdf(call("GET", `/api/v1/invoices/${invoice.id}/pdf`), idParams(invoice.id));
    expect(cancelledPdf.status).toBe(200);
    expect(isPdf(new Uint8Array(await cancelledPdf.arrayBuffer()))).toBe(true);
  });

  it("serves the packing slip of confirmed orders only", async () => {
    const order = await makeInvoiceOrder({ status: "PACKED" });
    const slip = await getPackingSlip(call("GET", `/api/v1/orders/${order.id}/packing-slip`), idParams(order.id));
    expect(slip.status).toBe(200);
    expect(slip.headers.get("content-type")).toBe("application/pdf");
    expect(slip.headers.get("content-disposition")).toBe(`inline; filename="packing-slip-${order.orderNumber}.pdf"`);
    expect(isPdf(new Uint8Array(await slip.arrayBuffer()))).toBe(true);

    const pending = await makeInvoiceOrder({ status: "PENDING" });
    const refused = await getPackingSlip(
      call("GET", `/api/v1/orders/${pending.id}/packing-slip`),
      idParams(pending.id),
    );
    expect(refused.status).toBe(422);
    expect((await errorOf(refused)).code).toBe("BUSINESS_RULE_VIOLATION");
  });
});
