import "server-only";

import { createHash } from "node:crypto";

import { getEnv, isDelhiveryConfigured } from "@/config/env";
import { readBodyBytes } from "@/lib/api/body";
import { safeEqual } from "@/lib/security/request";

import type { ShipmentStatusValue } from "../shipping.rules";
import { providerFetch } from "./http";
import {
  type ProviderTrackingEvent,
  type ServiceabilityResult,
  type ShipmentBookingRequest,
  type ShipmentBookingResult,
  type ShippingProviderAdapter,
  ShippingProviderError,
  type TrackingResult,
  type WebhookEnvelope,
} from "./types";

/**
 * Delhivery B2C (Express) adapter — built from Delhivery's official API documentation
 * (see docs/courier-integration.md). Enabled only when DELHIVERY_API_TOKEN and
 * DELHIVERY_PICKUP_LOCATION are configured. NOTE: not yet verified against a live Delhivery account.
 */

export const DELHIVERY_WEBHOOK_HEADER = "x-delhivery-webhook-token";
/** Shipping-label PDFs are a few hundred KB; anything far bigger is not a label. */
const LABEL_MAX_BYTES = 10 * 1024 * 1024;

/** Delhivery NSL codes documented as delivery-attempt failures (NDR). */
const NDR_CODES = new Set([
  "EOD-74",
  "EOD-15",
  "EOD-104",
  "EOD-43",
  "EOD-86",
  "EOD-11",
  "EOD-69",
  "EOD-6",
  "EOD-3",
  "EOD-16",
  "ST-108",
]);

const compact = (value: string | null | undefined) => (value ?? "").toLowerCase().replace(/[^a-z]/g, "");

/**
 * Maps a Delhivery StatusType + Status (+ NSL code) to our normalized status (stateless).
 * Returns null for unknown statuses (e.g. LOST) — the event is stored for review but not applied.
 */
export function mapDelhiveryStatus(
  statusType: string | null | undefined,
  status: string | null | undefined,
  nslCode?: string | null,
): ShipmentStatusValue | null {
  const type = (statusType ?? "").trim().toUpperCase();
  const s = compact(status);
  // "DL/RTO" = returned to origin; the legacy docs also show StatusType "RTO" with Status "RTO".
  if ((type === "DL" || type === "RTO") && s === "rto") return "RTO_DELIVERED";
  // "DL/Delivered" (forward) and "DL/DTO" (reverse delivered to the client).
  if (type === "DL") return "DELIVERED";
  if (type === "RT") return "RTO_IN_TRANSIT";
  if (type === "CN") return "CANCELLED";
  if (type === "PP") return "READY_FOR_PICKUP";
  if (type === "UD" || type === "PU") {
    if (s === "manifested" || s === "open") return "BOOKED";
    if (s === "notpicked" || s === "scheduled") return "READY_FOR_PICKUP";
    if (s === "intransit") return "IN_TRANSIT";
    if (s === "pending") return NDR_CODES.has((nslCode ?? "").trim().toUpperCase()) ? "DELIVERY_FAILED" : "IN_TRANSIT";
    if (s === "dispatched") return "OUT_FOR_DELIVERY";
  }
  return null;
}

/** Delhivery timestamps carry no offset; they are IST (UTC+05:30). Accepts "T" or space separators. */
export function parseDelhiveryTimestamp(value: string | null | undefined): Date | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?/.exec(value.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s, frac] = match;
  const ms = frac ? Number(frac.padEnd(3, "0").slice(0, 3)) : 0;
  const utc =
    Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? "0"), ms) - 330 * 60_000;
  return Number.isFinite(utc) ? new Date(utc) : null;
}

function eventKey(awb: string, type: string, status: string, at: string, nsl: string | null | undefined): string {
  const digest = createHash("sha256")
    .update(`DELHIVERY|${awb}|${type}|${status}|${at}|${nsl ?? ""}`)
    .digest("hex");
  return `dlv:${digest.slice(0, 48)}`;
}

