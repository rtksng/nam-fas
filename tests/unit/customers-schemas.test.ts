import { describe, expect, it } from "vitest";

import {
  createCustomerAddressSchema,
  createCustomerSchema,
  customerAddressParamsSchema,
  customerDuplicatesQuerySchema,
  customerIdParamsSchema,
  listCustomersQuerySchema,
  updateCustomerAddressSchema,
  updateCustomerSchema,
} from "@/modules/customers/customers.schemas";

const address = {
  label: "Home",
  name: "Priya Sharma",
  phone: "98765 43210",
  line1: "12 MG Road",
  city: "Bengaluru",
  state: "Karnataka",
  pincode: "560001",
};

function issuePaths(result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }): string[] {
  return (result.error?.issues ?? []).map((issue) => issue.path.map(String).join("."));
}

describe("createCustomerSchema", () => {
  it("normalizes Indian phone numbers in every common format", () => {
    const formats = [
      "9876543210",
      " 98765 43210 ",
      "98765-43210",
      "98765.43210",
      "09876543210",
      "919876543210",
      "+919876543210",
      "+91 98765 43210",
      "+91-98765-43210",
      "(+91) 98765 43210",
      "0091 98765 43210",
    ];
    for (const phone of formats) {
      const parsed = createCustomerSchema.parse({ name: "Priya", phone });
      expect(parsed.phone, phone).toBe("+919876543210");
    }
  });

  it("accepts international numbers with a country code", () => {
    expect(createCustomerSchema.parse({ name: "John", phone: "+1 (415) 555-2671" }).phone).toBe("+14155552671");
    expect(createCustomerSchema.parse({ name: "Amal", phone: "+971 50 123 4567" }).phone).toBe("+971501234567");
  });

  it("rejects invalid phone numbers", () => {
    for (const phone of ["", "12345", "5876543210", "+91 12345 67890", "98765abc10", "1234567890123456789"]) {
      const result = createCustomerSchema.safeParse({ name: "Priya", phone });
      expect(result.success, phone).toBe(false);
      expect(issuePaths(result)).toContain("phone");
    }
    expect(createCustomerSchema.safeParse({ name: "Priya" }).success).toBe(false);
  });

  it("lower-cases emails, drops blanks and validates", () => {
    expect(createCustomerSchema.parse({ name: "Priya", phone: "9876543210", email: " Priya@Example.COM " }).email).toBe(
      "priya@example.com",
    );
    expect(createCustomerSchema.parse({ name: "Priya", phone: "9876543210", email: "" }).email).toBeUndefined();
    expect(issuePaths(createCustomerSchema.safeParse({ name: "Priya", phone: "9876543210", email: "nope" }))).toContain(
      "email",
    );
  });

  it("validates name and notes", () => {
    expect(issuePaths(createCustomerSchema.safeParse({ name: "  ", phone: "9876543210" }))).toContain("name");
    expect(issuePaths(createCustomerSchema.safeParse({ name: "x".repeat(121), phone: "9876543210" }))).toContain(
      "name",
    );
    expect(createCustomerSchema.parse({ name: " Priya ", phone: "9876543210", notes: "" })).toMatchObject({
      name: "Priya",
      notes: undefined,
    });
    expect(
      createCustomerSchema.parse({ name: "Priya", phone: "9876543210", notes: "n".repeat(2000) }).notes,
    ).toHaveLength(2000);
    expect(
      issuePaths(createCustomerSchema.safeParse({ name: "Priya", phone: "9876543210", notes: "n".repeat(2001) })),
    ).toContain("notes");
  });

  it("validates an optional first address", () => {
    const parsed = createCustomerSchema.parse({ name: "Priya", phone: "9876543210", address, allowDuplicate: true });
    expect(parsed.address).toMatchObject({
      label: "Home",
      phone: "+919876543210",
      country: "India",
      pincode: "560001",
    });
    expect(parsed.allowDuplicate).toBe(true);
    expect(createCustomerSchema.parse({ name: "Priya", phone: "9876543210", address: null }).address).toBeNull();

    const badPin = createCustomerSchema.safeParse({
      name: "Priya",
      phone: "9876543210",
      address: { ...address, pincode: "12345" },
    });
    expect(issuePaths(badPin)).toContain("address.pincode");
    const badState = createCustomerSchema.safeParse({
      name: "Priya",
      phone: "9876543210",
      address: { ...address, state: "Narnia" },
    });
    expect(issuePaths(badState)).toContain("address.state");
    const longLabel = createCustomerSchema.safeParse({
      name: "Priya",
      phone: "9876543210",
      address: { ...address, label: "L".repeat(41) },
    });
    expect(issuePaths(longLabel)).toContain("address.label");
  });

  it("rejects non-boolean allowDuplicate", () => {
    expect(
      issuePaths(createCustomerSchema.safeParse({ name: "Priya", phone: "9876543210", allowDuplicate: "yes" })),
    ).toContain("allowDuplicate");
  });
});

