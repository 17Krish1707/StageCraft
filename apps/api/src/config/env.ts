import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });

export const trustProxyHopsSchema = z
  .string()
  .optional()
  .transform((val, ctx) => {
    if (val === undefined) {
      return 0;
    }
    const trimmed = val.trim();
    if (!/^\d+$/.test(trimmed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'TRUST_PROXY_HOPS must be a non-negative integer.',
      });
      return z.NEVER;
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'TRUST_PROXY_HOPS must be a non-negative integer.',
      });
      return z.NEVER;
    }
    return parsed;
  });

export const booleanFlagSchema = z
  .string()
  .optional()
  .transform((val, ctx) => {
    if (val === undefined) return false;
    const normalized = val.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Boolean environment flag must be "true" or "false".',
    });
    return z.NEVER;
  });

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_PORT: z.coerce.number().int().positive().default(4000),
    TRUST_PROXY_HOPS: trustProxyHopsSchema,
    SERVE_STATIC_WEB: booleanFlagSchema,
    ENABLE_EMBEDDED_WORKERS: booleanFlagSchema,
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    CORS_ORIGIN: z.string().default('http://localhost:5173'),
    JWT_ACCESS_SECRET: z
      .string()
      .min(32, 'JWT_ACCESS_SECRET must be at least 32 characters long')
      .refine(
        (val) => !val.startsWith('REPLACE_WITH_'),
        'JWT_ACCESS_SECRET must be replaced with a real random secret, not the placeholder',
      ),
    JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().max(90).default(7),
    // Optional at startup so non-payment routes/tests work without Razorpay credentials.
    // Validated lazily when payment functionality actually runs.
    RAZORPAY_KEY_ID: z.string().trim().optional(),
    RAZORPAY_KEY_SECRET: z.string().trim().optional(),
    RAZORPAY_WEBHOOK_SECRET: z.string().trim().optional(),
    // Optional in development/test (falls back to Socket.IO local adapter & in-memory rate limits).
    // Strictly required in production (validated in superRefine below).
    REDIS_URL: z
      .string()
      .trim()
      .optional()
      .transform((val) => (val && val.length > 0 ? val : undefined)),
    // Rate limiting policies (M4 Step 4A3 — positive integers with sensible defaults).
    RATE_LIMIT_AUTH_MAX: z.coerce.number().int().positive().default(10),
    RATE_LIMIT_AUTH_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
    RATE_LIMIT_HOLD_IP_MAX: z.coerce.number().int().positive().default(30),
    RATE_LIMIT_HOLD_IP_WINDOW_MS: z.coerce.number().int().positive().default(60 * 1000),
    RATE_LIMIT_HOLD_USER_MAX: z.coerce.number().int().positive().default(10),
    RATE_LIMIT_HOLD_USER_WINDOW_MS: z.coerce.number().int().positive().default(60 * 1000),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production') {
      if (!data.REDIS_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['REDIS_URL'],
          message: 'REDIS_URL is required when NODE_ENV is production.',
        });
        return;
      }
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(data.REDIS_URL);
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['REDIS_URL'],
          message: 'REDIS_URL must be a valid redis:// or rediss:// URL.',
        });
        return;
      }
      if (parsedUrl.protocol !== 'redis:' && parsedUrl.protocol !== 'rediss:') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['REDIS_URL'],
          message: 'REDIS_URL must use the redis:// or rediss:// protocol.',
        });
      }
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
