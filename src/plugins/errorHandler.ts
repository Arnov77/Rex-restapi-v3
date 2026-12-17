import fp from 'fastify-plugin';
import { ZodError } from 'zod';
import { AppError, getPublicMessage } from '@shared/errors.js';

/**
 * Centralized error handler. Maps:
 *   - AppError       → its declared status + code
 *   - ZodError       → 400 with field issues
 *   - fastify schema → 400 with details
 *   - everything else → 500 (logged, body sanitized)
 *
 * Internal error messages go to logs only.
 * User-facing messages are sanitized and friendly.
 */
export default fp(
  async (app) => {
    app.setErrorHandler((err: any, req, reply) => {
      if (err instanceof AppError) {
        // Internal message → log only
        req.log.warn({ err, code: err.code, internalMessage: err.message }, `AppError: ${err.code}`);
        return reply.code(err.statusCode).send({
          ok: false,
          error: {
            message: getPublicMessage(err),
          },
        });
      }

      // Say which field is wrong. "Invalid parameters" alone leaves the caller
      // guessing which one, and the schema description usually carries the
      // fix ("tulis artis - judul").
      if (err instanceof ZodError) {
        const first = err.issues[0];
        const field = first?.path?.filter((p) => typeof p === 'string').join('.') ?? '';
        const reason = first?.message ?? 'invalid value';
        return reply.code(400).send({
          ok: false,
          error: {
            message: field ? `Parameter "${field}": ${reason}` : reason,
            field: field || undefined,
          },
        });
      }

      if (err.validation) {
        const first = err.validation[0];
        const at = first?.instancePath?.replace(/^\//, '') || first?.params?.missingProperty || '';
        const reason = first?.message ?? 'invalid value';
        return reply.code(400).send({
          ok: false,
          error: {
            message: at ? `Parameter "${at}": ${reason}` : reason,
            field: at || undefined,
          },
        });
      }

      const statusCode = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
      if (statusCode >= 500) {
        req.log.error({ err }, 'unhandled error');
      } else {
        req.log.warn({ err }, err.message);
      }

      return reply.code(statusCode).send({
        ok: false,
        error: {
          message: statusCode >= 500
            ? 'A server error occurred. Please try again later.'
            : 'Something went wrong. Please try again.',
        },
      });
    });

    app.setNotFoundHandler((req, reply) => {
      reply.code(404).send({
        ok: false,
        error: { message: 'Endpoint not found.' },
      });
    });
  },
  { name: 'error-handler' },
);
