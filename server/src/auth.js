import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { query } from './db.js';
import { securityEvent } from './security.js';

// There are no user accounts. Viewing is public; the team signs in with the admin passcode
// to manage stations, and devices authenticate with their own key (or the team secret to enroll).

/** Constant-time comparison of a submitted secret with the configured one. */
export function secretMatches(given, expected) {
  if (!expected || typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

// A sign-in is tied to the current passcode: changing ADMIN_PASSCODE signs every device out.
// The passcode itself is never put in the token, only a short fingerprint of it.
const passcodeVersion = () =>
  crypto.createHash('sha256').update(`ginhawa-admin:${config.adminPasscode}`).digest('hex').slice(0, 16);

// "Sign out everywhere": tokens issued before this moment (seconds) are no longer accepted.
let sessionsAfter = 0;
export async function loadSessionPolicy() {
  const { rows } = await query("SELECT value FROM app_settings WHERE key = 'admin_sessions_after'");
  sessionsAfter = Number(rows[0]?.value ?? 0);
}
export async function revokeAdminSessions() {
  sessionsAfter = Math.floor(Date.now() / 1000);
  await query(
    `INSERT INTO app_settings (key, value) VALUES ('admin_sessions_after', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [String(sessionsAfter)],
  );
}

export const signAdminToken = () =>
  jwt.sign({ role: 'admin', pv: passcodeVersion() }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });

function adminFromRequest(req) {
  const [scheme, token] = (req.get('authorization') ?? '').split(' ');
  if (scheme !== 'Bearer' || !token) return false;
  try {
    const claims = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    return claims.role === 'admin' && claims.pv === passcodeVersion() && claims.iat >= sessionsAfter;
  } catch {
    return false;
  }
}

/** Marks the request as coming from the team (req.admin) without requiring it. */
export function optionalAdmin(req, res, next) {
  req.admin = adminFromRequest(req);
  next();
}

export function requireAdmin(req, res, next) {
  req.admin = adminFromRequest(req);
  if (!req.admin) {
    adminDenied(req);
    return res.status(401).json({ error: 'Admin sign-in required' });
  }
  next();
}

/** Logs a request for a team-only action without a valid admin sign-in. */
export function adminDenied(req) {
  const reason = req.get('authorization') ? 'invalid_or_expired_token' : 'not_signed_in';
  securityEvent(req, 'admin_access_denied', { method: req.method, path: req.originalUrl, reason });
}

export const generateDeviceKey = () => `gnh_${crypto.randomBytes(24).toString('base64url')}`;
export const hashDeviceKey = (key) => crypto.createHash('sha256').update(key).digest('hex');

/** Authenticates an IoT device by its `X-Device-Key` header. */
export async function requireDevice(req, res, next) {
  const key = req.get('x-device-key');
  if (!key) {
    securityEvent(req, 'device_key_missing', { path: req.originalUrl });
    return res.status(401).json({ error: 'Missing X-Device-Key header' });
  }
  try {
    const { rows } = await query('SELECT * FROM devices WHERE api_key_hash = $1', [hashDeviceKey(key)]);
    if (!rows[0]) {
      securityEvent(req, 'device_key_rejected', { path: req.originalUrl });
      return res.status(401).json({ error: 'Unknown device key' });
    }
    req.device = rows[0];
    next();
  } catch (err) {
    next(err);
  }
}
