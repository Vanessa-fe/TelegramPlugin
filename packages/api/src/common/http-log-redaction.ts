/**
 * pino-http logs every request and response with its headers, URL and query.
 * These carry credentials that must never reach the Fly logs:
 * - session cookies (accessToken, refreshToken, vipOAuthToken) and the fresh
 *   ones issued in Set-Cookie by /auth/login and /auth/refresh
 * - Bearer tokens (JwtAccessStrategy falls back to the Authorization header)
 * - webhook credentials: stripe-signature and x-telegram-stars-secret
 * - the Google OAuth code/state on /auth/google/callback
 * - the token of a buyer's "manage my subscription" link
 */
export const HTTP_LOG_REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["stripe-signature"]',
  'req.headers["x-telegram-stars-secret"]',
  'req.query.code',
  'req.query.state',
  'res.headers["set-cookie"]',
];

export const HTTP_LOG_REDACT_CENSOR = '[Redacted]';

// Tokens that travel in the URL path:
// - a team invite token is enough to create the invited account
//   (POST /team/invites/accept)
// - a subscriber portal token opens the buyer's Stripe customer portal
const SECRET_PATH_SEGMENT =
  /(\/team\/invites\/public\/|\/subscriber-portal\/session\/)[^/?#]+/;
const SECRET_QUERY_PARAM = /([?&](?:code|state)=)[^&#]*/g;

export function redactUrlSecrets(url: string): string {
  return url
    .replace(SECRET_PATH_SEGMENT, `$1${HTTP_LOG_REDACT_CENSOR}`)
    .replace(SECRET_QUERY_PARAM, `$1${HTTP_LOG_REDACT_CENSOR}`);
}

/** Custom pino-http `req` serializer; receives the std-serialized request. */
export function serializeLoggedRequest<T extends { url?: unknown }>(req: T): T {
  if (typeof req.url === 'string') {
    req.url = redactUrlSecrets(req.url);
  }
  return req;
}
