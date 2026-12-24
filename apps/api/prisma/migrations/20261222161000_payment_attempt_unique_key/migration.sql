-- CreateIndex
CREATE UNIQUE INDEX "payment_attempts_booking_id_idempotency_key_key" ON "payment_attempts"("booking_id", "idempotency_key");
