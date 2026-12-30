// Security event log: one line per event on the server's output (see it with `docker compose logs server`).
// Records sign-ins, rejected passcodes, secrets and device keys, and every change made by the team.
// It never contains a passcode, enroll secret, device key or token.
//
//   SECURITY 2026-12-14T08:15:02.113Z admin_login_failed ip=203.0.113.7
//
// The events the team needs are also kept for 30 days in the security_events table, shown on the
// app's Security page, with shortened addresses (203.0.113.x).

import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { query } from './db.js';

/** The client's address: as reported by the Cloudflare tunnel, else the connection's own address. */
export const clientIp = (req) => req.get?.('cf-connecting-ip') || req.ip || '-';

// Values can come from the request (e.g. a chip ID), so keep them short and on one line.
const clean = (value) => String(value).replace(/[^\x20-\x7e]/g, '?').replace(/\s/g, '_').slice(0, 80);

export function securityEvent(req, event, details = {}) {
  const fields = Object.entries({ ip: clientIp(req), ...details })
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}=${clean(v)}`);
  console.log(`SECURITY ${new Date().toISOString()} ${event} ${fields.join(' ')}`);
  return storeEvent(req, event, details);
}

/** An address shortened for the Security page: 203.0.113.7 -> 203.0.113.x, 2001:db8:1:2::5 -> 2001:db8:1:x. */
export function maskIp(ip) {
  const s = String(ip ?? '').replace(/^::ffff:/, '');
  const v4 = s.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/);
  if (v4) return `${v4[1]}.x`;
  if (s.includes(':')) return `${s.split(':').filter(Boolean).slice(0, 3).join(':')}:x`;
  return null;
}

/** What made the request, in words: the Android app, a browser or a station. */
export function deviceLabel(req) {
  const ua = req.get?.('user-agent') ?? '';
  if (/ESP32|arduino/i.test(ua)) return 'Station';
  if (/; wv\)|Capacitor/i.test(ua)) return 'Android app';
  if (/Mobile|Android|iPhone/i.test(ua)) return 'Phone browser';
  return ua ? 'Web browser' : null;
}

// Which events are kept for the Security page, under which filter, and how often at most per address
// (minutes; repeated refusals from one address are kept once per window so a flood cannot fill the table).
const STORED = {
  admin_login: ['signin', 0],
  admin_session_extended: ['signin', 0],
  admin_sessions_revoked: ['signin', 0],
  admin_login_failed: ['blocked', 0],
  admin_login_paused: ['blocked', 0],
  admin_login_locked: ['blocked', 5],
  admin_login_rate_limited: ['blocked', 5],
  api_rate_limited: ['blocked', 15],
  export_rate_limited: ['blocked', 15],
  live_connection_refused: ['blocked', 15],
  live_connection_flooding: ['blocked', 15],
  device_key_rejected: ['station', 10],
  device_key_missing: ['station', 10],
  ingest_locked: ['station', 15],
  ingest_rate_limited: ['station', 15],
  readings_too_old: ['station', 10],
  enroll_rejected: ['station', 5],
  enroll_locked: ['station', 15],
  enroll_rate_limited: ['station', 15],
  enroll_blocked: ['station', 10],
  station_enrolled: ['station', 0],
  station_rekeyed: ['station', 0],
  enroll_rejoin_refused: ['station', 10],
  station_rejoin_allowed: ['station', 0],
  station_updated: ['station', 0],
  station_removed: ['station', 0],
};
// Only these details are kept (never a secret, key, token or full address).
const KEPT_DETAILS = ['station', 'chip', 'count', 'retry_after_s', 'fields', 'blocked'];
const MAX_PER_HOUR = 300;
const KEEP_DAYS = 30;
const lastStored = new Map(); // event|address -> time
let hour = { start: 0, count: 0 };
let lastCleanup = 0;

function storeEvent(req, event, details) {
  const rule = STORED[event];
  if (!rule) return Promise.resolve();
  const [kind, everyMinutes] = rule;
  const now = Date.now();
  const ip = maskIp(clientIp(req));
  const key = `${event}|${ip}`;
  if (everyMinutes && now - (lastStored.get(key) ?? 0) < everyMinutes * 60000) return Promise.resolve();
  if (now - hour.start > 3600e3) hour = { start: now, count: 0 };
  if (hour.count >= MAX_PER_HOUR) return Promise.resolve();
  hour.count += 1;
  lastStored.set(key, now);
  if (lastStored.size > 5000) lastStored.clear();
  const detail = Object.fromEntries(
    KEPT_DETAILS.filter((k) => details[k] != null && details[k] !== '').map((k) => [k, typeof details[k] === 'string' ? details[k].replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 80) : details[k]]),
  );
  const cleanup = now - lastCleanup > 3600e3;
  if (cleanup) lastCleanup = now;
  return query('INSERT INTO security_events (event, kind, ip, device, detail) VALUES ($1, $2, $3, $4, $5)', [
    event, kind, ip, deviceLabel(req), detail,
  ])
    .then(() => cleanup && query(`DELETE FROM security_events WHERE at < now() - interval '${KEEP_DAYS} days'`))
    .catch((err) => console.warn(`Security event not saved: ${err.message}`));
}

/**
 * Response for express-rate-limit: log the blocked attempt and answer 429 with a readable message,
 * the seconds to wait (Retry-After header and retry_after_s) so the app can show a countdown.
 * `message` may contain {minutes}, replaced by the minutes left.
 */
export const rateLimitHandler = (event, message) => (req, res, next, options) => {
  const info = req[options.requestPropertyName ?? 'rateLimit'];
  const reset = info?.resetTime ? new Date(info.resetTime).getTime() : Date.now() + options.windowMs;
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
 * so normal use never adds up; `succeeded(req, res)` can say which answers do not count as refused.
 * Limits can be scaled with RATE_LIMIT_FACTOR (e.g. for tests).
 */
export function limiter({ event, message, windowMs, limit, failuresOnly = false, succeeded, shared = false, key, name = 'rateLimit' }) {
  const factor = Number(process.env.RATE_LIMIT_FACTOR ?? 1);
  return rateLimit({
    requestPropertyName: name,
    windowMs,
    limit: Math.max(1, Math.round(limit * factor)),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: failuresOnly,
    ...(succeeded && { requestWasSuccessful: succeeded }),
    keyGenerator: key ?? (shared ? () => 'everyone' : (req) => ipKeyGenerator(clientIp(req))),
    handler: rateLimitHandler(event, message),
  });
}
