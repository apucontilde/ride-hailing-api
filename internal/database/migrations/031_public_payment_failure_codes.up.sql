-- 031_public_payment_failure_codes.up.sql
--
-- Fixed public payment-failure code set (api_plans/02_[payments]_
-- payment_security_correctness.md #32). Raw provider codes/text must never be
-- persisted in the public ride field or an attempt's public failure_code;
-- raw details stay in payment_attempts.failure_detail (server-only audit).

UPDATE rides
SET payment_failure_reason = 'payment_failed'
WHERE payment_failure_reason <> ''
  AND payment_failure_reason NOT IN (
      'card_declined', 'expired_card', 'insufficient_funds',
      'processing_error', 'payment_failed'
  );

ALTER TABLE rides
    ADD CONSTRAINT rides_payment_failure_reason_public_check
    CHECK (payment_failure_reason IN (
        '', 'card_declined', 'expired_card', 'insufficient_funds',
        'processing_error', 'payment_failed'
    ));

UPDATE payment_attempts
SET failure_code = 'payment_failed'
WHERE failure_code <> ''
  AND failure_code NOT IN (
      'card_declined', 'expired_card', 'insufficient_funds',
      'processing_error', 'payment_failed'
  );

ALTER TABLE payment_attempts
    ADD CONSTRAINT payment_attempts_failure_code_public_check
    CHECK (failure_code IN (
        '', 'card_declined', 'expired_card', 'insufficient_funds',
        'processing_error', 'payment_failed'
    ));
