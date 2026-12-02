-- Each COD remittance (or correction) as its own row, so a settlement paid in instalments counts each
-- instalment on its own date in "payments received". Append-only, like refunds; the app's database user
-- gets INSERT and SELECT only (scripts/db/roles.mjs APPEND_ONLY_TABLES), the shop app nothing.

CREATE TABLE "cod_remittances" (
    "id" UUID NOT NULL,
    "settlement_id" UUID NOT NULL,
    "amount" INTEGER NOT NULL,
    "remitted_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cod_remittances_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cod_remittances_amount_chk" CHECK ("amount" <> 0)
);

CREATE INDEX "cod_remittances_settlement_id_idx" ON "cod_remittances"("settlement_id");
CREATE INDEX "cod_remittances_remitted_at_idx" ON "cod_remittances"("remitted_at");

ALTER TABLE "cod_remittances" ADD CONSTRAINT "cod_remittances_settlement_id_fkey"
  FOREIGN KEY ("settlement_id") REFERENCES "cod_settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TRIGGER cod_remittances_immutable BEFORE UPDATE OR DELETE ON "cod_remittances"
  FOR EACH ROW EXECUTE FUNCTION reject_modification();

-- What was remitted so far, on the date it was recorded (as the figures counted it until now).
INSERT INTO "cod_remittances" ("id", "settlement_id", "amount", "remitted_at")
SELECT gen_random_uuid(), cs.id, cs.settled_amount, COALESCE(cs.settled_at, cs.updated_at)
FROM "cod_settlements" cs
WHERE cs.settled_amount > 0;
