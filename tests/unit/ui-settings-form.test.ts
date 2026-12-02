import { describe, expect, it } from "vitest";

import {
  buildSettingsPatch,
  financialYearOf,
  gstinState,
  invoiceNumberExample,
  isBlankAddress,
  sameAddress,
  settingsErrorPath,
  settingsFormSchema,
  type SettingsFormOutput,
  type SettingsFormValues,
  settingsToFormValues,
} from "@/app/(admin)/admin/settings/_components/settings-form-model";
import {
  timeZoneKeywords,
  timeZoneLabel,
  timeZoneOffsetLabel,
  timeZoneOptions,
} from "@/app/(admin)/admin/settings/_components/time-zones";
import { updateSettingsSchema } from "@/modules/settings/settings.schemas";
import type { BusinessSettingsDto } from "@/modules/settings/settings.service";

const BUSINESS_ADDRESS = {
  line1: "14 Laxmi Road",
  city: "Pune",
  state: "Maharashtra",
  pincode: "411030",
  country: "India",
};

function settings(overrides: Partial<BusinessSettingsDto> = {}): BusinessSettingsDto {
  return {
    shopName: "Sundari Sarees",
    logoKey: null,
    logoUrl: null,
    businessEmail: "hello@sundari.in",
    businessPhone: "+919876543210",
    whatsappNumber: null,
    businessAddress: BUSINESS_ADDRESS,
    pickupAddress: null,
    gstRegistered: false,
    gstin: null,
    invoicePrefix: "INV",
    currency: "INR",
    defaultShippingCharge: 9900,
    defaultLowStockThreshold: 5,
    timeZone: "Asia/Kolkata",
    codEnabled: true,
    codFee: 3900,
    freeShippingFrom: 300000,
    codMaxOrderTotal: 1000000,
    codMaxOpenOrders: 2,
    unpaidHoldMinutes: 30,
    unpaidMaxOpenOrders: 2,
    fewLeftAt: 3,
    returnWindowDays: 3,
    autoInvoices: true,
    parcelWeightGrams: 500,
    parcelLengthCm: 35,
    parcelWidthCm: 25,
    parcelHeightCm: 5,
    updatedAt: "2026-11-20T10:00:00.000Z",
    ...overrides,
  };
}

function parse(values: SettingsFormValues) {
  return settingsFormSchema.safeParse(values);
}

/** First message per field — what React Hook Form shows (criteriaMode "firstError"). */
function issuesOf(values: SettingsFormValues): Record<string, string> {
  const result = parse(values);
  if (result.success) return {};
  const issues: Record<string, string> = {};
  for (const issue of result.error.issues) issues[issue.path.join(".")] ??= issue.message;
  return issues;
}

function outputOf(values: SettingsFormValues): SettingsFormOutput {
  const result = parse(values);
  if (!result.success) throw new Error(JSON.stringify(result.error.issues));
  return result.data;
}

describe("settings → form values", () => {
  it("fills every input and formats phone numbers for reading", () => {
    const values = settingsToFormValues(settings());
    expect(values.businessPhone).toBe("+91 98765 43210");
    expect(values.whatsappNumber).toBe("");
    expect(values.businessAddress).toEqual({ ...BUSINESS_ADDRESS, line2: "", landmark: "" });
    expect(values.pickupAddress).toEqual({
      line1: "",
      line2: "",
      landmark: "",
      city: "",
      state: "",
      pincode: "",
      country: "India",
    });
    expect(values.gstin).toBe("");
  });

  it("ticks 'same as business address' when there is no pickup address or it is the same", () => {
    expect(settingsToFormValues(settings()).pickupSameAsBusiness).toBe(true);
    expect(
      settingsToFormValues(settings({ pickupAddress: { ...BUSINESS_ADDRESS, state: "maharashtra" } }))
        .pickupSameAsBusiness,
    ).toBe(true);
    expect(
      settingsToFormValues(settings({ pickupAddress: { ...BUSINESS_ADDRESS, line1: "Warehouse 3, Hadapsar" } }))
        .pickupSameAsBusiness,
    ).toBe(false);
  });

  it("unchanged settings validate and produce an empty patch", () => {
    for (const current of [
      settings(),
      settings({ gstRegistered: true, gstin: "27ABCDE1234F1Z5", whatsappNumber: "+919812345678" }),
      // A GSTIN stored while the business is not GST-registered (its field is hidden): left alone.
      settings({ gstRegistered: false, gstin: "27ABCDE1234F1Z5" }),
      settings({ pickupAddress: { ...BUSINESS_ADDRESS, line1: "Warehouse 3, Hadapsar" }, businessAddress: null }),
    ]) {
      expect(buildSettingsPatch(current, outputOf(settingsToFormValues(current)))).toEqual({});
    }
  });
});

