-- Enforce at most one active (non-FAILED) PaymentAttempt per booking.
-- FAILED attempts remain preserved for audit history while allowing legitimate retries.
CREATE UNIQUE INDEX "payment_attempts_one_active_per_booking"
  ON "payment_attempts" ("booking_id")
  WHERE "status" <> 'FAILED'::"PaymentStatus";
