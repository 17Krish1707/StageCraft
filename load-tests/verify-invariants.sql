-- Stagecraft M6.4B — Read-Only Post-Load-Test PostgreSQL Invariant Checks
-- Every query below MUST return 0 rows after a load or concurrency run.
-- Safe to run against local/dev PostgreSQL; contains NO mutations.

-- 1. No seat referenced by more than one CONFIRMED booking.
SELECT bi.show_seat_id, COUNT(*) AS confirmed_booking_count
FROM booking_items bi
INNER JOIN bookings b ON b.id = bi.booking_id
WHERE b.status = 'CONFIRMED'
GROUP BY bi.show_seat_id
HAVING COUNT(*) > 1;

-- 2. Every CONFIRMED booking's seats must be BOOKED and owned by that booking.
SELECT b.id AS booking_id, bi.show_seat_id, ss.status, ss.current_booking_id
FROM bookings b
INNER JOIN booking_items bi ON bi.booking_id = b.id
INNER JOIN show_seats ss ON ss.id = bi.show_seat_id
WHERE b.status = 'CONFIRMED'
  AND (ss.status <> 'BOOKED' OR ss.current_booking_id <> b.id);

-- 3. No EXPIRED or CANCELLED booking may still own an unexpired HELD seat.
SELECT b.id AS booking_id, ss.id AS show_seat_id, ss.hold_expires_at
FROM bookings b
INNER JOIN show_seats ss ON ss.current_booking_id = b.id
WHERE b.status IN ('EXPIRED', 'CANCELLED')
  AND ss.status = 'HELD'
  AND ss.hold_expires_at > NOW();

-- 4. No booking may have more than one active (non-FAILED) payment attempt.
SELECT booking_id, COUNT(*) AS active_attempt_count
FROM payment_attempts
WHERE status <> 'FAILED'
GROUP BY booking_id
HAVING COUNT(*) > 1;

-- 5. ShowSeat state consistency check (mirrors show_seats_state_consistency).
SELECT id, showtime_id, status, current_booking_id, hold_expires_at
FROM show_seats
WHERE (status = 'AVAILABLE' AND (current_booking_id IS NOT NULL OR hold_expires_at IS NOT NULL))
   OR (status = 'HELD' AND (current_booking_id IS NULL OR hold_expires_at IS NULL))
   OR (status = 'BOOKED' AND (current_booking_id IS NULL OR hold_expires_at IS NOT NULL));
