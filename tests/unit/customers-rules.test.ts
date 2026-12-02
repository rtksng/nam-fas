import { describe, expect, it } from "vitest";

import {
  addressToInput,
  diffCustomerPatch,
  escapeLikePattern,
  MIN_PHONE_SEARCH_DIGITS,
  mergeAddressPatch,
  parseCustomerSearch,
  type StoredAddressFields,
} from "@/modules/customers/customers.rules";

describe("parseCustomerSearch", () => {
  it("ignores empty terms", () => {
    expect(parseCustomerSearch(undefined)).toBeNull();
    expect(parseCustomerSearch(null)).toBeNull();
    expect(parseCustomerSearch("")).toBeNull();
    expect(parseCustomerSearch("   ")).toBeNull();
  });

  it("treats words as name/email text only", () => {
    expect(parseCustomerSearch("  Priya Sharma ")).toEqual({
      text: "Priya Sharma",
      phoneDigits: null,
      phoneExact: null,
    });
    expect(parseCustomerSearch("priya98@gmail.com")).toEqual({
      text: "priya98@gmail.com",
      phoneDigits: null,
      phoneExact: null,
    });
  });

  it("matches digit fragments against phone numbers", () => {
    expect(parseCustomerSearch("43210")).toEqual({ text: "43210", phoneDigits: "43210", phoneExact: null });
    expect(parseCustomerSearch("+91 98765")).toEqual({ text: "+91 98765", phoneDigits: "9198765", phoneExact: null });
    expect(parseCustomerSearch("987-65")?.phoneDigits).toBe("98765");
  });

  it("recognises complete numbers in common Indian formats", () => {
    const formats = [
      "9876543210",
      "98765 43210",
      "98765-43210",
      "+91 98765 43210",
      "+919876543210",
      "919876543210",
      "(+91) 98765-43210",
    ];
    for (const format of formats) {
      expect(parseCustomerSearch(format)?.phoneExact, format).toBe("+919876543210");
    }
  });

  it("drops dialling prefixes from the digit fragment", () => {
    expect(parseCustomerSearch("098765 43210")).toEqual({
      text: "098765 43210",
      phoneDigits: "9876543210",
      phoneExact: "+919876543210",
    });
    expect(parseCustomerSearch("0091 98765 43210")).toEqual({
      text: "0091 98765 43210",
      phoneDigits: "919876543210",
      phoneExact: "+919876543210",
    });
    expect(parseCustomerSearch("0987")?.phoneDigits).toBe("987");
  });

  it("requires a minimum number of digits before matching phones", () => {
    expect(MIN_PHONE_SEARCH_DIGITS).toBe(3);
    expect(parseCustomerSearch("98")).toEqual({ text: "98", phoneDigits: null, phoneExact: null });
    expect(parseCustomerSearch("0 9")?.phoneDigits).toBeNull();
    expect(parseCustomerSearch("987")?.phoneDigits).toBe("987");
  });
});

describe("escapeLikePattern", () => {
  it("escapes LIKE wildcards and the escape character", () => {
    expect(escapeLikePattern("100% silk")).toBe("100\\% silk");
    expect(escapeLikePattern("meera_iyer")).toBe("meera\\_iyer");
    expect(escapeLikePattern("a\\b")).toBe("a\\\\b");
    expect(escapeLikePattern("plain text")).toBe("plain text");
  });
});

describe("diffCustomerPatch", () => {
  const current = { name: "Priya Sharma", phone: "+919876543210", email: "priya@example.com", notes: null };

  it("keeps only fields whose value changes", () => {
    expect(diffCustomerPatch(current, {})).toEqual({ changed: [], data: {} });
    expect(
      diffCustomerPatch(current, {
        name: "Priya Sharma",
        phone: "+919876543210",
        email: "priya@example.com",
        notes: null,
      }),
    ).toEqual({ changed: [], data: {} });
    expect(diffCustomerPatch(current, { name: "Priya S.", notes: "Prefers silk" })).toEqual({
      changed: ["name", "notes"],
      data: { name: "Priya S.", notes: "Prefers silk" },
    });
  });

  it("clears the email with null", () => {
    expect(diffCustomerPatch(current, { email: null })).toEqual({ changed: ["email"], data: { email: null } });
    expect(diffCustomerPatch({ ...current, email: null }, { email: null })).toEqual({ changed: [], data: {} });
  });

  it("detects phone and email changes", () => {
    expect(diffCustomerPatch(current, { phone: "+919123456789", email: "new@example.com" })).toEqual({
      changed: ["phone", "email"],
      data: { phone: "+919123456789", email: "new@example.com" },
    });
  });
});

describe("address patches", () => {
  const stored: StoredAddressFields = {
    label: "Home",
    name: "Priya Sharma",
    phone: "+919876543210",
    line1: "12 MG Road",
    line2: "Flat 4B",
    landmark: null,
    city: "Bengaluru",
    state: "Karnataka",
    pincode: "560001",
    country: "India",
  };

  it("merges provided fields and reports real changes", () => {
    const result = mergeAddressPatch(stored, { city: "Mysuru", pincode: "570001", state: "Karnataka" });
    expect(result.changed).toEqual(["city", "pincode"]);
    expect(result.merged).toEqual({ ...stored, city: "Mysuru", pincode: "570001" });
    expect(stored.city).toBe("Bengaluru");
  });

  it("clears optional fields with null and ignores null for required fields", () => {
    const result = mergeAddressPatch(stored, { label: null, line2: null, landmark: null, name: null, city: null });
    expect(result.changed).toEqual(["label", "line2"]);
    expect(result.merged).toMatchObject({
      label: null,
      line2: null,
      landmark: null,
      name: "Priya Sharma",
      city: "Bengaluru",
    });
  });

  it("returns no changes for an empty patch", () => {
    expect(mergeAddressPatch(stored, {})).toEqual({ merged: stored, changed: [] });
  });

  it("converts stored NULLs to undefined for re-validation", () => {
    expect(addressToInput({ ...stored, label: null, line2: null })).toEqual({
      label: undefined,
      name: "Priya Sharma",
      phone: "+919876543210",
      line1: "12 MG Road",
      line2: undefined,
      landmark: undefined,
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "560001",
      country: "India",
    });
  });
});
