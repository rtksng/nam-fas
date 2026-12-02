import "server-only";

import type { ServiceContext } from "@/lib/api/handler";
import { db, type Tx, withTransaction } from "@/lib/db";
import { BusinessRuleError, ConflictError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit.service";
import type { CreateCustomerAddress, UpdateCustomerAddress } from "@/modules/customers/customers.schemas";
import {
  addCustomerAddress,
  deleteCustomerAddress,
  listCustomerAddresses,
  lockCustomerContacts,
  updateCustomerAddress,
} from "@/modules/customers/customers.service";
import type { CustomerAddressDto, DeletedCustomerAddressDto } from "@/modules/customers/customers.types";

import { MAX_SAVED_ADDRESSES } from "./customer-accounts.rules";
import type { UpdateMyProfile } from "./customer-accounts.schemas";
import type { CustomerPrincipal, MyProfileDto } from "./customer-accounts.types";

/**
 * Website customer accounts (storefront plan section 5): each account links to at most one row of
 * `customers`, the same customers the admin keeps for WhatsApp orders.
 *
 * - **Linking:** when an account's email is verified and exactly one customer without an account has that
 *   email, the account is linked to it, and that person's earlier orders become theirs. Checked on each
 *   request until it is linked.
 * - **Otherwise** the customer is created when the person first saves a name and phone (customers need a
 *   phone). The admin's duplicate check is not run here: the admin sees possible duplicates as usual.
 * - The phone is a contact number, not verified (phone codes come with an SMS or WhatsApp service).
 * - The customer's own changes are audited with the customer as the actor. Every function takes the
 *   customer from the session, so a foreign address id is a 404.
 */

const NO_CUSTOMER = "Add your name and phone number first.";

/** The one customer without an account whose email is `email`, or null (none, or more than one). */
async function soleUnlinkedCustomer(tx: Tx, email: string): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT c.id FROM customers c
     WHERE c.email = ${email}
       AND NOT EXISTS (SELECT 1 FROM customer_users u WHERE u.customer_id = c.id)
     LIMIT 2`;
  return rows.length === 1 ? rows[0]!.id : null;
}

/**
 * The linked customer's email follows the account's (Better Auth saves a new email only after codes to
 * the current and the new address). Called when Better Auth changes the account and with every request.
 */
export async function followAccountEmail(customerId: string, accountEmail: string): Promise<void> {
  const email = accountEmail.toLowerCase();
  await db.$executeRaw`
    UPDATE customers SET email = ${email}, updated_at = now()
     WHERE id = ${customerId}::uuid AND email IS DISTINCT FROM ${email}`;
}

/**
 * Keeps an account and its customer together (called with every customer request):
 * - linked: the customer's email follows the account's (see `followAccountEmail`);
 * - not linked, email verified: links to the one customer without an account that has this email.
 * Returns the linked customer id, or null.
 */
export async function ensureCustomerLink(
  account: { userId: string; email: string; emailVerified: boolean; customerId: string | null },
  requestId: string,
): Promise<string | null> {
  const email = account.email.toLowerCase();
  if (account.customerId) {
    await followAccountEmail(account.customerId, email);
    return account.customerId;
  }
  if (!account.emailVerified) return null;
  const linked = await withTransaction(async (tx) => {
    await lockCustomerContacts(tx, { email });
    const customerId = await soleUnlinkedCustomer(tx, email);
    if (!customerId) return null;
    const updated = await tx.customerUser.updateMany({
      where: { id: account.userId, customerId: null },
      data: { customerId },
    });
    if (updated.count === 0) return null;
    await recordAudit(
      tx,
      { adminId: null, customerId, requestId },
      {
        action: "customer.account_linked",
        entityType: "customer",
        entityId: customerId,
        summary: "Website account linked (the same verified email)",
      },
    );
    return customerId;
  });
  if (linked) return linked;
  // Another request may have linked it meanwhile.
  const current = await db.customerUser.findUnique({ where: { id: account.userId }, select: { customerId: true } });
  return current?.customerId ?? null;
}

/** GET /api/customer/me. */
export async function getMyProfile(principal: CustomerPrincipal): Promise<MyProfileDto> {
  const customer = principal.customerId
    ? await db.customer.findUnique({ where: { id: principal.customerId }, select: { name: true, phone: true } })
    : null;
  return {
    name: customer?.name ?? principal.name,
    email: principal.email,
    emailVerified: principal.emailVerified,
    phone: customer?.phone ?? null,
    profileComplete: customer !== null,
  };
}

/**
 * PATCH /api/customer/me. The first time (no customer yet) both a name and a phone are needed: the
 * customer is created and linked (or the one unlinked customer with this verified email is linked and
 * updated). Later, the name and phone change on the customer.
 */
export async function updateMyProfile(
  principal: CustomerPrincipal,
  input: UpdateMyProfile,
  ctx: ServiceContext,
): Promise<MyProfileDto> {
  const email = principal.email.toLowerCase();
  const customerId = await withTransaction(async (tx) => {
    if (principal.customerId) {
      const id = principal.customerId;
      const [current] = await tx.$queryRaw<{ name: string; phone: string }[]>`
        SELECT name, phone FROM customers WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
      if (!current) throw new ConflictError("Your account changed meanwhile. Please try again.");
      const changed: string[] = [];
      if (input.name !== undefined && input.name !== current.name) changed.push("name");
      if (input.phone !== undefined && input.phone !== current.phone) changed.push("phone");
      if (changed.length === 0) return id;
      await tx.customer.update({
        where: { id },
        data: {
          ...(input.name !== undefined && { name: input.name }),
          ...(input.phone !== undefined && { phone: input.phone }),
        },
        select: { id: true },
      });
      if (input.name !== undefined)
        await tx.customerUser.update({ where: { id: principal.userId }, data: { name: input.name } });
      await recordAudit(
        tx,
        { ...ctx, customerId: id },
        {
          action: "customer.updated",
          entityType: "customer",
          entityId: id,
          summary: `Customer changed their details on the website (${changed.join(", ")})`,
          changes: { fields: changed },
        },
      );
      return id;
    }

    const name = input.name ?? (principal.name.trim() ? principal.name.trim().slice(0, 120) : undefined);
    if (!name || !input.phone) {
      throw new ValidationError("Add your name and phone number.", [
        ...(name ? [] : [{ path: "name", message: "Name is required." }]),
        ...(input.phone ? [] : [{ path: "phone", message: "Phone number is required." }]),
      ]);
    }
    await lockCustomerContacts(tx, { phone: input.phone, email: principal.emailVerified ? email : null });
    const existing = principal.emailVerified ? await soleUnlinkedCustomer(tx, email) : null;
    let id: string;
    if (existing) {
      id = existing;
    } else {
      const created = await tx.customer.create({
        data: { name, phone: input.phone, email: principal.emailVerified ? email : null },
        select: { id: true },
      });
      id = created.id;
      await recordAudit(
        tx,
        { ...ctx, customerId: id },
        {
          action: "customer.created",
          entityType: "customer",
          entityId: id,
          summary: "Customer created from a website account",
        },
      );
    }
    const linked = await tx.customerUser.updateMany({
      where: { id: principal.userId, customerId: null },
      data: { customerId: id, name },
    });
    if (linked.count === 0) throw new ConflictError("Your account changed meanwhile. Please try again.");
    // Linked first: the database lets the shop app change only customers that have a website account.
    if (existing) {
      await tx.customer.update({ where: { id }, data: { name, phone: input.phone }, select: { id: true } });
    }
    await recordAudit(
      tx,
      { ...ctx, customerId: id },
      {
        action: "customer.account_linked",
        entityType: "customer",
        entityId: id,
        summary: existing
          ? "Website account linked (the same verified email) and details saved"
          : "Website account linked",
      },
    );
    return id;
  });
  return getMyProfile({ ...principal, customerId, ...(input.name !== undefined && { name: input.name }) });
}

