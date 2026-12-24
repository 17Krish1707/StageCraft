import { z } from 'zod';
import { getRazorpayApiConfig } from './razorpay.config.js';

const RAZORPAY_API_BASE_URL = 'https://api.razorpay.com/v1';
const DEFAULT_TIMEOUT_MS = 10_000;

export const razorpayOrderSchema = z.object({
  id: z.string().min(1),
  entity: z.literal('order'),
  amount: z.number().int().nonnegative(),
  amount_paid: z.number().int().nonnegative().optional(),
  amount_due: z.number().int().nonnegative().optional(),
  currency: z.string().min(3).max(3),
  receipt: z.string().nullable().optional(),
  status: z.enum(['created', 'attempted', 'paid']),
  created_at: z.number().int().nonnegative(),
});

export const razorpayPaymentSchema = z.object({
  id: z.string().min(1),
  entity: z.literal('payment'),
  amount: z.number().int().nonnegative(),
  currency: z.string().min(3).max(3),
  status: z.enum(['created', 'authorized', 'captured', 'refunded', 'failed']),
  captured: z.boolean().optional(),
  order_id: z.string().nullable(),
  error_code: z.string().nullable().optional(),
  error_description: z.string().nullable().optional(),
  created_at: z.number().int().nonnegative(),
});

const razorpayOrderCollectionSchema = z.object({
  entity: z.literal('collection'),
  count: z.number().int().nonnegative(),
  items: z.array(razorpayOrderSchema),
});

export const razorpayRefundSchema = z.object({
  id: z.string().min(1),
  entity: z.literal('refund'),
  amount: z.number().int().positive(),
  currency: z.string().min(3).max(3),
  payment_id: z.string().min(1),
  receipt: z.string().nullable().optional(),
  notes: z.record(z.string(), z.unknown()).nullable().optional(),
  status: z.enum(['pending', 'processed', 'failed']),
  created_at: z.number().int().nonnegative(),
});

const razorpayRefundCollectionSchema = z.object({
  entity: z.literal('collection'),
  count: z.number().int().nonnegative(),
  items: z.array(razorpayRefundSchema),
});

const razorpayErrorBodySchema = z.object({
  error: z.object({
    code: z.string().optional(),
    description: z.string().optional(),
  }),
});

export type RazorpayOrder = z.infer<typeof razorpayOrderSchema>;
export type RazorpayPayment = z.infer<typeof razorpayPaymentSchema>;
export type RazorpayRefund = z.infer<typeof razorpayRefundSchema>;

export interface CreateRazorpayOrderInput {
  amountMinor: number;
  currencyCode: string;
  receipt: string;
  notes?: Record<string, string>;
}

export interface CreateRazorpayRefundInput {
  paymentId: string;
  amountMinor: number;
  receipt?: string;
  notes?: Record<string, string>;
  /**
   * Documented Razorpay header: X-Refund-Idempotency
   * (must be >= 10 chars, alphanumeric / hyphen / underscore).
   */
  idempotencyKey?: string;
}

/**
 * Provider returned a non-2xx HTTP status.
 * 4xx (except 408/429) indicates a definite rejection; 5xx/408/429 are uncertain.
 */
export class RazorpayProviderError extends Error {
  public readonly kind = 'PROVIDER_ERROR' as const;
  public readonly statusCode: number;
  public readonly providerCode: string | null;
  public readonly providerDescription: string | null;
  public readonly isUncertain: boolean;

  constructor(params: {
    statusCode: number;
    providerCode?: string | null;
    providerDescription?: string | null;
  }) {
    const codeLabel = params.providerCode ? ` (${params.providerCode})` : '';
    super(`Razorpay API error ${params.statusCode}${codeLabel}.`);
    this.name = 'RazorpayProviderError';
    this.statusCode = params.statusCode;
    this.providerCode = params.providerCode ?? null;
    this.providerDescription = params.providerDescription ?? null;
    this.isUncertain =
      params.statusCode >= 500 || params.statusCode === 408 || params.statusCode === 429;
  }
}

/**
 * Network failure or request timeout. Outcome is always uncertain because
 * the provider may have received and processed the request before the failure.
 */
export class RazorpayNetworkError extends Error {
  public readonly kind: 'NETWORK_ERROR' | 'TIMEOUT';
  public readonly isUncertain = true as const;

  constructor(kind: 'NETWORK_ERROR' | 'TIMEOUT', message: string) {
    super(message);
    this.name = 'RazorpayNetworkError';
    this.kind = kind;
  }
}

/**
 * Provider returned 2xx, but the body was invalid JSON or failed schema validation.
 * Outcome is uncertain and should be reconciled rather than blindly retried.
 */
export class RazorpayMalformedResponseError extends Error {
  public readonly kind = 'MALFORMED_RESPONSE' as const;
  public readonly isUncertain = true as const;