describe("settings form validation (API field rules)", () => {
  const base = () => settingsToFormValues(settings());

  it("reuses the API messages", () => {
    expect(issuesOf({ ...base(), shopName: "  " })).toEqual({ shopName: "Shop name is required." });
    expect(issuesOf({ ...base(), businessEmail: "not-an-email" })).toEqual({
      businessEmail: "Enter a valid email address.",
    });
    expect(issuesOf({ ...base(), whatsappNumber: "12345" })).toEqual({ whatsappNumber: "Enter a valid phone number." });
    expect(issuesOf({ ...base(), invoicePrefix: "INV-26" })).toEqual({
      invoicePrefix: "Invoice prefix must be 1-5 letters or digits.",
    });
    expect(issuesOf({ ...base(), timeZone: "IST" })).toEqual({
      timeZone: "Enter a valid IANA time zone, e.g. Asia/Kolkata.",
    });
  });

  it("normalises what the API normalises", () => {
    const output = outputOf({
      ...base(),
      shopName: "  Sundari  ",
      businessEmail: " Hello@Sundari.IN ",
      whatsappNumber: "098123 45678",
      invoicePrefix: " sun ",
    });
    expect(output.shopName).toBe("Sundari");
    expect(output.businessEmail).toBe("hello@sundari.in");
    expect(output.whatsappNumber).toBe("+919812345678");
    expect(output.invoicePrefix).toBe("SUN");
  });

  it("treats empty optional contact fields as cleared", () => {
    const output = outputOf({ ...base(), businessEmail: " ", businessPhone: "" });
    expect(output.businessEmail).toBeNull();
    expect(output.businessPhone).toBeNull();
  });

  it("requires a GSTIN only while GST-registered, and checks one that is kept while not", () => {
    expect(issuesOf({ ...base(), gstRegistered: true, gstin: "" })).toEqual({
      gstin: "GSTIN is required when the business is GST-registered.",
    });
    expect(issuesOf({ ...base(), gstRegistered: true, gstin: "27ABCDE1234F1Z" })).toEqual({
      gstin: "Enter a valid 15-character GSTIN.",
    });
    expect(issuesOf({ ...base(), gstRegistered: true, gstin: "99ABCDE1234F1Z5" })).toEqual({
      gstin: "GSTIN state code is not valid.",
    });
    expect(outputOf({ ...base(), gstRegistered: true, gstin: " 27abcde1234f1z5 " }).gstin).toBe("27ABCDE1234F1Z5");
    // Not registered: the GSTIN is optional, kept when given (orders placed with GST still need it), and
    // still checked.
    expect(outputOf({ ...base(), gstRegistered: false, gstin: "27abcde1234f1z5" }).gstin).toBe("27ABCDE1234F1Z5");
    expect(outputOf({ ...base(), gstRegistered: false, gstin: "  " }).gstin).toBeNull();
    expect(issuesOf({ ...base(), gstRegistered: false, gstin: "27ABCDE1234F1Z" })).toEqual({
      gstin: "Enter a valid 15-character GSTIN.",
    });
  });

  it("validates a started address completely and treats an empty one as no address", () => {
    const blank = { line1: "", line2: "", landmark: "", city: "", state: "", pincode: "", country: "India" };
    expect(isBlankAddress(blank)).toBe(true);
    expect(outputOf({ ...base(), businessAddress: blank }).businessAddress).toBeNull();
    expect(issuesOf({ ...base(), businessAddress: { ...blank, line1: "14 Laxmi Road", pincode: "4110" } })).toEqual({
      "businessAddress.city": "City is required.",
      "businessAddress.state": "State is required.",
      "businessAddress.pincode": "Enter a valid 6-digit PIN code.",
    });
  });

  it("asks for the country in plain words when it is cleared", () => {
    const started = { ...base().businessAddress, country: " " };
    expect(issuesOf({ ...base(), businessAddress: started })).toEqual({
      "businessAddress.country": "Enter the country, for example India.",
    });
  });

  it("ignores the hidden pickup fields while the pickup follows the business address", () => {
    const values = { ...base(), pickupAddress: { ...base().pickupAddress, line1: "half typed" } };
    expect(outputOf({ ...values, pickupSameAsBusiness: true }).pickupAddress).toBeNull();
    expect(issuesOf({ ...values, pickupSameAsBusiness: false })).toMatchObject({
      "pickupAddress.city": "City is required.",
    });
  });

  it("checks the money and threshold inputs, including text that is not a number", () => {
    expect(issuesOf({ ...base(), defaultShippingCharge: Number.NaN })).toEqual({
      defaultShippingCharge: "Enter a valid amount in rupees, for example 99 or 99.50.",
    });
    expect(issuesOf({ ...base(), defaultShippingCharge: undefined })).toEqual({
      defaultShippingCharge: "Enter the shipping charge (0 for free shipping).",
    });
    expect(issuesOf({ ...base(), defaultShippingCharge: 10_000_001 })).toEqual({
      defaultShippingCharge: "Shipping charge is too large.",
    });
    expect(issuesOf({ ...base(), defaultLowStockThreshold: 100_001 })).toEqual({
      defaultLowStockThreshold: "Enter a number up to 1,00,000.",
    });
    expect(outputOf({ ...base(), defaultShippingCharge: 0, defaultLowStockThreshold: 0 })).toMatchObject({
      defaultShippingCharge: 0,
      defaultLowStockThreshold: 0,
    });
  });

  it("reports every problem at once", () => {
    expect(
      Object.keys(issuesOf({ ...base(), shopName: "", invoicePrefix: "", defaultLowStockThreshold: Number.NaN })),
    ).toEqual(["shopName", "invoicePrefix", "defaultLowStockThreshold"]);
  });

  it("checks the usual parcel: whole grams and centimetres within the limits, in plain words", () => {
    expect(issuesOf({ ...base(), parcelWeightGrams: undefined })).toEqual({
      parcelWeightGrams: "Enter the weight in grams, for example 600.",
    });
    expect(issuesOf({ ...base(), parcelLengthCm: Number.NaN })).toEqual({ parcelLengthCm: "Enter a whole number." });
    expect(issuesOf({ ...base(), parcelWeightGrams: 20 })).toEqual({
      parcelWeightGrams: "Parcel weight must be at least 50.",
    });
    expect(issuesOf({ ...base(), parcelHeightCm: 101 })).toEqual({
      parcelHeightCm: "Parcel height can be at most 100.",
    });
    expect(issuesOf({ ...base(), parcelWidthCm: 20.5 })).toEqual({
      parcelWidthCm: "Parcel width must be a whole number.",
    });
    expect(
      outputOf({ ...base(), parcelWeightGrams: 650, parcelLengthCm: 30, parcelWidthCm: 20, parcelHeightCm: 4 }),
    ).toMatchObject({ parcelWeightGrams: 650, parcelLengthCm: 30, parcelWidthCm: 20, parcelHeightCm: 4 });
  });
});

