import { describe, expect, it } from "vitest";

import {
  compactAppCode,
  dialogErrorsFrom,
  isAppCode,
  recoveryCodesFileText,
  recoveryCodesSummary,
} from "@/app/(admin)/admin/settings/_components/two-factor-model";
import { ApiError } from "@/lib/http/client";

describe("two-step sign-in card helpers", () => {
  it("reads app codes the way people type them", () => {
    expect(compactAppCode(" 123 456 ")).toBe("123456");
    expect(isAppCode("123-456")).toBe(true);
    expect(isAppCode("12345")).toBe(false);
    expect(isAppCode("ABCD-EFGH-JKMN-PQRS")).toBe(false);
  });

  it("puts field problems under their fields and everything else at the top", () => {
    const fieldError = new ApiError({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "That code is not right.",
      details: { issues: [{ path: "code", message: "That code is not right." }] },
    });
    expect(dialogErrorsFrom(fieldError, ["password", "code"])).toEqual({
      fields: { code: "That code is not right." },
      form: null,
    });

    const limited = new ApiError({ status: 429, code: "RATE_LIMITED", message: "Too many wrong codes." });
    expect(dialogErrorsFrom(limited, ["code"])).toEqual({ fields: {}, form: "Too many wrong codes." });

    const otherField = new ApiError({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "Invalid request body.",
      details: { issues: [{ path: "something", message: "Not allowed." }] },
    });
    expect(dialogErrorsFrom(otherField, ["code"])).toEqual({ fields: {}, form: "Invalid request body." });
  });

  it("warns when few or no recovery codes are left", () => {
    expect(recoveryCodesSummary({ recoveryCodesLeft: 10, recoveryCodesTotal: 10 })).toEqual({
      text: "10 of 10 recovery codes left.",
      tone: "ok",
    });
    expect(recoveryCodesSummary({ recoveryCodesLeft: 3, recoveryCodesTotal: 10 }).tone).toBe("low");
    expect(recoveryCodesSummary({ recoveryCodesLeft: 0, recoveryCodesTotal: 10 }).tone).toBe("none");
  });

  it("writes the downloaded codes file with Windows line endings and every code", () => {
    const codes = ["AAAA-BBBB-CCCC-DDDD", "EEEE-FFFF-GGGG-HHHH"];
    const text = recoveryCodesFileText(codes, "Silk Corner", new Date("2026-11-27T10:00:00Z"));
    expect(text.startsWith("Silk Corner admin: recovery codes for two-step sign-in\r\n")).toBe(true);
    expect(text).toContain("Made on 2026-11-27.");
    for (const code of codes) expect(text).toContain(`\r\n${code}\r\n`);
  });
});