function requireCustomer(principal: CustomerPrincipal): string {
  if (!principal.customerId) throw new BusinessRuleError(NO_CUSTOMER);
  return principal.customerId;
}

/** GET /api/customer/addresses (none until the profile is complete). */
export async function listMyAddresses(principal: CustomerPrincipal): Promise<CustomerAddressDto[]> {
  return principal.customerId ? listCustomerAddresses(principal.customerId) : [];
}

/**
 * POST /api/customer/addresses: the first address (or `isDefault: true`) becomes the default; at most
 * MAX_SAVED_ADDRESSES (20) per customer.
 */
export function addMyAddress(
  principal: CustomerPrincipal,
  input: CreateCustomerAddress,
  ctx: ServiceContext,
): Promise<CustomerAddressDto> {
  return addCustomerAddress(requireCustomer(principal), input, ctx, { maxAddresses: MAX_SAVED_ADDRESSES });
}

/** PATCH /api/customer/addresses/{id}: a foreign address is a 404. */
export function updateMyAddress(
  principal: CustomerPrincipal,
  addressId: string,
  input: UpdateCustomerAddress,
  ctx: ServiceContext,
): Promise<CustomerAddressDto> {
  return updateCustomerAddress(requireCustomer(principal), addressId, input, ctx);
}

