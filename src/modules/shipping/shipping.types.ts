/**
 * Shipping DTOs returned by the API (JSON-friendly; dates serialize to ISO strings).
 */
import type {
  CodSettlementStatus,
  PaymentMode,
  ShipmentEventSource,
  ShipmentStatus,
  ShippingProvider,
} from "@/generated/prisma/enums";

import type { ProviderCapabilities } from "./providers/types";

export interface ShipmentEventDto {
  id: string;
  status: ShipmentStatus;
  providerStatus: string | null;
  description: string | null;
  location: string | null;
  occurredAt: Date;
  source: ShipmentEventSource;
  applied: boolean;
  createdAt: Date;
}

export interface CodSettlementSummaryDto {
  id: string;
  codAmount: number;
  collectedAmount: number;
  collectedAt: Date;
  settledAmount: number;
  deductionAmount: number;
  pendingAmount: number;
  status: CodSettlementStatus;
  settlementReference: string | null;
  settledAt: Date | null;
  notes: string | null;
}

export interface ShipmentDto {
  id: string;
  orderId: string;
  orderNumber: string;
  provider: ShippingProvider;
  courierName: string;
  isActive: boolean;
  externalShipmentId: string | null;
  awbNumber: string | null;
  trackingUrl: string | null;
  hasLabel: boolean;
  paymentMode: PaymentMode;
  codAmount: number;
  packageWeightGrams: number;
  packageLengthCm: number;
  packageWidthCm: number;
  packageHeightCm: number;
  shippingChargeToCustomer: number;
  actualCourierCost: number | null;
  rtoCharges: number | null;
  status: ShipmentStatus;
  bookingUncertain: boolean;
  lastError: string | null;
  pickupScheduledFor: Date | null;
  pickupReference: string | null;
  shippedAt: Date | null;
  estimatedDeliveryDate: string | null;
  deliveredAt: Date | null;
  deliveryNotes: string | null;
  deliveryAttempts: number;
  lastFailureReason: string | null;
  rtoReason: string | null;
  rtoInitiatedAt: Date | null;
  rtoDeliveredAt: Date | null;
  cancelledAt: Date | null;
  cancellationReason: string | null;
  lastEventAt: Date | null;
  lastSyncedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  /** Actions available in the current state (drives the UI). */
  actions: {
    canCancel: boolean;
    canEdit: boolean;
    canRecordEvent: boolean;
    canSync: boolean;
    canReconcile: boolean;
    canSchedulePickup: boolean;
    canDownloadLabel: boolean;
  };
  events: ShipmentEventDto[];
  codSettlement: CodSettlementSummaryDto | null;
}

export interface ShippingProviderDto {
  code: ShippingProvider;
  name: string;
  configured: boolean;
  capabilities: ProviderCapabilities;
}

export interface ApplyEventsResult {
  received: number;
  duplicates: number;
  applied: number;
  statusBefore: ShipmentStatus;
  statusAfter: ShipmentStatus;
}
