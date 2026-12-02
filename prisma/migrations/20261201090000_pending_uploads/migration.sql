-- Uploaded images not yet known to be in use (POST /uploads): the admin app's hourly clean-up deletes the
-- files of uploads nobody attached within 24 hours. The shop app's user gets no rights on it (it never
-- uploads); the app's and the backup's rights come from the default privileges.

CREATE TABLE "pending_uploads" (
    "key" VARCHAR(512) NOT NULL,
    "thumbnail_key" VARCHAR(512),
    "purpose" VARCHAR(20) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pending_uploads_pkey" PRIMARY KEY ("key"),
    CONSTRAINT "pending_uploads_purpose_chk" CHECK ("purpose" IN ('product', 'category', 'logo'))
);

CREATE INDEX "pending_uploads_created_at_idx" ON "pending_uploads"("created_at");