/** DELETE /api/customer/addresses/{id}: a foreign address is a 404; orders keep their own copy. */
export function deleteMyAddress(
  principal: CustomerPrincipal,
  addressId: string,
  ctx: ServiceContext,
): Promise<DeletedCustomerAddressDto> {
  return deleteCustomerAddress(requireCustomer(principal), addressId, ctx);
}

// ───────────── Deleting the account (storefront step 7) ─────────────

/** Deleting the account needs a sign-in within this long (so a borrowed, still-open session cannot). */
export const DELETE_ACCOUNT_RECENT_SIGN_IN_MS = 10 * 60_000;
/** What an anonymised customer keeps (customers need a name and a valid-looking phone). */
export const DELETED_CUSTOMER = { name: "Deleted customer", phone: "+910000000000" } as const;

const OPEN_ORDER_STATUSES = ["PENDING", "AWAITING_PAYMENT", "CONFIRMED", "PACKED", "SHIPPED"] as const;

/**
 * POST /api/customer/me/delete (India's DPDP Act; security plan 3.6): the website account, its sessions
 * and sign-in methods, saved addresses and return photos are deleted, and the shop's customer record is
 * anonymised and marked (`account_deleted_at`; a database trigger then clears the admin's notes, which
 * this app can neither read nor write). Orders and invoices keep their own copy of the details, as tax
 * law requires. Refused while an order or a return request is still open, and without a sign-in in the
 * last 10 minutes.
 */
export async function deleteMyAccount(principal: CustomerPrincipal, ctx: ServiceContext): Promise<void> {
  const signedIn = principal.signedInAt ? new Date(principal.signedInAt).getTime() : 0;
  if (Date.now() - signedIn > DELETE_ACCOUNT_RECENT_SIGN_IN_MS) {
    throw new BusinessRuleError("For your safety, please sign in again, then delete your account within 10 minutes.", {
      details: { reason: "SIGN_IN_AGAIN" },
    });
  }
  const customerId = principal.customerId;
  if (customerId) {
    const [open, waiting] = await Promise.all([
      db.order.count({ where: { customerId, status: { in: [...OPEN_ORDER_STATUSES] } } }),
      db.returnRequest.count({ where: { customerId, status: "PENDING" } }),
    ]);
    if (open > 0 || waiting > 0) {
      throw new BusinessRuleError(
        "Your account can be deleted once your orders are delivered or cancelled and the shop has answered your return requests.",
        { details: { reason: "OPEN_ORDERS" } },
      );
    }
  }
  await withTransaction(async (tx) => {
    if (customerId) {
      await tx.returnRequestPhoto.deleteMany({ where: { customerId } });
      await tx.customerAddress.deleteMany({ where: { customerId } });
      await tx.customer.update({
        where: { id: customerId },
        data: { name: DELETED_CUSTOMER.name, phone: DELETED_CUSTOMER.phone, email: null, accountDeletedAt: new Date() },
        select: { id: true },
      });
      await recordAudit(
        tx,
        { ...ctx, customerId },
        {
          action: "customer.account_deleted",
          entityType: "customer",
          entityId: customerId,
          summary: "Customer deleted their website account (details anonymised, notes cleared; orders keep their copy)",
        },
      );
    }
    // Its sessions, sign-in methods and order requests go with it.
    await tx.customerUser.delete({ where: { id: principal.userId }, select: { id: true } });
  });
}
