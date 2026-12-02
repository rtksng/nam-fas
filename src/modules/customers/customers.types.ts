/**
 * Customer DTOs returned by the customers service and API (plain JSON: dates are ISO-8601 strings,
 * money is integer paise).
 */
import type { OrderStatus, PaymentMode, PaymentStatus, ShipmentStatus } from "@/generated/prisma/enums";

export type { DuplicateCustomerMatch } from "./customers.core";

/** Order statistics of one customer (over all of the customer's orders). */
export interface CustomerStatsDto {
  /** Every order placed by the customer, whatever its status. */
  orderCount: number;
  /** Orders whose current status is DELIVERED. */
  deliveredCount: number;
  /** Net amount received: Σ (amountPaid − amountRefunded), paise. */
  totalSpent: number;
  /** placedAt of the most recent order, or null without orders. */
  lastOrderAt: string | null;
}

/** Row of GET /customers. */
export interface CustomerListItemDto extends CustomerStatsDto {
  id: string;
  name: string;
  /** E.164, e.g. "+919876543210". */
  phone: string;
  email: string | null;
  createdAt: string;
}

export interface CustomerAddressDto {
  id: string;
  label: string | null;
  /** Recipient name and phone (may differ from the customer). */
  name: string;
  phone: string;
  line1: string;
  line2: string | null;
  landmark: string | null;
  city: string;
  state: string;
  pincode: string;
  country: string;
  /** Exactly one address of a customer with addresses is the default. */
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Order as listed in a customer's order history (newest first). */
export interface CustomerOrderSummaryDto {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMode: PaymentMode;
  /** Status of the active shipment, or null. */
  shipmentStatus: ShipmentStatus | null;
  grandTotal: number;
  amountPaid: number;
  amountRefunded: number;
  placedAt: string;
}

/** GET /customers/{id} (also returned by create and update). */
export interface CustomerDetailDto {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  /** When the customer deleted their website account (the record is anonymised; notes were cleared). */
  accountDeletedAt: string | null;
  /** Default address first, then the most recently updated. */
  addresses: CustomerAddressDto[];
  stats: CustomerStatsDto;
  /** The 5 most recent orders. */
  recentOrders: CustomerOrderSummaryDto[];
}

/** DELETE /customers/{id}/addresses/{addressId}. */
export interface DeletedCustomerAddressDto {
  deletedId: string;
  /** The customer's default address after the deletion (a remaining address is promoted), or null. */
  defaultAddressId: string | null;
}
