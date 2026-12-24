import crypto from 'node:crypto';

const SHA256_HEX_LENGTH = 64;
const HEX_PATTERN = /^[0-9a-fA-F]+$/;

function constantTimeHexEqual(expectedHex: string, providedHex: string): boolean {
  if (providedHex.length !== SHA256_HEX_LENGTH || !HEX_PATTERN.test(providedHex)) {
    return false;
  }

  const expectedBuffer = Buffer.from(expectedHex, 'hex');
  const providedBuffer = Buffer.from(providedHex, 'hex');

  if (expectedBuffer.length !== providedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuffer, providedBuffer);
}

/**
 * Verifies a Razorpay Standard Checkout signature using the server-stored order ID.
 * HMAC-SHA256 input: `${serverOrderId}|${paymentId}` signed with RAZORPAY_KEY_SECRET.
 */
export function verifyRazorpayCheckoutSignature(params: {
  serverOrderId: string;
  paymentId: string;
  signature: string;
  keySecret: string;
}): boolean {
  const { serverOrderId, paymentId, signature, keySecret } = params;

  if (!serverOrderId || !paymentId || !signature || !keySecret) {
    return false;
  }

  const expectedHex = crypto
    .createHmac('sha256', keySecret)
    .update(`${serverOrderId}|${paymentId}`)
    .digest('hex');

  return constantTimeHexEqual(expectedHex, signature);
}

/**
 * Verifies a Razorpay webhook signature against the exact raw request-body bytes.
 * Never parse and re-serialize JSON before calling this helper.
 * Signed with RAZORPAY_WEBHOOK_SECRET (separate from RAZORPAY_KEY_SECRET).
 */
export function verifyRazorpayWebhookSignature(params: {
  rawBody: Buffer | string;
  signature: string;
  webhookSecret: string;
}): boolean {
  const { rawBody, signature, webhookSecret } = params;

  if (!signature || !webhookSecret) {
    return false;
  }

  const expectedHex = crypto
    .createHmac('sha256', webhookSecret)
    .update(rawBody)
    .digest('hex');

  return constantTimeHexEqual(expectedHex, signature);
}
