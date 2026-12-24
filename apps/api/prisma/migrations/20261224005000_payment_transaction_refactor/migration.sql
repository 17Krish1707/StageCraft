-- CreateEnum
CREATE TYPE "PaymentOrderStatus" AS ENUM ('CREATING_ORDER', 'ORDER_CREATED', 'ORDER_CREATION_UNCERTAIN', 'FAILED');

-- CreateEnum
CREATE TYPE "PaymentTransactionStatus" AS ENUM ('AUTHORIZED', 'CAPTURED', 'FAILED');

-- DropForeignKey
ALTER TABLE "refunds" DROP CONSTRAINT "refunds_payment_attempt_id_fkey";

-- DropIndex
DROP INDEX "payment_attempts_one_active_per_booking";

-- DropIndex
DROP INDEX "payment_attempts_provider_payment_id_key";

-- DropIndex
DROP INDEX "refunds_payment_attempt_id_status_idx";

-- AlterTable
ALTER TABLE "payment_attempts" DROP COLUMN "captured_at",
DROP COLUMN "provider_payment_id",
DROP COLUMN "status",
ADD COLUMN     "status" "PaymentOrderStatus" NOT NULL DEFAULT 'CREATING_ORDER';

-- AlterTable
ALTER TABLE "refunds" DROP COLUMN "payment_attempt_id",
ADD COLUMN     "payment_transaction_id" UUID NOT NULL;

-- DropEnum
DROP TYPE "PaymentStatus";

-- CreateTable
CREATE TABLE "payment_transactions" (
    "id" UUID NOT NULL,
    "payment_attempt_id" UUID NOT NULL,
    "provider_payment_id" TEXT NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "currency_code" VARCHAR(3) NOT NULL DEFAULT 'INR',
    "status" "PaymentTransactionStatus" NOT NULL,
    "failure_code" TEXT,
    "failure_description" TEXT,
    "captured_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payment_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_provider_payment_id_key" ON "payment_transactions"("provider_payment_id");

-- CreateIndex
CREATE INDEX "payment_transactions_payment_attempt_id_status_idx" ON "payment_transactions"("payment_attempt_id", "status");

-- CreateIndex
CREATE INDEX "payment_attempts_booking_id_status_idx" ON "payment_attempts"("booking_id", "status");

-- Recreate partial unique index against PaymentOrderStatus
CREATE UNIQUE INDEX "payment_attempts_one_active_per_booking"
  ON "payment_attempts" ("booking_id")
  WHERE "status" <> 'FAILED'::"PaymentOrderStatus";

-- CreateIndex
CREATE INDEX "refunds_payment_transaction_id_status_idx" ON "refunds"("payment_transaction_id", "status");

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_payment_attempt_id_fkey" FOREIGN KEY ("payment_attempt_id") REFERENCES "payment_attempts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_transaction_id_fkey" FOREIGN KEY ("payment_transaction_id") REFERENCES "payment_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CheckConstraint
ALTER TABLE "payment_transactions"
  ADD CONSTRAINT "payment_transactions_amount_positive"
  CHECK ("amount_minor" > 0);
