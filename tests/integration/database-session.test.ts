import { describe, expect, it } from "vitest";

import { db, SESSION_LIMITS } from "@/lib/db";

describe("the app's database connections", () => {
  it("have the server stop stuck statements and idle open transactions, and name the app", async () => {
    const [row] = await db.$queryRaw<{ statementTimeout: string; idleInTransaction: string; app: string }[]>`
      SELECT current_setting('statement_timeout') AS "statementTimeout",
             current_setting('idle_in_transaction_session_timeout') AS "idleInTransaction",
             current_setting('application_name') AS app`;
    expect(SESSION_LIMITS).toEqual({ statementTimeoutMs: 30_000, idleInTransactionTimeoutMs: 60_000 });
    expect(row).toEqual({
      statementTimeout: "30s",
      idleInTransaction: "1min",
      app: expect.stringMatching(/^nam-fas-/),
    });
  });

  it("keep timestamps in UTC (adapter-pg needs it)", async () => {
    const [row] = await db.$queryRaw<{ zone: string }[]>`SELECT current_setting('TimeZone') AS zone`;
    expect(row?.zone).toBe("UTC");
  });
});
