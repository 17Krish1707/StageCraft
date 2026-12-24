import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  createRazorpayClient,
  RazorpayMalformedResponseError,
  RazorpayNetworkError,
  RazorpayProviderError,
} from '../modules/payments/razorpay.client.js';
import {
  getRazorpayApiConfig,
  getRazorpayWebhookSecret,
  RazorpayConfigError,
} from '../modules/payments/razorpay.config.js';
import {
  verifyRazorpayCheckoutSignature,
  verifyRazorpayWebhookSignature,
} from '../modules/payments/razorpay.signature.js';

const TEST_KEY_ID = 'rzp_test_mockKeyId123';
const TEST_KEY_SECRET = 'mock_key_secret_not_real';
const TEST_WEBHOOK_SECRET = 'mock_webhook_secret_not_real';

function hmacSha256(secret: string, input: string | Buffer): string {
  return crypto.createHmac('sha256', secret).update(input).digest('hex');
}

describe('Razorpay Configuration Validation', () => {
  it('returns valid test configuration in development and test environments', () => {
    const config = getRazorpayApiConfig({
      NODE_ENV: 'test',
      RAZORPAY_KEY_ID: TEST_KEY_ID,
      RAZORPAY_KEY_SECRET: TEST_KEY_SECRET,
    });

    expect(config).toEqual({
      keyId: TEST_KEY_ID,
      keySecret: TEST_KEY_SECRET,
      mode: 'test',
    });
  });

  it('rejects missing or placeholder credentials without leaking secrets', () => {
    expect(() =>
      getRazorpayApiConfig({
        NODE_ENV: 'test',
        RAZORPAY_KEY_ID: '',
        RAZORPAY_KEY_SECRET: TEST_KEY_SECRET,
      }),
    ).toThrow(RazorpayConfigError);

    expect(() =>
      getRazorpayApiConfig({
        NODE_ENV: 'test',
        RAZORPAY_KEY_ID: TEST_KEY_ID,
        RAZORPAY_KEY_SECRET: 'REPLACE_WITH_SECRET',
      }),
    ).toThrow(/RAZORPAY_KEY_SECRET/);

    try {
      getRazorpayApiConfig({
        NODE_ENV: 'development',
        RAZORPAY_KEY_ID: 'invalid_prefix_123',
        RAZORPAY_KEY_SECRET: 'super_sensitive_value_xyz',
      });
      expect.fail('Expected RazorpayConfigError to be thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(RazorpayConfigError);
      expect((error as Error).message).not.toContain('super_sensitive_value_xyz');
    }
  });

  it('rejects live keys outside production', () => {
    expect(() =>
      getRazorpayApiConfig({
        NODE_ENV: 'development',
        RAZORPAY_KEY_ID: 'rzp_live_abc123',
        RAZORPAY_KEY_SECRET: TEST_KEY_SECRET,
      }),
    ).toThrow(/Live Razorpay keys/);

    const prodConfig = getRazorpayApiConfig({
      NODE_ENV: 'production',
      RAZORPAY_KEY_ID: 'rzp_live_abc123',
      RAZORPAY_KEY_SECRET: TEST_KEY_SECRET,
    });
    expect(prodConfig.mode).toBe('live');
  });

  it('validates webhook secret separately', () => {
    expect(() =>
      getRazorpayWebhookSecret({
        NODE_ENV: 'test',
        RAZORPAY_WEBHOOK_SECRET: '',
      }),
    ).toThrow(RazorpayConfigError);

    expect(
      getRazorpayWebhookSecret({
        NODE_ENV: 'test',
        RAZORPAY_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      }),
    ).toBe(TEST_WEBHOOK_SECRET);
  });
});

describe('Razorpay Signature Verification', () => {
  it('verifies valid checkout signatures using serverOrderId|paymentId', () => {
    const serverOrderId = 'order_server_123';
    const paymentId = 'pay_test_456';
    const signature = hmacSha256(TEST_KEY_SECRET, `${serverOrderId}|${paymentId}`);

    expect(
      verifyRazorpayCheckoutSignature({
        serverOrderId,
        paymentId,
        signature,
        keySecret: TEST_KEY_SECRET,
      }),
    ).toBe(true);

    // Wrong order ID (browser cannot spoof a different order ID)
    expect(
      verifyRazorpayCheckoutSignature({
        serverOrderId: 'order_different_999',
        paymentId,
        signature,
        keySecret: TEST_KEY_SECRET,
      }),
    ).toBe(false);

    // Wrong payment ID or wrong secret
    expect(
      verifyRazorpayCheckoutSignature({
        serverOrderId,
        paymentId: 'pay_other_789',
        signature,
        keySecret: TEST_KEY_SECRET,
      }),
    ).toBe(false);
    expect(
      verifyRazorpayCheckoutSignature({
        serverOrderId,
        paymentId,
        signature,
        keySecret: 'wrong_secret',
      }),
    ).toBe(false);
  });

  it('safely returns false for malformed or wrong-length checkout signatures', () => {
    const serverOrderId = 'order_server_123';
    const paymentId = 'pay_test_456';

    expect(
      verifyRazorpayCheckoutSignature({
        serverOrderId,
        paymentId,
        signature: '',
        keySecret: TEST_KEY_SECRET,
      }),
    ).toBe(false);

    expect(
      verifyRazorpayCheckoutSignature({
        serverOrderId,
        paymentId,
        signature: 'abcd',
        keySecret: TEST_KEY_SECRET,
      }),
    ).toBe(false);

    // Exact 64-character length, but contains non-hex characters ('g', 'z')
    expect(
      verifyRazorpayCheckoutSignature({
        serverOrderId,
        paymentId,
        signature: 'z'.repeat(64),
        keySecret: TEST_KEY_SECRET,
      }),
    ).toBe(false);
  });

  it('verifies webhook signatures against exact raw bytes and detects tiny tampering', () => {
    const rawBodyString = '{"event": "payment.captured", "payload":{"amount":150000}}';
    const rawBodyBuffer = Buffer.from(rawBodyString, 'utf8');
    const validSignature = hmacSha256(TEST_WEBHOOK_SECRET, rawBodyBuffer);

    expect(
      verifyRazorpayWebhookSignature({
        rawBody: rawBodyBuffer,
        signature: validSignature,
        webhookSecret: TEST_WEBHOOK_SECRET,
      }),
    ).toBe(true);

    // Using the API key secret instead of webhook secret must fail
    expect(
      verifyRazorpayWebhookSignature({
        rawBody: rawBodyBuffer,
        signature: validSignature,
        webhookSecret: TEST_KEY_SECRET,
      }),
    ).toBe(false);

    // Re-serializing parsed JSON changes whitespace -> invalidates signature
    const reserialized = Buffer.from(JSON.stringify(JSON.parse(rawBodyString)), 'utf8');
    expect(reserialized.equals(rawBodyBuffer)).toBe(false);
    expect(
      verifyRazorpayWebhookSignature({
        rawBody: reserialized,
        signature: validSignature,
        webhookSecret: TEST_WEBHOOK_SECRET,
      }),
    ).toBe(false);

    // Single character tampering invalidates signature
    const tampered = Buffer.from(rawBodyString.replace('150000', '150001'), 'utf8');
    expect(
      verifyRazorpayWebhookSignature({
        rawBody: tampered,
        signature: validSignature,
        webhookSecret: TEST_WEBHOOK_SECRET,
      }),
    ).toBe(false);

    // Malformed signature returns false safely
    expect(
      verifyRazorpayWebhookSignature({
        rawBody: rawBodyBuffer,
        signature: 'not-a-valid-hex-signature',
        webhookSecret: TEST_WEBHOOK_SECRET,
      }),
    ).toBe(false);
  });
});

describe('Razorpay Typed HTTP Client (mocked fetch)', () => {
  it('createOrder sends Basic Auth header and returns Zod-validated order', async () => {
    const mockOrder = {
      id: 'order_mock_001',
      entity: 'order',
      amount: 150000,
      amount_paid: 0,
      amount_due: 150000,
      currency: 'INR',
      receipt: 'attempt-uuid-001',
      status: 'created',
      created_at: 1735000000,
    };

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(mockOrder), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const client = createRazorpayClient({
      keyId: TEST_KEY_ID,
      keySecret: TEST_KEY_SECRET,
      fetchImpl: fetchMock,
    });

    const result = await client.createOrder({
      amountMinor: 150000,
      currencyCode: 'INR',
      receipt: 'attempt-uuid-001',
      notes: { bookingId: 'booking-123' },
    });

    expect(result).toEqual(mockOrder);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.razorpay.com/v1/orders');
    expect(init?.method).toBe('POST');

    const expectedAuth = `Basic ${Buffer.from(`${TEST_KEY_ID}:${TEST_KEY_SECRET}`).toString('base64')}`;
    expect((init?.headers as Record<string, string>).Authorization).toBe(expectedAuth);
    expect(JSON.parse(init?.body as string)).toEqual({
      amount: 150000,
      currency: 'INR',
      receipt: 'attempt-uuid-001',
      notes: { bookingId: 'booking-123' },
    });
  });

  it('fetchPayment and fetchOrdersByReceipt parse valid responses and encode path/query params', async () => {
    const mockPayment = {
      id: 'pay_mock_001',
      entity: 'payment',
      amount: 150000,
      currency: 'INR',
      status: 'captured',
      order_id: 'order_mock_001',
      created_at: 1735000010,
    };

    const mockOrder = {
      id: 'order_mock_001',
      entity: 'order',
      amount: 150000,
      currency: 'INR',
      receipt: 'rcpt/with space',
      status: 'paid',
      created_at: 1735000000,
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(mockPayment), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ entity: 'collection', count: 1, items: [mockOrder] }),
          { status: 200 },
        ),
      );

    const client = createRazorpayClient({
      keyId: TEST_KEY_ID,
      keySecret: TEST_KEY_SECRET,
      fetchImpl: fetchMock,
    });

    const payment = await client.fetchPayment('pay_mock_001');
    expect(payment).toEqual(mockPayment);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.razorpay.com/v1/payments/pay_mock_001');

    const orders = await client.fetchOrdersByReceipt('rcpt/with space');
    expect(orders).toEqual([mockOrder]);
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://api.razorpay.com/v1/orders?receipt=rcpt%2Fwith%20space',
    );
  });

  it('distinguishes definite 4xx provider failures from uncertain 5xx failures', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 'BAD_REQUEST_ERROR',
              description: 'amount must be at least 100 paise',
            },
          }),
          { status: 400 },
        ),
      )
      .mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }));

    const client = createRazorpayClient({
      keyId: TEST_KEY_ID,
      keySecret: TEST_KEY_SECRET,
      fetchImpl: fetchMock,
    });

    try {
      await client.createOrder({
        amountMinor: 10,
        currencyCode: 'INR',
        receipt: 'bad-order',
      });
      expect.fail('Expected RazorpayProviderError');
    } catch (error) {
      expect(error).toBeInstanceOf(RazorpayProviderError);
      const err = error as RazorpayProviderError;
      expect(err.statusCode).toBe(400);
      expect(err.providerCode).toBe('BAD_REQUEST_ERROR');
      expect(err.providerDescription).toBe('amount must be at least 100 paise');
      expect(err.isUncertain).toBe(false);
    }

    try {
      await client.createOrder({
        amountMinor: 150000,
        currencyCode: 'INR',
        receipt: 'server-error-order',
      });
      expect.fail('Expected RazorpayProviderError');
    } catch (error) {
      expect(error).toBeInstanceOf(RazorpayProviderError);
      const err = error as RazorpayProviderError;
      expect(err.statusCode).toBe(502);
      expect(err.providerCode).toBeNull();
      expect(err.isUncertain).toBe(true);
    }
  });

  it('treats network errors and timeouts as uncertain RazorpayNetworkError', async () => {
    const networkFetch = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    const networkClient = createRazorpayClient({
      keyId: TEST_KEY_ID,
      keySecret: TEST_KEY_SECRET,
      fetchImpl: networkFetch,
    });

    try {
      await networkClient.fetchPayment('pay_net_err');
      expect.fail('Expected RazorpayNetworkError');
    } catch (error) {
      expect(error).toBeInstanceOf(RazorpayNetworkError);
      const err = error as RazorpayNetworkError;
      expect(err.kind).toBe('NETWORK_ERROR');
      expect(err.isUncertain).toBe(true);
    }

    const slowFetch = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted.');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        }),
    );

    const timeoutClient = createRazorpayClient({
      keyId: TEST_KEY_ID,
      keySecret: TEST_KEY_SECRET,
      timeoutMs: 25,
      fetchImpl: slowFetch,
    });

    try {
      await timeoutClient.createOrder({
        amountMinor: 150000,
        currencyCode: 'INR',
        receipt: 'timeout-order',
      });
      expect.fail('Expected RazorpayNetworkError timeout');
    } catch (error) {
      expect(error).toBeInstanceOf(RazorpayNetworkError);
      const err = error as RazorpayNetworkError;
      expect(err.kind).toBe('TIMEOUT');
      expect(err.isUncertain).toBe(true);
    }
  });

  it('treats invalid JSON and schema mismatch as uncertain RazorpayMalformedResponseError', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('not-json', { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'order_1', entity: 'unexpected' }), { status: 200 }),
      );

    const client = createRazorpayClient({
      keyId: TEST_KEY_ID,
      keySecret: TEST_KEY_SECRET,
      fetchImpl: fetchMock,
    });

    await expect(client.fetchPayment('pay_bad_json')).rejects.toThrow(
      RazorpayMalformedResponseError,
    );
    await expect(client.fetchPayment('pay_bad_schema')).rejects.toThrow(
      RazorpayMalformedResponseError,
    );
  });
});
