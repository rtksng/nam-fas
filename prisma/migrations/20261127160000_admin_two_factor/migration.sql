-- CreateEnum
CREATE TYPE "AdminLoginStepKind" AS ENUM ('SECOND_FACTOR', 'SESSION_TICKET');

-- AlterTable
ALTER TABLE "admins" ADD COLUMN     "totp_enabled_at" TIMESTAMPTZ(3),
ADD COLUMN     "totp_last_step" INTEGER,
ADD COLUMN     "totp_pending_expires_at" TIMESTAMPTZ(3),
ADD COLUMN     "totp_pending_secret" TEXT,
ADD COLUMN     "totp_secret" TEXT;

-- CreateTable
CREATE TABLE "admin_recovery_codes" (
    "id" UUID NOT NULL,
    "admin_id" UUID NOT NULL,
    "code_hash" CHAR(64) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_login_steps" (
    "id" UUID NOT NULL,
    "admin_id" UUID NOT NULL,
    "kind" "AdminLoginStepKind" NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumed_at" TIMESTAMPTZ(3),
    "method" VARCHAR(20) NOT NULL,
    "device_id" VARCHAR(32),
    "ip_address" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_login_steps_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "admin_recovery_codes_admin_id_code_hash_key" ON "admin_recovery_codes"("admin_id", "code_hash");

-- CreateIndex
CREATE UNIQUE INDEX "admin_login_steps_token_hash_key" ON "admin_login_steps"("token_hash");

-- CreateIndex
CREATE INDEX "admin_login_steps_admin_id_idx" ON "admin_login_steps"("admin_id");

-- CreateIndex
CREATE INDEX "admin_login_steps_expires_at_idx" ON "admin_login_steps"("expires_at");

-- AddForeignKey
ALTER TABLE "admin_recovery_codes" ADD CONSTRAINT "admin_recovery_codes_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "admins"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_login_steps" ADD CONSTRAINT "admin_login_steps_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "admins"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Two-step sign-in is on exactly when a secret is stored; a pending set-up always has an expiry.
ALTER TABLE "admins" ADD CONSTRAINT "admins_totp_consistent" CHECK (("totp_enabled_at" IS NULL) = ("totp_secret" IS NULL));
ALTER TABLE "admins" ADD CONSTRAINT "admins_totp_pending_consistent" CHECK (("totp_pending_secret" IS NULL) = ("totp_pending_expires_at" IS NULL));
ALTER TABLE "admins" ADD CONSTRAINT "admins_totp_last_step_nonnegative" CHECK ("totp_last_step" IS NULL OR "totp_last_step" >= 0);
ALTER TABLE "admin_login_steps" ADD CONSTRAINT "admin_login_steps_method_check" CHECK ("method" IN ('PASSWORD', 'TOTP', 'RECOVERY_CODE'));
ALTER TABLE "admin_login_steps" ADD CONSTRAINT "admin_login_steps_attempts_nonnegative" CHECK ("attempts" >= 0);
