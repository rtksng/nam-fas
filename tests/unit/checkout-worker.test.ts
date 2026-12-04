import { beforeEach, describe, expect, it, vi } from "vitest";

// The minute's jobs, replaced: the test is about the worker running all of them, whatever one does.
const jobs = vi.hoisted(() => ({
  requestOrderProcessing: vi.fn(async () => undefined),
  removeOldOrderRequests: vi.fn(async () => 0),
  expireUnpaidOrders: vi.fn(async () => ({ expired: 0, paid: 0, waiting: 0 })),
  notifyNewReturnRequests: vi.fn(async () => 0),
  issueDueWebsiteInvoices: vi.fn(async () => ({ issued: 0, failed: 0 })),
  purgeExpiredIdempotencyRecords: vi.fn(async () => 0),
  error: vi.fn(),
}));

vi.mock("@/modules/checkout/order-requests.service", () => ({
  requestOrderProcessing: jobs.requestOrderProcessing,
  removeOldOrderRequests: jobs.removeOldOrderRequests,
}));
vi.mock("@/modules/checkout/checkout-payments.service", () => ({ expireUnpaidOrders: jobs.expireUnpaidOrders }));
vi.mock("@/modules/return-requests/return-requests.service", () => ({
  notifyNewReturnRequests: jobs.notifyNewReturnRequests,
}));
vi.mock("@/modules/checkout/auto-invoices.service", () => ({ issueDueWebsiteInvoices: jobs.issueDueWebsiteInvoices }));
vi.mock("@/lib/idempotency", () => ({ purgeExpiredIdempotencyRecords: jobs.purgeExpiredIdempotencyRecords }));
vi.mock("@/lib/logger", () => ({ logger: { error: jobs.error, info: vi.fn(), warn: vi.fn() } }));

const { runCheckoutTick } = await import("@/modules/checkout/checkout.worker");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the checkout worker's minute", () => {
  it("runs every job even when one fails, and says which one failed", async () => {
    jobs.requestOrderProcessing.mockRejectedValueOnce(new Error("database restarting"));
    jobs.notifyNewReturnRequests.mockRejectedValueOnce(new Error("mail outbox full"));

    await runCheckoutTick(1);

    expect(jobs.requestOrderProcessing).toHaveBeenCalledTimes(1);
    expect(jobs.expireUnpaidOrders).toHaveBeenCalledTimes(1);
    expect(jobs.notifyNewReturnRequests).toHaveBeenCalledTimes(1);
    // Invoices are still issued although the return-request job failed before them.
    expect(jobs.issueDueWebsiteInvoices).toHaveBeenCalledTimes(1);
    expect(jobs.error.mock.calls.map(([, details]) => (details as { step: string }).step)).toEqual([
      "order requests",
      "return requests",
    ]);
  });

  it("removes old order requests and expired idempotency records once an hour only", async () => {
    await runCheckoutTick(59);
    expect(jobs.removeOldOrderRequests).not.toHaveBeenCalled();
    expect(jobs.purgeExpiredIdempotencyRecords).not.toHaveBeenCalled();
    jobs.removeOldOrderRequests.mockRejectedValueOnce(new Error("lock timeout"));
    await runCheckoutTick(60);
    expect(jobs.removeOldOrderRequests).toHaveBeenCalledTimes(1);
    // Still purged although the job before it failed.
    expect(jobs.purgeExpiredIdempotencyRecords).toHaveBeenCalledTimes(1);
  });
});
