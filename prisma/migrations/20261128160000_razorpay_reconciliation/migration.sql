-- The daily comparison of Razorpay payments and refunds with the records of the shop (security plan 3.5,
-- P2): one row per business-local day, holding what the run recorded itself and what still differs.

-- CreateEnum
CREATE TYPE "ReconciliationStatus" AS ENUM ('RUNNING', 'MATCHED', 'DIFFERENCES', 'FAILED');

-- CreateTable
CREATE TABLE "reconciliation_runs" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(20) NOT NULL,
    "day" DATE NOT NULL,
    "status" "ReconciliationStatus" NOT NULL DEFAULT 'RUNNING',
    "payments_checked" INTEGER NOT NULL DEFAULT 0,
    "refunds_checked" INTEGER NOT NULL DEFAULT 0,
    "fixed" JSONB NOT NULL DEFAULT '[]',
    "differences" JSONB NOT NULL DEFAULT '[]',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(500),
    "claimed_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "admin_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "reconciliation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "reconciliation_runs_day_idx" ON "reconciliation_runs"("day");

-- CreateIndex
CREATE UNIQUE INDEX "reconciliation_runs_provider_day_key" ON "reconciliation_runs"("provider", "day");

-- Rules: only Razorpay so far; counts are never negative; the lists are JSON arrays; a finished run
-- says when, a matched run lists no differences and a run with differences lists at least one; a failed
-- run says why.
ALTER TABLE "reconciliation_runs"
  ADD CONSTRAINT reconciliation_runs_provider_chk CHECK (provider IN ('RAZORPAY')),
  ADD CONSTRAINT reconciliation_runs_counts_chk CHECK (payments_checked >= 0 AND refunds_checked >= 0 AND attempts >= 0),
  ADD CONSTRAINT reconciliation_runs_json_chk CHECK (
    jsonb_typeof(fixed) = 'array' AND jsonb_typeof(differences) = 'array'
  ),
  ADD CONSTRAINT reconciliation_runs_state_chk CHECK (
    (status::text IN ('MATCHED', 'DIFFERENCES')) = (finished_at IS NOT NULL)
    AND (status::text <> 'MATCHED' OR jsonb_array_length(differences) = 0)
    AND (status::text <> 'DIFFERENCES' OR jsonb_array_length(differences) > 0)
    AND (status::text <> 'FAILED' OR last_error IS NOT NULL)
  );