function buildEvent(
  awb: string,
  raw: {
    type?: string | null;
    status?: string | null;
    at?: string | null;
    location?: string | null;
    instructions?: string | null;
    nsl?: string | null;
  },
): ProviderTrackingEvent | null {
  const occurredAt = parseDelhiveryTimestamp(raw.at);
  if (!occurredAt || !raw.status) return null;
  const type = (raw.type ?? "").trim().toUpperCase();
  const status = raw.status.replace(/­/g, "").trim();
  return {
    status: mapDelhiveryStatus(type, status, raw.nsl),
    providerStatus: `${type}/${status}${raw.nsl ? ` (${raw.nsl})` : ""}`.slice(0, 120),
    description: raw.instructions?.slice(0, 500) ?? null,
    location: raw.location?.slice(0, 200) ?? null,
    occurredAt,
    dedupeKey: eventKey(awb, type, status, raw.at ?? "", raw.nsl),
  };
}

/** Removes characters Delhivery rejects in payload values (& # % ; \) and collapses whitespace. */
export function cleanDelhiveryText(value: string | null | undefined, max = 256): string {
  return (value ?? "")
    .replace(/[&#%;\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

const rupees = (paise: number) => Number((paise / 100).toFixed(2));

function nationalPhone(e164: string): string {
  return e164.startsWith("+91") ? e164.slice(3) : e164.replace(/^\+/, "");
}

function istDateTime(date: Date): string {
  const shifted = new Date(date.getTime() + 330 * 60_000);
  return shifted.toISOString().slice(0, 19).replace("T", " ");
}

/** Builds the create-shipment payload (exported for tests). */
export function buildDelhiveryCreatePayload(request: ShipmentBookingRequest, pickupLocationName: string) {
  const address = [request.consignee.line1, request.consignee.line2, request.consignee.landmark]
    .filter(Boolean)
    .join(", ");
  const description = request.items.map((item) => `${item.description} x${item.quantity}`).join(", ");
  const hsnCodes = [
    ...new Set(request.items.map((item) => item.hsnCode).filter((code): code is string => Boolean(code))),
  ];
  const quantity = request.items.reduce((sum, item) => sum + item.quantity, 0);
  return {
    pickup_location: { name: pickupLocationName },
    shipments: [
      {
        name: cleanDelhiveryText(request.consignee.name, 100),
        add: cleanDelhiveryText(address),
        pin: request.consignee.pincode,
        city: cleanDelhiveryText(request.consignee.city, 80),
        state: cleanDelhiveryText(request.consignee.state, 80),
        country: cleanDelhiveryText(request.consignee.country || "India", 60),
        phone: nationalPhone(request.consignee.phone),
        order: request.reference.slice(0, 50),
        payment_mode: request.paymentMode === "COD" ? "COD" : "Prepaid",
        ...(request.paymentMode === "COD" ? { cod_amount: rupees(request.codAmount) } : {}),
        total_amount: rupees(request.declaredValue),
        products_desc: cleanDelhiveryText(description),
        hsn_code: hsnCodes.join(","),
        quantity: String(quantity),
        weight: request.package.weightGrams,
        shipment_length: request.package.lengthCm,
        shipment_width: request.package.widthCm,
        shipment_height: request.package.heightCm,
        seller_name: cleanDelhiveryText(request.seller.name, 100),
        seller_add: cleanDelhiveryText(request.seller.address),
        seller_inv: cleanDelhiveryText(request.seller.invoiceNumber ?? request.orderNumber, 50),
        seller_gst_tin: request.seller.gstin ?? "",
        order_date: istDateTime(request.orderDate),
        shipping_mode: "Surface",
        address_type: "home",
        waybill: "",
        ...(request.returnAddress
          ? {
              return_name: cleanDelhiveryText(request.returnAddress.name, 100),
              return_add: cleanDelhiveryText(
                [request.returnAddress.line1, request.returnAddress.line2].filter(Boolean).join(", "),
              ),
              return_city: cleanDelhiveryText(request.returnAddress.city, 80),
              return_state: cleanDelhiveryText(request.returnAddress.state, 80),
              return_country: cleanDelhiveryText(request.returnAddress.country || "India", 60),
              return_pin: request.returnAddress.pincode,
              return_phone: nationalPhone(request.returnAddress.phone),
            }
          : {}),
      },
    ],
  };
}

interface CreateResponse {
  success?: boolean;
  rmk?: string;
  packages?: { status?: string; waybill?: string; refnum?: string; remarks?: string | string[] }[];
}

interface TrackResponse {
  ShipmentData?: {
    Shipment?: {
      AWB?: string;
      ReferenceNo?: string;
      Status?: {
        Status?: string;
        StatusType?: string;
        StatusDateTime?: string;
        StatusLocation?: string;
        Instructions?: string;
        StatusCode?: string | null;
      };
      Scans?: {
        ScanDetail?: {
          Scan?: string;
          ScanType?: string;
          ScanDateTime?: string;
          StatusDateTime?: string;
          ScannedLocation?: string;
          Instructions?: string;
          StatusCode?: string | null;
        };
      }[];
      ExpectedDeliveryDate?: string | null;
      PromisedDeliveryDate?: string | null;
    };
  }[];
  Error?: string;
}

function remarksText(remarks: string | string[] | undefined, fallback?: string): string {
  const text = Array.isArray(remarks) ? remarks.join("; ") : (remarks ?? "");
  return (text || fallback || "Delhivery rejected the shipment.").slice(0, 300);
}

export class DelhiveryProvider implements ShippingProviderAdapter {
  readonly code = "DELHIVERY" as const;
  readonly displayName = "Delhivery";
  readonly capabilities = {
    serviceability: true,
    apiBooking: true,
    cancellation: true,
    tracking: true,
    providerLabel: true,
    pickup: true,
    webhooks: true,
  };

  isConfigured(): boolean {
    return isDelhiveryConfigured();
  }

  trackingUrl(awbNumber: string): string {
    return `https://www.delhivery.com/track/package/${encodeURIComponent(awbNumber)}`;
  }

  private config() {
    const env = getEnv();
    if (!env.DELHIVERY_API_TOKEN || !env.DELHIVERY_PICKUP_LOCATION) {
      throw new ShippingProviderError(
        "not_configured",
        "Delhivery is not configured (set DELHIVERY_API_TOKEN and DELHIVERY_PICKUP_LOCATION).",
        this.code,
      );
    }
    return {
      baseUrl: env.DELHIVERY_BASE_URL.replace(/\/+$/, ""),
      token: env.DELHIVERY_API_TOKEN,
      pickupLocation: env.DELHIVERY_PICKUP_LOCATION,
      timeoutMs: env.COURIER_HTTP_TIMEOUT_MS,
    };
  }

  private headers(token: string, contentType = "application/json"): HeadersInit {
    return { Authorization: `Token ${token}`, Accept: "application/json", "Content-Type": contentType };
  }

  async checkServiceability(input: { pincode: string; paymentMode: "PREPAID" | "COD" }): Promise<ServiceabilityResult> {
    const { baseUrl, token, timeoutMs } = this.config();
    const response = await providerFetch<{ delivery_codes?: { postal_code?: Record<string, unknown> }[] }>(
      this.code,
      `${baseUrl}/c/api/pin-codes/json/?filter_codes=${encodeURIComponent(input.pincode)}`,
      { method: "GET", headers: this.headers(token), timeoutMs, operation: "serviceability" },
    );
    const data = typeof response.data === "string" ? {} : response.data;
    const code = data.delivery_codes?.[0]?.postal_code;
    if (!code)
      return {
        serviceable: false,
        prepaidAvailable: false,
        codAvailable: false,
        pickupAvailable: false,
        remarks: "PIN code is not serviceable.",
      };
    const remarks = typeof code.remarks === "string" ? code.remarks : "";
    const serviceable = remarks === "";
    return {
      serviceable: serviceable && (input.paymentMode === "COD" ? code.cod === "Y" : code.pre_paid === "Y"),
      prepaidAvailable: serviceable && code.pre_paid === "Y",
      codAvailable: serviceable && code.cod === "Y",
      pickupAvailable: serviceable && code.pickup === "Y",
      remarks: remarks || (code.is_oda === "Y" ? "Out of delivery area (ODA) — delivery may take longer." : undefined),
    };
  }

  async createShipment(request: ShipmentBookingRequest): Promise<ShipmentBookingResult> {
    const { baseUrl, token, pickupLocation } = this.config();
    const payload = buildDelhiveryCreatePayload(request, pickupLocation);
    const response = await providerFetch<CreateResponse>(this.code, `${baseUrl}/api/cmu/create.json`, {
      method: "POST",
      headers: this.headers(token),
      body: `format=json&data=${JSON.stringify(payload)}`,
      timeoutMs: 30_000,
      operation: "create",
    });
    if (typeof response.data === "string") {
      throw new ShippingProviderError(
        "rejected",
        `Delhivery rejected the shipment: ${response.data.slice(0, 200)}`,
        this.code,
      );
    }
    const pkg = response.data.packages?.[0];
    const message = remarksText(pkg?.remarks, response.data.rmk);
    if (/duplicate/i.test(message)) throw new ShippingProviderError("duplicate", message, this.code);
    if (/partially saved/i.test(message)) throw new ShippingProviderError("uncertain", message, this.code);
    if (!response.data.success || !pkg?.waybill || pkg.status?.toLowerCase() === "fail") {
      throw new ShippingProviderError("rejected", message, this.code);
    }
    return {
      awbNumber: pkg.waybill,
      externalShipmentId: pkg.refnum ?? request.reference,
      trackingUrl: this.trackingUrl(pkg.waybill),
    };
  }

  async findShipmentByReference(reference: string): Promise<ShipmentBookingResult | null> {
    const { baseUrl, token, timeoutMs } = this.config();
    try {
      const response = await providerFetch<TrackResponse>(
        this.code,
        `${baseUrl}/api/v1/packages/json/?ref_ids=${encodeURIComponent(reference)}`,
        { method: "GET", headers: this.headers(token), timeoutMs, operation: "find-by-reference" },
      );
      const awb = typeof response.data === "string" ? undefined : response.data.ShipmentData?.[0]?.Shipment?.AWB;
      return awb ? { awbNumber: awb, externalShipmentId: reference, trackingUrl: this.trackingUrl(awb) } : null;
    } catch (error) {
      // "No such waybill or order ID found" comes back as a 4xx: treat as not found.
      if (error instanceof ShippingProviderError && error.kind === "rejected" && error.httpStatus !== 401) return null;
      throw error;
    }
  }

  async cancelShipment(input: { awbNumber: string }): Promise<{ message?: string }> {
    const { baseUrl, token, timeoutMs } = this.config();
    const response = await providerFetch<{ status?: boolean | string; remark?: string; error?: string }>(
      this.code,
      `${baseUrl}/api/p/edit`,
      {
        method: "POST",
        headers: this.headers(token),
        body: JSON.stringify({ waybill: input.awbNumber, cancellation: "true" }),
        timeoutMs,
        operation: "cancel",
      },
    );
    const data = typeof response.data === "string" ? {} : response.data;
    if (data.status === true || data.status === "true" || /cancel/i.test(data.remark ?? "")) {
      return { message: data.remark };
    }
    throw new ShippingProviderError(
      "rejected",
      (data.error ?? data.remark ?? "Delhivery could not cancel this shipment.").slice(0, 300),
      this.code,
    );
  }

  async trackShipment(input: { awbNumber: string }): Promise<TrackingResult> {
    const { baseUrl, token, timeoutMs } = this.config();
    const response = await providerFetch<TrackResponse>(
      this.code,
      `${baseUrl}/api/v1/packages/json/?waybill=${encodeURIComponent(input.awbNumber)}`,
      { method: "GET", headers: this.headers(token), timeoutMs, operation: "track" },
    );
    if (typeof response.data === "string" || !response.data.ShipmentData?.length) {
      throw new ShippingProviderError("rejected", "Delhivery has no tracking data for this AWB yet.", this.code);
    }
    const shipment = response.data.ShipmentData[0]?.Shipment ?? {};
    const events: ProviderTrackingEvent[] = [];
    for (const scan of shipment.Scans ?? []) {
      const detail = scan.ScanDetail;
      if (!detail) continue;
      const event = buildEvent(input.awbNumber, {
        type: detail.ScanType,
        status: detail.Scan,
        at: detail.StatusDateTime ?? detail.ScanDateTime,
        location: detail.ScannedLocation,
        instructions: detail.Instructions,
        nsl: detail.StatusCode,
      });
      if (event) events.push(event);
    }
    const current = shipment.Status;
    if (current) {
      const event = buildEvent(input.awbNumber, {
        type: current.StatusType,
        status: current.Status,
        at: current.StatusDateTime,
        location: current.StatusLocation,
        instructions: current.Instructions,
        nsl: current.StatusCode,
      });
      if (event && !events.some((existing) => existing.dedupeKey === event.dedupeKey)) events.push(event);
    }
    events.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
    const edd = parseDelhiveryTimestamp(shipment.ExpectedDeliveryDate ?? shipment.PromisedDeliveryDate ?? null);
    return { awbNumber: input.awbNumber, events, estimatedDeliveryDate: edd };
  }

  async generateShippingLabel(input: { awbNumber: string }): Promise<Uint8Array> {
    const { baseUrl, token } = this.config();
    const response = await providerFetch<{ packages?: Record<string, unknown>[]; packages_found?: number }>(
      this.code,
      `${baseUrl}/api/p/packing_slip?wbns=${encodeURIComponent(input.awbNumber)}&pdf=true&pdf_size=4R`,
      { method: "GET", headers: this.headers(token), timeoutMs: 90_000, operation: "label" },
    );
    const data = typeof response.data === "string" ? {} : response.data;
    if (!data.packages_found)
      throw new ShippingProviderError(
        "rejected",
        "Delhivery has no label for this AWB (not manifested yet?).",
        this.code,
      );
    const pkg = data.packages?.[0] ?? {};
    const link =
      (typeof pkg.pdf_download_link === "string" && pkg.pdf_download_link) ||
      Object.values(pkg).find(
        (value): value is string => typeof value === "string" && /^https:\/\/.+\.pdf(\?|$)/i.test(value),
      );
    if (!link) throw new ShippingProviderError("rejected", "Delhivery did not return a label PDF link.", this.code);
    const pdf = await fetch(link, { signal: AbortSignal.timeout(60_000), cache: "no-store" }).catch(() => {
      throw new ShippingProviderError("uncertain", "Could not download the Delhivery label.", this.code);
    });
    if (!pdf.ok)
      throw new ShippingProviderError(
        "uncertain",
        `Could not download the Delhivery label (HTTP ${pdf.status}).`,
        this.code,
      );
    // The link comes from the courier's response: read at most LABEL_MAX_BYTES of it.
    try {
      return await readBodyBytes(pdf, LABEL_MAX_BYTES);
    } catch {
      throw new ShippingProviderError("uncertain", "The Delhivery label could not be downloaded.", this.code);
    }
  }

  async schedulePickup(input: {
    pickupDate: string;
    pickupTime: string;
    packageCount: number;
  }): Promise<{ reference: string }> {
    const { baseUrl, token, pickupLocation, timeoutMs } = this.config();
    const response = await providerFetch<{ pickup_id?: number | string; error?: string; pickup_location?: string }>(
      this.code,
      `${baseUrl}/fm/request/new/`,
      {
        method: "POST",
        headers: this.headers(token),
        body: JSON.stringify({
          pickup_time: input.pickupTime,
          pickup_date: input.pickupDate,
          pickup_location: pickupLocation,
          expected_package_count: input.packageCount,
        }),
        timeoutMs,
        operation: "pickup",
      },
    );
    const data = typeof response.data === "string" ? {} : response.data;
    if (data.pickup_id === undefined || data.pickup_id === null) {
      throw new ShippingProviderError(
        "rejected",
        (data.error ?? data.pickup_location ?? "Delhivery did not accept the pickup request.").slice(0, 300),
        this.code,
      );
    }
    return { reference: String(data.pickup_id) };
  }

  /** Delhivery Scan Push authenticates with a static header value agreed during onboarding. */
  verifyWebhook(headers: Headers): boolean {
    const secret = getEnv().DELHIVERY_WEBHOOK_SECRET;
    const provided = headers.get(DELHIVERY_WEBHOOK_HEADER);
    return Boolean(secret && provided && safeEqual(provided, secret));
  }

  parseWebhook(rawBody: string): WebhookEnvelope[] {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return [];
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    const envelopes: WebhookEnvelope[] = [];
    for (const item of items) {
      const shipment = (item as { Shipment?: Record<string, unknown> } | null)?.Shipment as
        | {
            AWB?: string;
            ReferenceNo?: string;
            NSLCode?: string;
            Status?: {
              Status?: string;
              StatusType?: string;
              StatusDateTime?: string;
              StatusLocation?: string;
              Instructions?: string;
            };
          }
        | undefined;
      if (!shipment?.AWB || !shipment.Status) continue;
      const event = buildEvent(shipment.AWB, {
        type: shipment.Status.StatusType,
        status: shipment.Status.Status,
        at: shipment.Status.StatusDateTime,
        location: shipment.Status.StatusLocation,
        instructions: shipment.Status.Instructions,
        nsl: shipment.NSLCode,
      });
      envelopes.push({
        awbNumber: shipment.AWB,
        reference: shipment.ReferenceNo ?? null,
        events: event ? [event] : [],
      });
    }
    return envelopes;
  }
}
