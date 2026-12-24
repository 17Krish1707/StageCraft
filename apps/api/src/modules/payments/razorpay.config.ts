import { env } from '../../config/env.js';

export interface RazorpayEnvSource {
  NODE_ENV: 'development' | 'test' | 'production';
  RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;
}

export interface RazorpayApiConfig {
  keyId: string;
  keySecret: string;
  mode: 'test' | 'live';
}

export class RazorpayConfigError extends Error {
  public readonly code = 'PAYMENT_CONFIG_ERROR';

  constructor(message: string) {
    super(message);
    this.name = 'RazorpayConfigError';
  }
}

function isMissingOrPlaceholder(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  return trimmed.length === 0 || trimmed.startsWith('REPLACE_WITH_');
}

/**
 * Lazily validates Razorpay API credentials only when payment operations need them.
 * Never includes secret values in thrown errors.
 */
export function getRazorpayApiConfig(source: RazorpayEnvSource = env): RazorpayApiConfig {
  if (isMissingOrPlaceholder(source.RAZORPAY_KEY_ID)) {
    throw new RazorpayConfigError('RAZORPAY_KEY_ID is not configured.');
  }

  if (isMissingOrPlaceholder(source.RAZORPAY_KEY_SECRET)) {
    throw new RazorpayConfigError('RAZORPAY_KEY_SECRET is not configured.');
  }

  const keyId = source.RAZORPAY_KEY_ID!.trim();
  const keySecret = source.RAZORPAY_KEY_SECRET!.trim();

  let mode: 'test' | 'live';
  if (keyId.startsWith('rzp_test_')) {
    mode = 'test';
  } else if (keyId.startsWith('rzp_live_')) {
    mode = 'live';
  } else {
    throw new RazorpayConfigError(
      'RAZORPAY_KEY_ID must start with "rzp_test_" or "rzp_live_".',
    );
  }

  if (mode === 'live' && source.NODE_ENV !== 'production') {
    throw new RazorpayConfigError(
      'Live Razorpay keys (rzp_live_*) are not allowed outside production.',
    );
  }

  return { keyId, keySecret, mode };
}

/**
 * Lazily validates the separate Razorpay webhook signing secret.
 * Never includes the secret value in thrown errors.
 */
export function getRazorpayWebhookSecret(source: RazorpayEnvSource = env): string {
  if (isMissingOrPlaceholder(source.RAZORPAY_WEBHOOK_SECRET)) {
    throw new RazorpayConfigError('RAZORPAY_WEBHOOK_SECRET is not configured.');
  }

  return source.RAZORPAY_WEBHOOK_SECRET!.trim();
}
