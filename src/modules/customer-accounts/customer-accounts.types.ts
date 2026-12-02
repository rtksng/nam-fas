/**
 * Website customer accounts: API shapes (client-safe).
 */

/** The signed-in website customer, as the customer routes see them. */
export interface CustomerPrincipal {
  /** The website account (customer_users.id). */
  userId: string;
  /** The shop customer the account is linked to, or null until the person adds their name and phone. */
  customerId: string | null;
  email: string;
  /** Always true for an email-code sign-in; Google's own check for a Google sign-in. */
  emailVerified: boolean;
  name: string;
  /** When this session was signed in (deleting the account needs a recent sign-in). */
  signedInAt?: string;
}

/** GET /api/customer/me. */
export interface MyProfileDto {
  name: string;
  email: string;
  emailVerified: boolean;
  /** The contact phone (not yet verified: phone codes come with an SMS or WhatsApp service). */
  phone: string | null;
  /** True once a name and phone are saved: needed for addresses and orders. */
  profileComplete: boolean;
}
