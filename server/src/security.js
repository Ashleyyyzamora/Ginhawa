// Security event log: one line per event on the server's output (see it with `docker compose logs server`).
// Records sign-ins, rejected passcodes, secrets and device keys, and every change made by the team.
// It never contains a passcode, enroll secret, device key or token.
//
//   SECURITY 2026-12-14T08:15:02.113Z admin_login_failed ip=203.0.113.7

import { rateLimit, ipKeyGenerator } from 'express-rate-limit';

/** The client's address: as reported by the Cloudflare tunnel, else the connection's own address. */
export const clientIp = (req) => req.get?.('cf-connecting-ip') || req.ip || '-';

// Values can come from the request (e.g. a chip ID), so keep them short and on one line.
const clean = (value) => String(value).replace(/[^\x20-\x7e]/g, '?').replace(/\s/g, '_').slice(0, 80);

export function securityEvent(req, event, details = {}) {
  const fields = Object.entries({ ip: clientIp(req), ...details })
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}=${clean(v)}`);
  console.log(`SECURITY ${new Date().toISOString()} ${event} ${fields.join(' ')}`);
}

/**
 * Response for express-rate-limit: log the blocked attempt and answer 429 with a readable message,
 * the seconds to wait (Retry-After header and retry_after_s) so the app can show a countdown.
 * `message` may contain {minutes}, replaced by the minutes left.
 */
export const rateLimitHandler = (event, message) => (req, res, next, options) => {
  const reset = req.rateLimit?.resetTime ? new Date(req.rateLimit.resetTime).getTime() : Date.now() + options.windowMs;
  const seconds = Math.max(1, Math.ceil((reset - Date.now()) / 1000));
  const minutes = Math.ceil(seconds / 60);
  securityEvent(req, event, { path: req.originalUrl, retry_after_s: seconds });
  res.set('Retry-After', String(seconds));
  res.status(options.statusCode).json({
    error: message.replace('{minutes}', `${minutes} minute${minutes === 1 ? '' : 's'}`),
    retry_after_s: seconds,
  });
};

/**
 * A rate limit per client (its own address, as the Cloudflare tunnel reports it), or shared by
 * everyone with `shared: true`. `failuresOnly` counts only refused requests (status 400 and above),
 * so normal use never adds up. Limits can be scaled with RATE_LIMIT_FACTOR (e.g. for tests).
 */
export function limiter({ event, message, windowMs, limit, failuresOnly = false, shared = false, key }) {
  const factor = Number(process.env.RATE_LIMIT_FACTOR ?? 1);
  return rateLimit({
    windowMs,
    limit: Math.max(1, Math.round(limit * factor)),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: failuresOnly,
    keyGenerator: key ?? (shared ? () => 'everyone' : (req) => ipKeyGenerator(clientIp(req))),
    handler: rateLimitHandler(event, message),
  });
}
