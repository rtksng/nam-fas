-- Storefront groundwork (docs/storefront-plan.md, section 9 step 3): the courier webhook moved to the
-- shop app, which stores its tracking updates like the Razorpay webhooks; the admin app's worker applies
-- them. Webhook events may now come from Delhivery as well.
ALTER TABLE "webhook_events" DROP CONSTRAINT webhook_events_provider_chk;
ALTER TABLE "webhook_events" ADD CONSTRAINT webhook_events_provider_chk CHECK (provider IN ('RAZORPAY', 'DELHIVERY'));
