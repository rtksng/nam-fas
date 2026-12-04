/**
 * Website customer accounts (client-safe constants; storefront plan section 5, security plan 3.6).
 */

/** Where Better Auth answers (the admin's Auth.js keeps /api/auth). */
export const CUSTOMER_AUTH_BASE_PATH = "/api/customer/auth";

/**
 * The client's IP as our trusted-proxy rules work it out (src/lib/security/request.ts), handed to Better
 * Auth for its rate limits and sessions. Set by our route, replacing anything a client sent.
 */
export const CUSTOMER_CLIENT_IP_HEADER = "x-saree-client-ip";

/**
 * Codes: a minute between two to the same address, ten a day to one address, fifty a day from one
 * network; sixty an hour and three hundred a day for the whole shop, of which addresses without an
 * account may use at most forty an hour and two hundred a day.
 */
export const CODE_LIMITS = {
  resendWaitSeconds: 60,
  perAddressPerDay: 10,
  /** Per network: an IPv4 address, or an IPv6 /64 (one home or phone). */
  perNetworkPerDay: 50,
  /** For the whole shop: codes share the mail account with order emails, which must keep going out. */
  allPerHour: 60,
  allPerDay: 300,
  /**
   * The share of the whole shop's codes that addresses without an account may use (each such code
   * counts in both): made-up addresses can never use up the rest, which stays for existing customers.
   */
  newAddressesPerHour: 40,
  newAddressesPerDay: 200,
} as const;

/** Saved addresses one customer may keep (each is a row anyone with an account could otherwise add). */
export const MAX_SAVED_ADDRESSES = 20;

/** The largest request the sign-in routes accept. */
export const CUSTOMER_AUTH_MAX_BODY_BYTES = 16 * 1024;
