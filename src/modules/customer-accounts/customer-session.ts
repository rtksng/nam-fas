import "server-only";

import { db } from "@/lib/db";

import { ensureCustomerLink } from "./customer-accounts.service";
import type { CustomerPrincipal } from "./customer-accounts.types";
import { customerAuth } from "./customer-auth";

/** The longest a customer session lasts from its sign-in (security review: ASVS 3.3.2). */
const SESSION_ABSOLUTE_MAX_MS = 30 * 24 * 60 * 60_000;

/**
 * The signed-in website customer from the request's session cookie (Better Auth reads the session from
 * the database: a revoked session stops working at once), or null. On the way, an account with a
 * verified email is linked to the one customer with that email, if there is one (see
 * `ensureCustomerLink`).
 */
export async function getCurrentCustomer(headers: Headers, requestId = "customer"): Promise<CustomerPrincipal | null> {
  const session = await customerAuth().api.getSession({ headers });
  if (!session) return null;
  const { user } = session;
  // A session lives at most 30 days from its sign-in, however often it is used (it renews otherwise).
  if (Date.now() - new Date(session.session.createdAt).getTime() > SESSION_ABSOLUTE_MAX_MS) {
    await db.customerSession.deleteMany({ where: { id: session.session.id } });
    return null;
  }
  // Only an account whose email is proven is a customer (a sign-in code proves it; so does Google when it
  // says the address is verified). Until then it is treated as signed out, and linked to nothing.
  if (!user.emailVerified) return null;
  const customerId = await ensureCustomerLink(
    {
      userId: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      customerId: (user as { customerId?: string | null }).customerId ?? null,
    },
    requestId,
  );
  return {
    userId: user.id,
    customerId,
    email: user.email,
    emailVerified: user.emailVerified,
    name: user.name,
    signedInAt: new Date(session.session.createdAt).toISOString(),
  };
}
