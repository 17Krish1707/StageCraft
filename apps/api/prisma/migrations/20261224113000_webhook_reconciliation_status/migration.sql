-- AlterEnum
ALTER TYPE "WebhookProcessingStatus" ADD VALUE 'REQUIRES_RECONCILIATION';

-- AlterTable
ALTER TABLE "payment_webhook_events" ADD COLUMN "processing_error" TEXT;
