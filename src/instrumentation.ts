/**
 * Runs once when the Next.js server starts: fail fast on invalid configuration, then, on the admin app
 * (APP_SURFACE "admin" or "all"), start the background work: the customer email sender (retries and
 * anything missed; notifications.dispatcher), the webhook processor, the Razorpay worker, the clean-ups of
 * expired customer sign-ins and of unused uploads, the website checkout's worker (order requests, unpaid
 * orders), and the listener that lets the shop app wake them at once (work-signal). The shop app
 * ("store") starts none of them: it only writes the outbox, the webhook events and the order requests,
 * and signals. Both check
 * that their database user cannot switch the database's protections off; in production the shop app
 * waits for that check and does not start unless it runs as saree_store.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getEnv } = await import("@/config/env");
    const env = getEnv();
    const { runsWorkers } = await import("@/lib/surface");
    if (runsWorkers(env.APP_SURFACE) && env.NODE_ENV === "production") {
      const { accessSettings } = await import("@/lib/security/cloudflare-access");
      if (!accessSettings()) {
        const { logger } = await import("@/lib/logger");
        logger.warn("the admin app does not check Cloudflare Access: set CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD", {
          fix: "docs/launch.md",
        });
      }
    }
    if (runsWorkers(env.APP_SURFACE)) {
      const { startEmailWorker } = await import("@/modules/notifications/notifications.dispatcher");
      startEmailWorker();
      const { startWebhookWorker } = await import("@/modules/webhooks/webhook-events.service");
      startWebhookWorker();
      const { startRazorpayWorker } = await import("@/modules/razorpay/razorpay.worker");
      startRazorpayWorker();
      const { startCustomerAuthCleanup } = await import("@/modules/customer-accounts/customer-auth-cleanup");
      startCustomerAuthCleanup();
      const { startUploadsCleanup } = await import("@/modules/uploads/uploads-cleanup");
      startUploadsCleanup();
      const { startCheckoutWorker } = await import("@/modules/checkout/checkout.worker");
      startCheckoutWorker();
      const { startWorkSignalListener } = await import("@/lib/work-signal");
      void startWorkSignalListener();
    }
    const { checkDatabaseUser, storeStartupRefusal } = await import("@/lib/database-user-check");
    if (env.NODE_ENV === "production" && env.APP_SURFACE === "store") {
      // The shop app faces the internet: without its own restricted database user it does not start.
      const refusal = storeStartupRefusal(await checkDatabaseUser());
      if (refusal) throw refusal;
    } else {
      void checkDatabaseUser();
    }
  }
}
