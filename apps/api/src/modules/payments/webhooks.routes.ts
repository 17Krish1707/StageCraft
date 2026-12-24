import express, { Router } from 'express';
import { handleRazorpayWebhook } from './razorpay-webhook.service.js';

export const webhooksRouter = Router();

/**
 * Mounted BEFORE global express.json() so signature verification receives
 * the exact untouched raw request-body bytes.
 */
webhooksRouter.post(
  '/razorpay',
  express.raw({ type: 'application/json', limit: '256kb' }),
  async (req, res, next) => {
    try {
      if (!Buffer.isBuffer(req.body)) {
        res.status(400).json({
          error: 'INVALID_WEBHOOK_PAYLOAD',
          message: 'Expected a raw JSON webhook body.',
        });
        return;
      }

      const result = await handleRazorpayWebhook({
        rawBody: req.body,
        signatureHeader: req.header('x-razorpay-signature'),
        eventIdHeader: req.header('x-razorpay-event-id'),
      });

      res.status(result.status).json(result.body);
    } catch (error) {
      next(error);
    }
  },
);
