// Security event log: one line per event on the server's output (see it with `docker compose logs server`).
// Records sign-ins, rejected passcodes, secrets and device keys, and every change made by the team.
// It never contains a passcode, enroll secret, device key or token.
//
//   SECURITY 2026-12-14T08:15:02.113Z admin_login_failed ip=203.0.113.7

/** The client's address: as reported by the Cloudflare tunnel, else the connection's own address. */
const clientIp = (req) => req.get?.('cf-connecting-ip') || req.ip || '-';

// Values can come from the request (e.g. a chip ID), so keep them short and on one line.
const clean = (value) => String(value).replace(/[^\x20-\x7e]/g, '?').replace(/\s/g, '_').slice(0, 80);

export function securityEvent(req, event, details = {}) {
  const fields = Object.entries({ ip: clientIp(req), ...details })
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}=${clean(v)}`);
  console.log(`SECURITY ${new Date().toISOString()} ${event} ${fields.join(' ')}`);
}

/** Response for express-rate-limit: log the blocked attempt, answer 429 with a readable message. */
export const rateLimitHandler = (event, message) => (req, res, next, options) => {
  securityEvent(req, event, { path: req.originalUrl });
  res.status(options.statusCode).json({ error: message });
};
