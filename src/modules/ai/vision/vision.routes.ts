import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { AppError } from '@shared/errors.js';
import { visionService } from './vision.service.js';
import { VisionQuery } from './vision.schemas.js';

/**
 * Vision: describe an image, read its text, or answer a question about it.
 *
 * Two ways in, chosen by content-type:
 *   - multipart with a `file` field  → upload
 *   - ?image=<url|data-uri|base64>   → link or inline
 */

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const visionRoutes: FastifyPluginAsyncZod = async (app) => {
  const quota = app.quota({ message: 'Daily vision quota exceeded' });
  const limit = app.rateLimit({
    prefix: 'vision',
    windowSec: 60,
    max: 10,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many vision requests',
  });

  app.post(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['ai'],
        summary: 'Describe an image, read its text, or ask a question about it.',
        description:
          'Kirim gambar lewat upload (field `file`) atau parameter `image` (URL / data URI / base64). ' +
          'Pakai `mode=describe|ocr|both`, atau `prompt` untuk pertanyaan bebas.',
        querystring: VisionQuery,
      },
    },
    async (req) => {
      const contentType = req.headers['content-type'] ?? '';
      const isMultipart = contentType.includes('multipart/form-data');

      if (!isMultipart) {
        if (!req.query.image) {
          throw new AppError(
            400,
            'VISION_NO_IMAGE',
            'image is required when not uploading a file',
            undefined,
            'Kirim gambar: upload file, atau isi parameter `image` dengan URL/base64.',
          );
        }
        const result = await visionService.analyse(req.query, req.query.image);
        return { ok: true as const, data: result };
      }

      const upload = await req.file({ limits: { fileSize: MAX_IMAGE_BYTES } });
      if (!upload) {
        // The dashboard sends an empty multipart part when only `image` is
        // filled, so fall back before complaining.
        if (req.query.image) {
          const result = await visionService.analyse(req.query, req.query.image);
          return { ok: true as const, data: result };
        }
        throw new AppError(
          400,
          'VISION_NO_IMAGE',
          'No file found in multipart body. Field name must be `file`.',
          undefined,
          'Tidak ada gambar yang dikirim. Upload file atau isi parameter `image`.',
        );
      }

      const mime = upload.mimetype;
      if (!ALLOWED.has(mime)) {
        throw new AppError(
          400,
          'VISION_BAD_TYPE',
          `Unsupported image type: ${mime}. Allowed: ${[...ALLOWED].join(', ')}`,
          undefined,
          `Format ${mime} tidak didukung. Pakai JPG, PNG, WebP, atau GIF.`,
        );
      }

      const buffer = await upload.toBuffer();
      if (!buffer.length) {
        throw new AppError(400, 'VISION_EMPTY_FILE', 'Empty file', undefined, 'File gambar kosong.');
      }

      // Inline as a data URI: the router cannot reach our uploads otherwise.
      const dataUri = `data:${mime};base64,${buffer.toString('base64')}`;
      const result = await visionService.analyse(req.query, dataUri);
      return { ok: true as const, data: result };
    },
  );
};

export default visionRoutes;
