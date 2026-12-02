import { describe, expect, it } from "vitest";

import {
  addressFormValues,
  customerEditValues,
  describeMatchedOn,
  emptyCustomerValues,
  getDuplicateMatches,
  mapAddressIssuePath,
  newCustomerAddress,
  toCreateAddressBody,
  toCreateCustomerBody,
  toUpdateAddressBody,
  toUpdateCustomerBody,
} from "@/app/(admin)/admin/customers/_components/customer-model";
import { ApiError } from "@/lib/http/client";
import {
  createCustomerAddressSchema,
  createCustomerSchema,
  updateCustomerAddressSchema,
  updateCustomerSchema,
} from "@/modules/customers/customers.schemas";
import type { CustomerAddressDto } from "@/modules/customers/customers.types";

const MATCH = {
  id: "5a0c8f8e-1d2b-4c3d-9e8f-7a6b5c4d3e2f",
  name: "Priya Sharma",
  phone: "+919876543210",
  email: null,
  matchedOn: ["phone"],
};

const ADDRESS: CustomerAddressDto = {
  id: "8c3e2b1a-0f9e-4d8c-b7a6-5e4d3c2b1a09",
  label: null,
  name: "Priya Sharma",
  phone: "+919876543210",
  line1: "12 MG Road",
  line2: null,
  landmark: "Near the temple",
  city: "Bengaluru",
  state: "Karnataka",
  pincode: "560001",
  country: "India",
  isDefault: true,
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
};

describe("duplicate customers", () => {
  it("reads the matches of a DUPLICATE_CUSTOMER error only", () => {
    const duplicate = new ApiError({
      status: 409,
      code: "DUPLICATE_CUSTOMER",
      message: "A customer with the same phone number or email already exists.",
      details: { matches: [MATCH, { id: 1, name: "broken" }] },
    });
    expect(getDuplicateMatches(duplicate)).toEqual([MATCH]);
    expect(getDuplicateMatches(new ApiError({ status: 409, code: "DUPLICATE_CUSTOMER", message: "x" }))).toEqual([]);
    expect(getDuplicateMatches(new ApiError({ status: 409, code: "CONFLICT", message: "x" }))).toBeNull();
    expect(getDuplicateMatches(new Error("boom"))).toBeNull();
  });

  it("says why a customer matched", () => {
    expect(describeMatchedOn({ matchedOn: ["phone"] })).toBe("Same phone number");
    expect(describeMatchedOn({ matchedOn: ["email"] })).toBe("Same email");
    expect(describeMatchedOn({ matchedOn: ["phone", "email"] })).toBe("Same phone number and email");
    expect(describeMatchedOn({ matchedOn: [] })).toBe("Similar details");
  });
});

describe("create customer body", () => {
  it("omits empty optional fields and normalises the phone number", () => {
    const parsed = createCustomerSchema.parse({ ...emptyCustomerValues(), name: " Priya ", phone: "98765 43210" });
    expect(toCreateCustomerBody(parsed, false)).toEqual({ name: "Priya", phone: "+919876543210" });
  });

  it("includes email, notes, the first address and allowDuplicate when given", () => {
    const parsed = createCustomerSchema.parse({
      name: "Priya",
      phone: "9876543210",
      email: "Priya@Example.com",
      notes: "Prefers cotton",
      address: {
        ...newCustomerAddress("Priya", "9876543210"),
        line1: "12 MG Road",
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560001",
      },
    });
    const body = toCreateCustomerBody(parsed, true);
    expect(body).toMatchObject({
      name: "Priya",
      phone: "+919876543210",
      email: "priya@example.com",
      notes: "Prefers cotton",
      allowDuplicate: true,
      address: { name: "Priya", phone: "+919876543210", line1: "12 MG Road", country: "India" },
    });
    expect(createCustomerSchema.safeParse(body).success).toBe(true);
  });

  it("prefills the first address with the customer's name and phone", () => {
    expect(newCustomerAddress(" Priya ", " 98765 43210 ")).toMatchObject({
      name: "Priya",
      phone: "98765 43210",
      label: "",
      country: "India",
    });
  });
});

describe("update customer body", () => {
  it("starts from the stored values and clears email and notes when emptied", () => {
    const initial = customerEditValues({ name: "Priya", phone: "+919876543210", email: null, notes: null });
    expect(initial).toEqual({ name: "Priya", phone: "+91 98765 43210", email: "", notes: "" });
    const parsed = updateCustomerSchema.parse(initial);
    expect(toUpdateCustomerBody(parsed, false)).toEqual({
      name: "Priya",
      phone: "+919876543210",
      email: null,
      notes: null,
    });
  });

  it("keeps new values and adds allowDuplicate on request", () => {
    const parsed = updateCustomerSchema.parse({
      name: "Priya S",
      phone: "+91 91234 56789",
      email: "P@X.IN",
      notes: "VIP",
    });
    expect(toUpdateCustomerBody(parsed, true)).toEqual({
      name: "Priya S",
      phone: "+919123456789",
      email: "p@x.in",
      notes: "VIP",
      allowDuplicate: true,
    });
  });
});

describe("address bodies", () => {
  const customer = { name: "Priya", phone: "+919876543210" };

  it("prefills a new address and maps a stored one into form values", () => {
    expect(addressFormValues(null, customer, { makeDefault: true }).address).toMatchObject({
      name: "Priya",
      phone: "+91 98765 43210",
      line1: "",
      country: "India",
      isDefault: true,
    });
    expect(addressFormValues(ADDRESS, customer).address).toEqual({
      label: "",
      name: "Priya Sharma",
      phone: "+91 98765 43210",
      line1: "12 MG Road",
      line2: "",
      landmark: "Near the temple",
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "560001",
      country: "India",
      isDefault: true,
    });
  });

  it("sends isDefault on create only when asked", () => {
    const parsed = createCustomerAddressSchema.parse(addressFormValues(ADDRESS, customer).address);
    expect(toCreateAddressBody({ ...parsed, isDefault: false })).not.toHaveProperty("isDefault");
    expect(toCreateAddressBody({ ...parsed, isDefault: true })).toMatchObject({ isDefault: true });
  });

  it("clears emptied optional fields on update and only ever makes an address the default", () => {
    const form = { ...addressFormValues(ADDRESS, customer).address, landmark: "  ", isDefault: true };
    const parsed = createCustomerAddressSchema.parse(form);
    const body = toUpdateAddressBody(parsed, true);
    expect(body).toMatchObject({ label: null, line2: null, landmark: null, phone: "+919876543210" });
    expect(body).not.toHaveProperty("isDefault");
    expect(updateCustomerAddressSchema.safeParse(body).success).toBe(true);
    expect(toUpdateAddressBody(parsed, false)).toMatchObject({ isDefault: true });
  });

  it("maps API issue paths to the address fields of the dialog", () => {
    expect(mapAddressIssuePath("pincode")).toBe("address.pincode");
    expect(mapAddressIssuePath("address.city")).toBe("address.city");
    expect(mapAddressIssuePath("")).toBeNull();
  });
});
