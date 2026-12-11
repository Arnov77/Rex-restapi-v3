import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { AppError, BadRequest } from '@shared/errors.js';
import { SendLinkBody, VerifyBody } from './am.schemas.js';
import {
  authenticate,
  makeOrderId,
  rememberOrderId,
  sendLink,
  takeOrderId,
  verifyPurchase,
} from './am.service.js';

/**
 * Alight Motion premium activation, exposed over the Rex API.
 *
 * Two steps, mirroring the app's own flow:
 *  1. POST /send-link  → Firebase emails a magic link.
 *  2. POST /verify     → exchange the link for tokens, then replay the Play
 *                        receipt against verifyPurchase.
 *
 * The caller may pass `orderId` to send-link (or verify). It is the value
 * reported back by verifyPurchase; when omitted the original tool's
 * `neo-<hex>` format is generated.
 */

/** Turn upstream failures into a status the client can act on. */
function mapUpstreamError(err: unknown): AppError {
  const message = err instanceof Error ? err.message : String(err);

  if (message.includes('QUOTA_EXCEEDED')) {
    return new AppError(
      429,
      'AM_EMAIL_QUOTA',
      message,
      undefined,
      'Kuota harian email sign-in Firebase habis. Coba lagi setelah reset (~15:00 WIB).',
    );
  }
  if (message.includes('INVALID_OOB_CODE') || message.includes('EXPIRED_OOB_CODE')) {
    return new AppError(400, 'AM_INVALID_CODE', message, undefined, 'Magic link tidak valid atau sudah kedaluwarsa.');
  }
  if (message.includes('INVALID_EMAIL') || message.includes('EMAIL_NOT_FOUND')) {
    return new AppError(400, 'AM_INVALID_EMAIL', message, undefined, 'Email tidak valid atau tidak terdaftar.');
  }
  return new AppError(502, 'AM_UPSTREAM', message, undefined, 'Server Alight/Firebase menolak permintaan.');
}

const amRoutes: FastifyPluginAsyncZod = async (app) => {
  const sendLimit = app.rateLimit({
    prefix: 'am-send',
    windowSec: 60,
    max: 5,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Terlalu banyak permintaan magic link',
  });

  const verifyLimit = app.rateLimit({
    prefix: 'am-verify',
    windowSec: 60,
    max: 10,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Terlalu banyak permintaan verifikasi',
  });

  app.post(
    '/send-link',
    {
      preHandler: [sendLimit],
      schema: {
        tags: ['tools'],
        summary: 'Kirim magic link login Alight Motion (opsional: custom orderId)',
        body: SendLinkBody,
      },
    },
    async (req) => {
      const { email, orderId: customOrderId } = req.body;

      let orderId: string;
      try {
        orderId = makeOrderId(customOrderId ?? null);
      } catch (err) {
        throw BadRequest(err instanceof Error ? err.message : 'orderId tidak valid.');
      }

      try {
        await sendLink(email);
      } catch (err) {
        throw mapUpstreamError(err);
      }

      // Kept for the matching /verify call, so the caller does not have to
      // repeat the order id (but may override it there).
      rememberOrderId(email, orderId);

      return {
        success: true,
        email,
        orderId,
        message: `link dikirim ke ${email}. cek inbox / spam.`,
      };
    },
  );

  app.post(
    '/verify',
    {
      preHandler: [verifyLimit],
      schema: {
        tags: ['tools'],
        summary: 'Verifikasi magic link dan aktifkan premium Alight Motion',
        body: VerifyBody,
      },
    },
    async (req) => {
      const { email, magicLink } = req.body;

      let orderId: string;
      try {
        const pending = takeOrderId(email);
        orderId = makeOrderId(req.body.orderId ?? pending ?? null);
      } catch (err) {
        throw BadRequest(err instanceof Error ? err.message : 'orderId tidak valid.');
      }

      let auth;
      try {
        auth = await authenticate(email, magicLink);
      } catch (err) {
        throw mapUpstreamError(err);
      }

      let premium: Record<string, unknown> | null = null;
      let premiumError: string | null = null;
      let ok = false;

      try {
        premium = await verifyPurchase(auth.idToken, orderId);
        ok = true;
      } catch (err) {
        premiumError = err instanceof Error ? err.message : String(err);
      }

      return {
        success: true,
        message: ok
          ? 'verifikasi berhasil, premium aktif.'
          : 'login berhasil, aktivasi premium gagal.',
        data: {
          email,
          uid: auth.uid || null,
          orderId,
          status: ok ? 'ACTIVE' : 'INACTIVE',
          idToken: auth.idToken,
          refreshToken: auth.refreshToken,
          premium: ok ? premium : null,
          premiumError,
        },
      };
    },
  );
};

export default amRoutes;
