-- AlterTable
ALTER TABLE "refunds"
  ADD COLUMN "attempt_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "next_retry_at" TIMESTAMPTZ(6);

-- CreateIndex
CREATE INDEX "refunds_status_next_retry_at_updated_at_idx"
  ON "refunds"("status", "next_retry_at", "updated_at");
