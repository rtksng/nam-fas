import { describe, expect, it } from "vitest";

import { getPgCode } from "@/lib/errors/prisma";

/** The shape Prisma 7's driver adapter gives database errors (checked against real errors). */
function prismaError(prismaCode: string, sqlState: string, message: string) {
  return Object.assign(new Error(message), {
    name: "PrismaClientKnownRequestError",
    code: prismaCode,
    meta: { driverAdapterError: { cause: { originalCode: sqlState, code: sqlState, kind: "postgres" } } },
  });
}

describe("getPgCode", () => {
  it("trusts the structured code over numbers in the message, which quotes the caller's source code", () => {
    const message =
      'Invalid `db.invoice.delete()` invocation:\n  expect(code).toBe("55000");\nDatabase error. Code: `42501`.';
    expect(getPgCode(prismaError("P2039", "42501", message))).toBe("42501");
  });

  it("reads trigger, check and unique-violation codes from the driver adapter", () => {
    expect(getPgCode(prismaError("P2010", "55000", "nope"))).toBe("55000");
    expect(getPgCode(prismaError("P2010", "23514", "nope"))).toBe("23514");
  });

  it("never mistakes Prisma's own codes for SQLSTATEs, but keeps PL/pgSQL's P0001", () => {
    expect(getPgCode(Object.assign(new Error("Record not found"), { code: "P2025" }))).toBeUndefined();
    expect(getPgCode(Object.assign(new Error("raised"), { code: "P0001" }))).toBe("P0001");
  });

  it("falls back to Prisma's 'Code: `…`' phrase only, and follows pg errors in `cause`", () => {
    expect(getPgCode(new Error("Raw query failed. Code: `23505`. Message: duplicate"))).toBe("23505");
    expect(getPgCode(new Error("SKU X-23505 is taken (55000 rows)"))).toBeUndefined();
    expect(getPgCode(new Error("wrapped", { cause: Object.assign(new Error("pg"), { code: "40001" }) }))).toBe("40001");
    expect(getPgCode(null)).toBeUndefined();
  });
});
