-- Website customer accounts (storefront plan section 5): the tables of Better Auth under customer names,
-- apart from the admin. Each account links to at most one customer (customer_id UNIQUE): when a verified
-- email matches exactly one customer without an account, or when the person adds their name and phone.

CREATE TABLE "customer_users" (
    "id" UUID NOT NULL,
    "name" VARCHAR(200) NOT NULL DEFAULT '',
    "email" VARCHAR(254) NOT NULL,
    "email_verified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "customer_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_users_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "customer_users_email_lower_chk" CHECK ("email" = lower("email"))
);
CREATE UNIQUE INDEX "customer_users_email_key" ON "customer_users"("email");
CREATE UNIQUE INDEX "customer_users_customer_id_key" ON "customer_users"("customer_id");
ALTER TABLE "customer_users" ADD CONSTRAINT "customer_users_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "customer_sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token" VARCHAR(255) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "ip_address" VARCHAR(64),
    "user_agent" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_sessions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "customer_sessions_token_key" ON "customer_sessions"("token");
CREATE INDEX "customer_sessions_user_id_idx" ON "customer_sessions"("user_id");
CREATE INDEX "customer_sessions_expires_at_idx" ON "customer_sessions"("expires_at");
ALTER TABLE "customer_sessions" ADD CONSTRAINT "customer_sessions_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "customer_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "customer_accounts" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "account_id" TEXT NOT NULL,
    "provider_id" VARCHAR(64) NOT NULL,
    "access_token" TEXT,
    "refresh_token" TEXT,
    "id_token" TEXT,
    "access_token_expires_at" TIMESTAMPTZ(3),
    "refresh_token_expires_at" TIMESTAMPTZ(3),
    "scope" TEXT,
    "password" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_accounts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "customer_accounts_provider_id_account_id_key" ON "customer_accounts"("provider_id", "account_id");
CREATE INDEX "customer_accounts_user_id_idx" ON "customer_accounts"("user_id");
ALTER TABLE "customer_accounts" ADD CONSTRAINT "customer_accounts_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "customer_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "customer_verifications" (
    "id" UUID NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_verifications_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "customer_verifications_identifier_idx" ON "customer_verifications"("identifier");
CREATE INDEX "customer_verifications_expires_at_idx" ON "customer_verifications"("expires_at");

-- Better Auth rate limiter (database store): shared by every copy of the shop app.
CREATE TABLE "customer_rate_limits" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "last_request" BIGINT NOT NULL,

    CONSTRAINT "customer_rate_limits_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "customer_rate_limits_key_key" ON "customer_rate_limits"("key");

-- The audit log names a customer when a customer made the change (at most one actor per entry).
ALTER TABLE "audit_logs" ADD COLUMN "customer_id" UUID;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_one_actor_chk"
    CHECK ("admin_id" IS NULL OR "customer_id" IS NULL);
CREATE INDEX "audit_logs_customer_id_idx" ON "audit_logs"("customer_id");

-- Sign-in codes belong to no order, like test emails and security alerts.
ALTER TABLE "email_messages" DROP CONSTRAINT "email_messages_order_required";
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_order_required"
    CHECK (("type"::text IN ('TEST', 'SECURITY_ALERT', 'CUSTOMER_CODE')) = ("order_id" IS NULL));
