/**
 * Common shipping-provider interface. Provider-specific adapters implement the operations they
 * support (see `capabilities`); the shipping service never talks to a courier API directly.
 */
import type { ShipmentStatusValue } from "../shipping.rules";

export type ProviderCode = "MANUAL" | "DELHIVERY";

export interface ProviderCapabilities {
  /** PIN-code serviceability lookups */
  serviceability: boolean;
  /** Shipment booking through the provider API (AWB assigned by the courier) */
  apiBooking: boolean;
  /** Cancellation through the provider API */
  cancellation: boolean;
  /** Pull tracking from the provider API */
  tracking: boolean;
  /** Provider-generated shipping label */
  providerLabel: boolean;
  /** Pickup scheduling through the provider API */
  pickup: boolean;
  /** Push status updates (webhooks) */
  webhooks: boolean;
}

export interface ServiceabilityResult {
  /** null = cannot be verified with this provider */
  serviceable: boolean | null;
  prepaidAvailable: boolean | null;
  codAvailable: boolean | null;
  pickupAvailable: boolean | null;
  remarks?: string;
}

export interface BookingAddress {
  name: string;
  phone: string;
  line1: string;
  line2?: string | null;
  landmark?: string | null;
  city: string;
  state: string;
  pincode: string;
  country: string;
}

export interface ShipmentBookingRequest {
  /** Our shipment id — sent as the provider order reference (idempotency / reconciliation key). */
  reference: string;
  orderNumber: string;
  orderDate: Date;
  paymentMode: "PREPAID" | "COD";
  /** Paise; 0 for prepaid */
  codAmount: number;
  /** Paise (order grand total) */
  declaredValue: number;
  consignee: BookingAddress;
  seller: { name: string; address: string; gstin?: string | null; invoiceNumber?: string | null };
  returnAddress?: BookingAddress | null;
  items: { description: string; hsnCode?: string | null; quantity: number }[];
  package: { weightGrams: number; lengthCm: number; widthCm: number; heightCm: number };
}

export interface ShipmentBookingResult {
  awbNumber: string;
  externalShipmentId?: string | null;
  trackingUrl?: string | null;
  labelUrl?: string | null;
}

/** A provider tracking event before normalization (raw status fields kept for diagnostics). */
export interface ProviderTrackingEvent {
  /** Normalized status, or null when the provider status is unknown (stored, not applied). */
  status: ShipmentStatusValue | null;
  /** Raw provider status, e.g. "UD/In Transit" */
  providerStatus: string;
  description?: string | null;
  location?: string | null;
  occurredAt: Date;
  /** Stable key: identical events from webhooks and sync collapse into one row. */
  dedupeKey: string;
}

export interface TrackingResult {
  awbNumber: string;
  events: ProviderTrackingEvent[];
  estimatedDeliveryDate?: Date | null;
}

export interface WebhookEnvelope {
  awbNumber: string;
  reference?: string | null;
  events: ProviderTrackingEvent[];
}

/**
 * Why a provider call failed:
 * - "rejected": the provider definitely refused the request (validation, non-serviceable, auth…)
 * - "duplicate": the provider already has this reference (reconcile before retrying)
 * - "uncertain": timeout / network / 5xx — the outcome is unknown
 * - "not_configured": credentials missing
 */
export type ProviderFailureKind = "rejected" | "duplicate" | "uncertain" | "not_configured";

export class ShippingProviderError extends Error {
  constructor(
    readonly kind: ProviderFailureKind,
    message: string,
    readonly provider: ProviderCode,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "ShippingProviderError";
  }
}

export interface ShippingProviderAdapter {
  readonly code: ProviderCode;
  readonly displayName: string;
  readonly capabilities: ProviderCapabilities;
  /** Whether the credentials/configuration needed for API calls are present. */
  isConfigured(): boolean;
  /** Public tracking page for an AWB, if the provider has one. */
  trackingUrl(awbNumber: string): string | null;
  checkServiceability?(input: { pincode: string; paymentMode: "PREPAID" | "COD" }): Promise<ServiceabilityResult>;
  createShipment?(request: ShipmentBookingRequest): Promise<ShipmentBookingResult>;
  /** Looks up a booking by our reference (used to reconcile uncertain bookings). */
  findShipmentByReference?(reference: string): Promise<ShipmentBookingResult | null>;
  cancelShipment?(input: { awbNumber: string }): Promise<{ message?: string }>;
  trackShipment?(input: { awbNumber: string }): Promise<TrackingResult>;
  generateShippingLabel?(input: { awbNumber: string }): Promise<Uint8Array>;
  schedulePickup?(input: {
    pickupDate: string;
    pickupTime: string;
    packageCount: number;
  }): Promise<{ reference: string }>;
  /** Authenticates an incoming webhook request (constant-time). */
  verifyWebhook?(headers: Headers): boolean;
  parseWebhook?(rawBody: string): WebhookEnvelope[];
}
