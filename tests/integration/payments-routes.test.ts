import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET as getCodSettlements } from "@/app/api/v1/payments/cod-settlements/route";
import { PATCH as patchCodSettlement } from "@/app/api/v1/payments/cod-settlements/[id]/route";
import { POST as postRefund } from "@/app/api/v1/payments/[paymentId]/refunds/route";
import { POST as postVoid } from "@/app/api/v1/payments/[paymentId]/void/route";
import { GET as getPayments, POST as postPayment } from "@/app/api/v1/payments/route";
import { getCurrentAdmin } from "@/lib/auth/current-admin";
import { withTransaction } from "@/lib/db";
import { recordCodCollectionTx } from "@/modules/payments/payments.service";
import type {
  CodSettlementDto,
  CodSettlementListMeta,
  OrderPaymentsDto,
  PaymentMutationResult,
  RefundMutationResult,
} from "@/modules/payments/payments.types";

import { adminContext } from "../helpers/context";
import { makePayableOrder, makeTestShipment } from "../helpers/payments-fixtures";

vi.mock("@/lib/auth/current-admin", () => ({
  getCurrentAdmin: vi.fn(),
  requireAdminPage: vi.fn(),
}));

const BASE = "http://localhost:3000";
const noParams = { params: Promise.resolve({}) };

interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown> & { issues?: { path: string; message: string }[] };
    requestId: string;
  };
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

function withKey(key: string) {
  return { "idempotency-key": key };
}

async function dataOf<T>(response: Response): Promise<T> {
  return ((await response.json()) as { data: T }).data;
}

async function errorOf(response: Response): Promise<ApiErrorBody["error"]> {
  return ((await response.json()) as ApiErrorBody).error;
}

beforeEach(async () => {
  const ctx = await adminContext();
  vi.mocked(getCurrentAdmin).mockResolvedValue({ id: ctx.adminId!, name: "Shop Owner", email: "owner@example.com" });
});