describe("address schemas", () => {
  it("accepts foreign postal codes matching the database format", () => {
    const uk = createCustomerAddressSchema.parse({
      ...address,
      phone: "+44 20 7946 0958",
      city: "London",
      state: "England",
      country: "United Kingdom",
      pincode: "SW1A 1AA",
      isDefault: true,
    });
    expect(uk).toMatchObject({ pincode: "SW1A 1AA", phone: "+442079460958", isDefault: true });
    const bad = createCustomerAddressSchema.safeParse({
      ...address,
      country: "France",
      state: "Paris",
      pincode: "75#01",
    });
    expect(issuePaths(bad)).toContain("pincode");
  });

  it("rejects a non-boolean isDefault", () => {
    expect(issuePaths(createCustomerAddressSchema.safeParse({ ...address, isDefault: "true" }))).toContain("isDefault");
  });

  it("parses partial address updates", () => {
    expect(updateCustomerAddressSchema.parse({})).toEqual({});
    expect(
      updateCustomerAddressSchema.parse({ city: " Mumbai ", line2: "", label: null, phone: "098765 43210" }),
    ).toEqual({
      city: "Mumbai",
      line2: null,
      label: null,
      phone: "+919876543210",
    });
    expect(updateCustomerAddressSchema.parse({ isDefault: true })).toEqual({ isDefault: true });
    expect(issuePaths(updateCustomerAddressSchema.safeParse({ pincode: "12" }))).toContain("pincode");
    expect(issuePaths(updateCustomerAddressSchema.safeParse({ name: "" }))).toContain("name");
    expect(issuePaths(updateCustomerAddressSchema.safeParse({ phone: "123" }))).toContain("phone");
  });
});

describe("updateCustomerSchema", () => {
  it("keeps absent fields absent", () => {
    expect(updateCustomerSchema.parse({})).toEqual({});
    expect(updateCustomerSchema.parse({ name: " Priya S " })).toEqual({ name: "Priya S" });
  });

  it("clears email and notes with null or an empty string", () => {
    expect(updateCustomerSchema.parse({ email: null, notes: null })).toEqual({ email: null, notes: null });
    expect(updateCustomerSchema.parse({ email: "", notes: "  " })).toEqual({ email: null, notes: null });
    expect(updateCustomerSchema.parse({ email: " New@Example.com " })).toEqual({ email: "new@example.com" });
    expect(issuePaths(updateCustomerSchema.safeParse({ email: "not-an-email" }))).toContain("email");
  });

  it("never clears the name or phone", () => {
    expect(issuePaths(updateCustomerSchema.safeParse({ name: "" }))).toContain("name");
    expect(issuePaths(updateCustomerSchema.safeParse({ phone: "" }))).toContain("phone");
    expect(issuePaths(updateCustomerSchema.safeParse({ phone: null }))).toContain("phone");
    expect(updateCustomerSchema.parse({ phone: "+91 91234 56789", allowDuplicate: true })).toEqual({
      phone: "+919123456789",
      allowDuplicate: true,
    });
  });
});

describe("query and params schemas", () => {
  it("applies list defaults and coerces query strings", () => {
    expect(listCustomersQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20, sort: "created_desc" });
    expect(
      listCustomersQuerySchema.parse({ page: "2", pageSize: "50", sort: "last_order_desc", search: " 43210 " }),
    ).toEqual({
      page: 2,
      pageSize: 50,
      sort: "last_order_desc",
      search: "43210",
    });
    expect(listCustomersQuerySchema.parse({ search: "   " }).search).toBeUndefined();
    expect(listCustomersQuerySchema.safeParse({ sort: "price_asc" }).success).toBe(false);
    expect(listCustomersQuerySchema.safeParse({ pageSize: "101" }).success).toBe(false);
    expect(listCustomersQuerySchema.safeParse({ page: "0" }).success).toBe(false);
  });

  it("normalizes duplicate-check inputs", () => {
    expect(customerDuplicatesQuerySchema.parse({})).toEqual({});
    expect(
      customerDuplicatesQuerySchema.parse({ phone: "098765 43210", email: "PRIYA@example.com", excludeId: "" }),
    ).toEqual({ phone: "+919876543210", email: "priya@example.com" });
    expect(customerDuplicatesQuerySchema.parse({ phone: "", email: "" })).toEqual({});
    expect(customerDuplicatesQuerySchema.safeParse({ excludeId: "abc" }).success).toBe(false);
    expect(customerDuplicatesQuerySchema.safeParse({ phone: "123" }).success).toBe(false);
  });

  it("validates route params", () => {
    const id = "0195d3c4-5b6a-7c8d-9e0f-112233445566";
    expect(customerIdParamsSchema.parse({ id })).toEqual({ id });
    expect(customerIdParamsSchema.safeParse({ id: "42" }).success).toBe(false);
    expect(customerAddressParamsSchema.parse({ id, addressId: id })).toEqual({ id, addressId: id });
    expect(customerAddressParamsSchema.safeParse({ id }).success).toBe(false);
  });
});