  constructor(message: string) {
    super(message);
    this.name = 'RazorpayMalformedResponseError';
  }
}

export interface RazorpayClientOptions {
  keyId: string;
  keySecret: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface RazorpayClient {
  createOrder(input: CreateRazorpayOrderInput): Promise<RazorpayOrder>;
  fetchPayment(paymentId: string): Promise<RazorpayPayment>;
  fetchOrdersByReceipt(receipt: string): Promise<RazorpayOrder[]>;
  createRefund(input: CreateRazorpayRefundInput): Promise<RazorpayRefund>;
  fetchRefundsForPayment(paymentId: string): Promise<RazorpayRefund[]>;
}

/**
 * Minimal typed Razorpay REST client using Node.js native fetch.
 * Independent of Express routes and Prisma transactions.
 */
export function createRazorpayClient(options: RazorpayClientOptions): RazorpayClient {
  const baseUrl = (options.baseUrl ?? RAZORPAY_API_BASE_URL).replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  const authHeader = `Basic ${Buffer.from(`${options.keyId}:${options.keySecret}`).toString('base64')}`;

  async function requestJson<T>(
    path: string,
    init: {
      method: 'GET' | 'POST';
      body?: Record<string, unknown>;
      headers?: Record<string, string>;
    },
    schema: z.ZodType<T>,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      response = await fetchFn(`${baseUrl}${path}`, {
        method: init.method,
        headers: {
          Authorization: authHeader,
          Accept: 'application/json',
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          ...(init.headers ?? {}),
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new RazorpayNetworkError(
          'TIMEOUT',
          `Razorpay request timed out after ${timeoutMs}ms.`,
        );
      }
      throw new RazorpayNetworkError(
        'NETWORK_ERROR',
        'Failed to communicate with Razorpay.',
      );
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      let providerCode: string | null = null;
      let providerDescription: string | null = null;
      try {
        const rawError = await response.json();
        const parsedError = razorpayErrorBodySchema.safeParse(rawError);
        if (parsedError.success) {
          providerCode = parsedError.data.error.code ?? null;
          providerDescription = parsedError.data.error.description ?? null;
        }
      } catch {
        // Non-JSON error body is allowed; status code alone is preserved.
      }

      throw new RazorpayProviderError({
        statusCode: response.status,
        providerCode,
        providerDescription,
      });
    }

    let rawBody: unknown;
    try {
      rawBody = await response.json();
    } catch {
      throw new RazorpayMalformedResponseError(
        'Razorpay returned an unreadable JSON response.',
      );
    }

    const parsed = schema.safeParse(rawBody);
    if (!parsed.success) {
      throw new RazorpayMalformedResponseError(
        'Razorpay response did not match the expected schema.',
      );
    }

    return parsed.data;
  }

  return {
    async createOrder(input: CreateRazorpayOrderInput): Promise<RazorpayOrder> {
      return requestJson(
        '/orders',
        {
          method: 'POST',
          body: {
            amount: input.amountMinor,
            currency: input.currencyCode,
            receipt: input.receipt,
            ...(input.notes ? { notes: input.notes } : {}),
          },
        },
        razorpayOrderSchema,
      );
    },

    async fetchPayment(paymentId: string): Promise<RazorpayPayment> {
      return requestJson(
        `/payments/${encodeURIComponent(paymentId)}`,
        { method: 'GET' },
        razorpayPaymentSchema,
      );
    },

    async fetchOrdersByReceipt(receipt: string): Promise<RazorpayOrder[]> {
      const collection = await requestJson(
        `/orders?receipt=${encodeURIComponent(receipt)}`,
        { method: 'GET' },
        razorpayOrderCollectionSchema,
      );
      return collection.items;
    },

    async createRefund(input: CreateRazorpayRefundInput): Promise<RazorpayRefund> {
      const headers: Record<string, string> = {};
      if (input.idempotencyKey) {
        headers['X-Refund-Idempotency'] = input.idempotencyKey;
      }

      return requestJson(
        `/payments/${encodeURIComponent(input.paymentId)}/refund`,
        {
          method: 'POST',
          headers,
          body: {
            amount: input.amountMinor,
            ...(input.receipt ? { receipt: input.receipt } : {}),
            ...(input.notes ? { notes: input.notes } : {}),
          },
        },
        razorpayRefundSchema,
      );
    },

    async fetchRefundsForPayment(paymentId: string): Promise<RazorpayRefund[]> {
      const collection = await requestJson(
        `/payments/${encodeURIComponent(paymentId)}/refunds`,
        { method: 'GET' },
        razorpayRefundCollectionSchema,
      );
      return collection.items;
    },
  };
}

export function createRazorpayClientFromEnv(): RazorpayClient {
  const { keyId, keySecret } = getRazorpayApiConfig();
  return createRazorpayClient({ keyId, keySecret });
}
