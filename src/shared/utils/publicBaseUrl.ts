import { loadEnv } from '../../config/env.js';

/**
 * Public origin for links we hand back to clients (download URLs, signed
 * proxy tokens, short links).
 *
 * Never derive this from the request: `req.host` follows X-Forwarded-Host,
 * so with the default trustProxy a caller could make us return — and sign —
 * URLs pointing at their own domain. PUBLIC_BASE_URL is the configured
 * origin; the request host is only a fallback for local/dev setups where it
 * is unset.
 */
export function publicBaseUrl(req: { protocol: string; host: string }): string {
  const configured = loadEnv().PUBLIC_BASE_URL;
  return configured ? configured.replace(/\/+$/, '') : `${req.protocol}://${req.host}`;
}