describe("PATCH /settings body (only changed fields)", () => {
  it("sends only what changed, in the API's shapes, and the API schema accepts it", () => {
    const current = settings();
    const values = settingsToFormValues(current);
    const patch = buildSettingsPatch(
      current,
      outputOf({ ...values, shopName: "Sundari Silks", whatsappNumber: "98123 45678", defaultShippingCharge: 4900 }),
    );
    expect(patch).toEqual({ shopName: "Sundari Silks", whatsappNumber: "+919812345678", defaultShippingCharge: 4900 });
    expect(updateSettingsSchema.safeParse(patch).success).toBe(true);
  });

  it("sends only the parcel values that changed", () => {
    const current = settings();
    const patch = buildSettingsPatch(
      current,
      outputOf({ ...settingsToFormValues(current), parcelWeightGrams: 650, parcelHeightCm: 4 }),
    );
    expect(patch).toEqual({ parcelWeightGrams: 650, parcelHeightCm: 4 });
    expect(updateSettingsSchema.safeParse(patch).success).toBe(true);
  });

  it("sends GST registration and GSTIN together, and keeps the GSTIN when registration is turned off", () => {
    const unregistered = settings();
    expect(
      buildSettingsPatch(
        unregistered,
        outputOf({ ...settingsToFormValues(unregistered), gstRegistered: true, gstin: "27abcde1234f1z5" }),
      ),
    ).toEqual({ gstRegistered: true, gstin: "27ABCDE1234F1Z5" });

    const registered = settings({ gstRegistered: true, gstin: "27ABCDE1234F1Z5" });
    expect(
      buildSettingsPatch(registered, outputOf({ ...settingsToFormValues(registered), gstRegistered: false })),
    ).toEqual({ gstRegistered: false });
    // Emptying the field is how it is removed.
    expect(
      buildSettingsPatch(
        registered,
        outputOf({ ...settingsToFormValues(registered), gstRegistered: false, gstin: "" }),
      ),
    ).toEqual({ gstRegistered: false, gstin: null });
  });

  it("does not clear a GSTIN stored while unregistered when another field is saved", () => {
    const current = settings({ gstRegistered: false, gstin: "27ABCDE1234F1Z5" });
    const values = settingsToFormValues(current);
    expect(buildSettingsPatch(current, outputOf({ ...values, shopName: "Sundari Silks" }))).toEqual({
      shopName: "Sundari Silks",
    });
    // Turning registration on shows the stored GSTIN again; it is kept as it is.
    expect(buildSettingsPatch(current, outputOf({ ...values, gstRegistered: true }))).toEqual({ gstRegistered: true });
  });

  it("sends the logo key when a logo is uploaded or removed", () => {
    const current = settings({ logoKey: "branding/2026/11/old.webp", logoUrl: "/media/branding/2026/11/old.webp" });
    const values = settingsToFormValues(current);
    expect(buildSettingsPatch(current, outputOf({ ...values, logoKey: "branding/2026/11/new.webp" }))).toEqual({
      logoKey: "branding/2026/11/new.webp",
    });
    expect(buildSettingsPatch(current, outputOf({ ...values, logoKey: null }))).toEqual({ logoKey: null });
  });

  it("handles the pickup address helper", () => {
    // No pickup address stored + "same as business": nothing to send, even when the business address changes.
    const noPickup = settings();
    const moved = { ...settingsToFormValues(noPickup).businessAddress, line1: "22 FC Road" };
    expect(
      buildSettingsPatch(noPickup, outputOf({ ...settingsToFormValues(noPickup), businessAddress: moved })),
    ).toEqual({
      businessAddress: { ...BUSINESS_ADDRESS, line1: "22 FC Road", country: "India" },
    });

    // A separate pickup address switched to "same as business": store a copy of the business address.
    const warehouse = { ...BUSINESS_ADDRESS, line1: "Warehouse 3, Hadapsar" };
    const separate = settings({ pickupAddress: warehouse });
    const patch = buildSettingsPatch(
      separate,
      outputOf({ ...settingsToFormValues(separate), pickupSameAsBusiness: true }),
    );
    expect(patch).toEqual({ pickupAddress: { ...BUSINESS_ADDRESS, country: "India" } });

    // Unticking and entering a different pickup address sends it.
    const unticked = {
      ...settingsToFormValues(noPickup),
      pickupSameAsBusiness: false,
      pickupAddress: { ...settingsToFormValues(noPickup).businessAddress, line1: "Warehouse 3, Hadapsar" },
    };
    expect(buildSettingsPatch(noPickup, outputOf(unticked))).toEqual({
      pickupAddress: { ...warehouse, country: "India" },
    });
  });

  it("clears an address that was emptied", () => {
    const current = settings();
    const blank = { line1: "", line2: "", landmark: "", city: "", state: "", pincode: "", country: "India" };
    expect(buildSettingsPatch(current, outputOf({ ...settingsToFormValues(current), businessAddress: blank }))).toEqual(
      {
        businessAddress: null,
      },
    );
  });

  it("compares addresses without caring about blank optional lines or state/country spelling", () => {
    expect(
      sameAddress(BUSINESS_ADDRESS, { ...BUSINESS_ADDRESS, line2: "", state: "MAHARASHTRA", country: "india" }),
    ).toBe(true);
    expect(sameAddress(BUSINESS_ADDRESS, { ...BUSINESS_ADDRESS, landmark: "Near Tulshibaug" })).toBe(false);
    expect(sameAddress(null, null)).toBe(true);
    expect(sameAddress(BUSINESS_ADDRESS, null)).toBe(false);
  });

  it("maps server field errors to the visible fields", () => {
    expect(settingsErrorPath("gstin", false)).toBe("gstin");
    expect(settingsErrorPath("pickupAddress.pincode", true)).toBe("businessAddress.pincode");
    expect(settingsErrorPath("pickupAddress.pincode", false)).toBe("pickupAddress.pincode");
    expect(settingsErrorPath("", false)).toBeNull();
  });
});