describe("payments API", () => {
  it("requires an authenticated admin", async () => {
    vi.mocked(getCurrentAdmin).mockResolvedValue(null);
    const order = await makePayableOrder();
    const response = await getPayments(call("GET", `/api/v1/payments?orderId=${order.id}`), noParams);
    expect(response.status).toBe(401);
    expect((await errorOf(response)).code).toBe("UNAUTHENTICATED");
  });

  it("requires orderId on GET /payments", async () => {
    const response = await getPayments(call("GET", "/api/v1/payments"), noParams);
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.details?.issues).toEqual([{ path: "orderId", message: "orderId is required." }]);
  });

  it("records a payment idempotently and returns the order overview", async () => {
    const order = await makePayableOrder({ unitPrice: 100_000 });
    const payload = { orderId: order.id, method: "UPI", amount: 100_000, transactionReference: "412345678901" };

    const missingKey = await postPayment(call("POST", "/api/v1/payments", { body: payload }), noParams);
    expect(missingKey.status).toBe(400);
    expect((await errorOf(missingKey)).code).toBe("IDEMPOTENCY_KEY_REQUIRED");

    const created = await postPayment(
      call("POST", "/api/v1/payments", { body: payload, headers: withKey("pay-key-0001") }),
      noParams,
    );
    expect(created.status).toBe(201);
    const createdData = await dataOf<PaymentMutationResult>(created);
    expect(createdData.summary).toMatchObject({ amountPaid: 100_000, balanceDue: 0, paymentStatus: "PAID" });
    expect(createdData.payment).toMatchObject({
      method: "UPI",
      status: "SUCCEEDED",
      transactionReference: "412345678901",
    });

    const replay = await postPayment(
      call("POST", "/api/v1/payments", { body: payload, headers: withKey("pay-key-0001") }),
      noParams,
    );
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(await dataOf<PaymentMutationResult>(replay)).toEqual(createdData);

    const reused = await postPayment(
      call("POST", "/api/v1/payments", { body: { ...payload, amount: 1_000 }, headers: withKey("pay-key-0001") }),
      noParams,
    );
    expect(reused.status).toBe(422);
    expect((await errorOf(reused)).code).toBe("IDEMPOTENCY_KEY_REUSED");

    const overview = await getPayments(call("GET", `/api/v1/payments?orderId=${order.id}`), noParams);
    expect(overview.status).toBe(200);
    const overviewData = await dataOf<OrderPaymentsDto>(overview);
    expect(overviewData.summary).toEqual({
      grandTotal: 100_000,
      amountPaid: 100_000,
      amountRefunded: 0,
      netPaid: 100_000,
      balanceDue: 0,
      paymentStatus: "PAID",
    });
    expect(overviewData.payments).toHaveLength(1);
    expect(overviewData.codSettlements).toEqual([]);
  });

  it("maps validation, business-rule and conflict errors to the envelope", async () => {
    const order = await makePayableOrder({ unitPrice: 50_000 });

    const cod = await postPayment(
      call("POST", "/api/v1/payments", {
        body: { orderId: order.id, method: "COD", amount: 1_000 },
        headers: withKey("pay-key-cod1"),
      }),
      noParams,
    );
    expect(cod.status).toBe(400);
    expect((await errorOf(cod)).details?.issues?.[0]).toMatchObject({
      path: "method",
      message: expect.stringMatching(/COD/),
    });

    const over = await postPayment(
      call("POST", "/api/v1/payments", {
        body: { orderId: order.id, method: "CASH", amount: 50_001 },
        headers: withKey("pay-key-over"),
      }),
      noParams,
    );
    expect(over.status).toBe(422);
    expect(await errorOf(over)).toMatchObject({ code: "BUSINESS_RULE_VIOLATION", details: { balanceDue: 50_000 } });

    const first = await postPayment(
      call("POST", "/api/v1/payments", {
        body: { orderId: order.id, method: "UPI", amount: 10_000, transactionReference: "UTR-DUP" },
        headers: withKey("pay-key-dup1"),
      }),
      noParams,
    );
    expect(first.status).toBe(201);
    const duplicate = await postPayment(
      call("POST", "/api/v1/payments", {
        body: { orderId: order.id, method: "UPI", amount: 10_000, transactionReference: "UTR-DUP" },
        headers: withKey("pay-key-dup2"),
      }),
      noParams,
    );
    expect(duplicate.status).toBe(409);
    expect((await errorOf(duplicate)).code).toBe("CONFLICT");

    const crossOrigin = await postPayment(
      call("POST", "/api/v1/payments", {
        body: { orderId: order.id, method: "UPI", amount: 1_000 },
        headers: { ...withKey("pay-key-xorg"), origin: "https://evil.example" },
      }),
      noParams,
    );
    expect(crossOrigin.status).toBe(403);
  });

  it("records refunds and voids payments through their routes", async () => {
    const order = await makePayableOrder({ unitPrice: 100_000 });
    const upi = await dataOf<PaymentMutationResult>(
      await postPayment(
        call("POST", "/api/v1/payments", {
          body: { orderId: order.id, method: "UPI", amount: 60_000 },
          headers: withKey("pay-key-r001"),
        }),
        noParams,
      ),
    );
    const cash = await dataOf<PaymentMutationResult>(
      await postPayment(
        call("POST", "/api/v1/payments", {
          body: { orderId: order.id, method: "CASH", amount: 40_000 },
          headers: withKey("pay-key-r002"),
        }),
        noParams,
      ),
    );
    const upiId = upi.payment.id;
    const cashId = cash.payment.id;

    const refund = await postRefund(
      call("POST", `/api/v1/payments/${upiId}/refunds`, {
        body: { amount: 10_000, reason: "Colour differs from photo", method: "UPI" },
        headers: withKey("refund-key-01"),
      }),
      { params: Promise.resolve({ paymentId: upiId }) },
    );
    expect(refund.status).toBe(201);
    expect((await dataOf<RefundMutationResult>(refund)).summary).toMatchObject({
      amountRefunded: 10_000,
      paymentStatus: "PARTIALLY_REFUNDED",
    });

    const tooMuch = await postRefund(
      call("POST", `/api/v1/payments/${upiId}/refunds`, {
        body: { amount: 50_001, reason: "Too much" },
        headers: withKey("refund-key-02"),
      }),
      { params: Promise.resolve({ paymentId: upiId }) },
    );
    expect(tooMuch.status).toBe(422);
    expect((await errorOf(tooMuch)).details).toEqual({ refundableAmount: 50_000 });

    const badId = await postRefund(
      call("POST", "/api/v1/payments/not-a-uuid/refunds", {
        body: { amount: 1, reason: "Test" },
        headers: withKey("refund-key-03"),
      }),
      { params: Promise.resolve({ paymentId: "not-a-uuid" }) },
    );
    expect(badId.status).toBe(400);

    const voided = await postVoid(
      call("POST", `/api/v1/payments/${cashId}/void`, { body: { reason: "Cash not received" } }),
      {
        params: Promise.resolve({ paymentId: cashId }),
      },
    );
    expect(voided.status).toBe(200);
    expect(await dataOf<PaymentMutationResult>(voided)).toMatchObject({
      payment: { status: "VOIDED" },
      summary: { amountPaid: 60_000, paymentStatus: "PARTIALLY_REFUNDED" },
    });

    const refundedVoid = await postVoid(
      call("POST", `/api/v1/payments/${upiId}/void`, { body: { reason: "Mistake" } }),
      {
        params: Promise.resolve({ paymentId: upiId }),
      },
    );
    expect(refundedVoid.status).toBe(422);

    const voidAgain = await postVoid(call("POST", `/api/v1/payments/${cashId}/void`, { body: { reason: "Again" } }), {
      params: Promise.resolve({ paymentId: cashId }),
    });
    expect(voidAgain.status).toBe(409);
    expect((await errorOf(voidAgain)).code).toBe("INVALID_STATE_TRANSITION");
  });

  it("lists and updates COD settlements", async () => {
    const order = await makePayableOrder({ unitPrice: 100_000, status: "DELIVERED", paymentMode: "COD" });
    const shipment = await makeTestShipment(order.id, { codAmount: order.grandTotal, awbNumber: "DTDC-ROUTE-1" });
    const collected = await withTransaction((tx) =>
      recordCodCollectionTx(tx, {
        orderId: order.id,
        shipmentId: shipment.id,
        awbNumber: shipment.awbNumber,
        amount: order.grandTotal,
        collectedAt: new Date(),
        adminId: null,
      }),
    );
    const settlementId = collected.settlementId!;

    const list = await getCodSettlements(
      call("GET", "/api/v1/payments/cod-settlements?status=UNSETTLED&page=1&pageSize=10"),
      noParams,
    );
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { data: CodSettlementDto[]; meta: CodSettlementListMeta };
    expect(listBody.data).toHaveLength(1);
    expect(listBody.data[0]).toMatchObject({
      id: settlementId,
      orderNumber: order.orderNumber,
      awbNumber: "DTDC-ROUTE-1",
      status: "PENDING",
    });
    expect(listBody.meta).toMatchObject({
      page: 1,
      pageSize: 10,
      total: 1,
      totals: { collected: 100_000, pending: 100_000 },
    });

    const badFilter = await getCodSettlements(call("GET", "/api/v1/payments/cod-settlements?status=DONE"), noParams);
    expect(badFilter.status).toBe(400);

    const patched = await patchCodSettlement(
      call("PATCH", `/api/v1/payments/cod-settlements/${settlementId}`, {
        body: { settledAmount: 98_000, deductionAmount: 2_000, settlementReference: "REM-77" },
      }),
      { params: Promise.resolve({ id: settlementId }) },
    );
    expect(patched.status).toBe(200);
    expect(await dataOf<CodSettlementDto>(patched)).toMatchObject({
      status: "SETTLED",
      pendingAmount: 0,
      settlementReference: "REM-77",
    });

    const tooMuch = await patchCodSettlement(
      call("PATCH", `/api/v1/payments/cod-settlements/${settlementId}`, { body: { settledAmount: 100_001 } }),
      { params: Promise.resolve({ id: settlementId }) },
    );
    expect(tooMuch.status).toBe(422);

    const missing = await patchCodSettlement(
      call("PATCH", "/api/v1/payments/cod-settlements/01960000-0000-7000-8000-0000000000e1", {
        body: { settledAmount: 1 },
      }),
      { params: Promise.resolve({ id: "01960000-0000-7000-8000-0000000000e1" }) },
    );
    expect(missing.status).toBe(404);
  });
});
