import type { RazorpayCheckoutConfigDto, VerifyPaymentPayload } from '../../types/payments';

export const RAZORPAY_CHECKOUT_SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';

export interface RazorpayPaymentFailedEvent {
  error: {
    code?: string;
    description?: string;
    reason?: string;
    metadata?: {
      order_id?: string;
      payment_id?: string;
    };
  };
}

export interface RazorpayCheckoutOptions {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  prefill?: {
    name?: string;
    email?: string;
  };
  theme?: {
    color?: string;
  };
  handler: (response: VerifyPaymentPayload) => void;
  modal?: {
    ondismiss?: () => void;
  };
}

export interface RazorpayInstance {
  open: () => void;
  close?: () => void;
  on: (
    event: 'payment.failed',
    handler: (response: RazorpayPaymentFailedEvent) => void,
  ) => void;
}

export type RazorpayConstructor = new (options: RazorpayCheckoutOptions) => RazorpayInstance;

declare global {
  interface Window {
    Razorpay?: RazorpayConstructor;
  }
}

let scriptLoadPromise: Promise<RazorpayConstructor> | null = null;

/**
 * Dynamically loads Razorpay Standard Checkout script exactly once.
 * Resets the cached promise on failure so a subsequent retry can re-attempt loading.
 */
export function loadRazorpayCheckoutScript(): Promise<RazorpayConstructor> {
  if (typeof window !== 'undefined' && window.Razorpay) {
    return Promise.resolve(window.Razorpay);
  }

  if (scriptLoadPromise) {
    return scriptLoadPromise;
  }

  scriptLoadPromise = new Promise<RazorpayConstructor>((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new Error('Razorpay Checkout requires a browser environment.'));
      return;
    }

    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${RAZORPAY_CHECKOUT_SCRIPT_URL}"]`,
    );
    if (existing) {
      existing.addEventListener('load', () => {
        if (window.Razorpay) {
          resolve(window.Razorpay);
        } else {
          scriptLoadPromise = null;
          reject(new Error('Razorpay Checkout script loaded without exposing window.Razorpay.'));
        }
      });
      existing.addEventListener('error', () => {
        scriptLoadPromise = null;
        reject(new Error('Failed to load Razorpay Checkout script.'));
      });
      return;
    }

    const script = document.createElement('script');
    script.src = RAZORPAY_CHECKOUT_SCRIPT_URL;
    script.async = true;

    script.onload = () => {
      if (window.Razorpay) {
        resolve(window.Razorpay);
      } else {
        scriptLoadPromise = null;
        reject(new Error('Razorpay Checkout script loaded without exposing window.Razorpay.'));
      }
    };

    script.onerror = () => {
      scriptLoadPromise = null;
      script.remove();
      reject(new Error('Failed to load Razorpay Checkout. Please check your connection and retry.'));
    };

    document.body.appendChild(script);
  });

  return scriptLoadPromise;
}

/**
 * Builds Razorpay Standard Checkout options strictly from backend-provided order values.
 * Never uses callback_url for this SPA Standard Checkout flow.
 */
export function buildRazorpayCheckoutOptions(params: {
  checkout: RazorpayCheckoutConfigDto;
  description: string;
  customer?: { name?: string; email?: string };
  onSuccess: (response: VerifyPaymentPayload) => void;
  onDismiss: () => void;
}): RazorpayCheckoutOptions {
  return {
    key: params.checkout.keyId,
    order_id: params.checkout.orderId,
    amount: params.checkout.amountMinor,
    currency: params.checkout.currencyCode,
    name: 'Stagecraft',
    description: params.description,
    ...(params.customer
      ? {
          prefill: {
            ...(params.customer.name ? { name: params.customer.name } : {}),
            ...(params.customer.email ? { email: params.customer.email } : {}),
          },
        }
      : {}),
    theme: {
      color: '#D9381E',
    },
    handler: params.onSuccess,
    modal: {
      ondismiss: params.onDismiss,
    },
  };
}