describe("invoice number example and GSTIN state", () => {
  it("uses the Indian financial year (April–March) of the business date", () => {
    expect(financialYearOf("2026-11-26")).toEqual({ label: "2026-27", short: "2627" });
    expect(financialYearOf("2027-03-31")).toEqual({ label: "2026-27", short: "2627" });
    expect(financialYearOf("2027-04-01")).toEqual({ label: "2027-28", short: "2728" });
  });

  it("shows the first number of the year for the prefix being typed", () => {
    expect(invoiceNumberExample("INV", "2026-11-26")).toBe("INV/2627/00001");
    expect(invoiceNumberExample(" ss26 ", "2026-11-26")).toBe("SS26/2627/00001");
    expect(invoiceNumberExample("TOOLONG", "2026-11-26")).toBeNull();
    expect(invoiceNumberExample("", "2026-11-26")).toBeNull();
  });

  it("names the GSTIN's state from its first two digits", () => {
    expect(gstinState("27ABCDE1234F1Z5")).toEqual({ code: "27", name: "Maharashtra" });
    expect(gstinState("07")).toEqual({ code: "07", name: "Delhi" });
    expect(gstinState("99ABCDE1234F1Z5")).toBeNull();
    expect(gstinState("2")).toBeNull();
  });
});

describe("time zone choices", () => {
  it("uses current names, always includes the saved value, UTC and the default, and sorts", () => {
    const options = timeZoneOptions("Asia/Kolkata", ["Europe/London", "Asia/Calcutta", "America/New_York"]);
    expect(options).toEqual(["America/New_York", "Asia/Kolkata", "Europe/London", "UTC"]);
    expect(timeZoneOptions("Asia/Dubai", [])).toEqual(["Asia/Dubai", "Asia/Kolkata", "UTC"]);
    expect(timeZoneOptions("Asia/Kolkata", ["EST", "Asia/Kolkata"])).toEqual(["Asia/Kolkata", "UTC"]);
  });

  it("includes Asia/Kolkata with the runtime's own list", () => {
    const options = timeZoneOptions("Asia/Kolkata");
    expect(options).toContain("Asia/Kolkata");
    expect(options).not.toContain("Asia/Calcutta");
    expect(options.length).toBeGreaterThan(300);
  });

  it("labels zones for people", () => {
    expect(timeZoneOffsetLabel("Asia/Kolkata", new Date("2026-11-26T12:00:00Z"))).toBe("GMT+05:30");
    expect(timeZoneOffsetLabel("UTC", new Date("2026-11-26T12:00:00Z"))).toBe("GMT+00:00");
    expect(timeZoneOffsetLabel("Not/AZone", new Date("2026-11-26T12:00:00Z"))).toBe("");
    expect(timeZoneLabel("America/Argentina/Buenos_Aires")).toBe("Buenos Aires (America/Argentina)");
    expect(timeZoneLabel("UTC")).toBe("UTC");
    expect(timeZoneKeywords("Asia/Kolkata")).toEqual(["Asia/Kolkata", "Asia/Kolkata", "India", "IST", "Calcutta"]);
  });
});
