import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { requireAdmin, revokeAdminSessions, secretMatches, sessionInfo, signAdminToken } from '../auth.js';
import { query } from '../db.js';
import { HttpError } from '../http.js';
import { limiter, securityEvent } from '../security.js';

const router = Router();
// Wrong passcodes: 5 per 15 minutes from one network (its address as the Cloudflare tunnel reports
// it); that network is then paused. Correct sign-ins are not counted.
const perClient = limiter({
  event: 'admin_login_locked',
  message: 'Too many wrong passcodes. Try again in {minutes}.',
  windowMs: 15 * 60 * 1000,
  limit: 5,
  failuresOnly: true,
  name: 'loginLimit',
});
// Wrong passcodes from everyone together. A shared lock would let outsiders on a few networks lock the
// team out by using it up, so instead, past 30 in 15 minutes, every further wrong passcode is answered
// only after a delay and the burst is logged for the Security page; the right passcode still signs in.
const SHARED_WINDOW_MS = 15 * 60 * 1000;
const SHARED_FAILURES = 30;
const SHARED_DELAY_MS = Number(process.env.LOGIN_SHARED_DELAY_MS ?? 2000);
const recentFailures = []; // times of wrong passcodes from all networks, oldest first
function sharedFailure(now = Date.now()) {
  recentFailures.push(now);
  while (recentFailures.length && (recentFailures[0] < now - SHARED_WINDOW_MS || recentFailures.length > 5000)) {
    recentFailures.shift();
  }
  return recentFailures.length > SHARED_FAILURES;
}

/**
 * POST /admin/login { passcode } -> { token }: the team's sign-in for managing stations.
 * A wrong passcode answers 401 with `tries_left` (from this network) and, when none are left,
 * `retry_after_s`: login is paused for that network until then.
 */
router.post('/login', perClient, async (req, res) => {
  const { passcode } = z.object({ passcode: z.string().max(200) }).parse(req.body);
  if (!config.adminPasscode) throw new HttpError(503, 'Admin passcode is not set on the server (ADMIN_PASSCODE)');
  if (!secretMatches(passcode, config.adminPasscode)) {
    securityEvent(req, 'admin_login_failed');
    if (sharedFailure()) {
      securityEvent(req, 'admin_login_rate_limited', { window_min: 15 });
      await new Promise((r) => setTimeout(r, SHARED_DELAY_MS));
    }
    const info = req.loginLimit;
    const triesLeft = Math.max(0, info.limit - info.used);
    if (triesLeft > 0) return res.status(401).json({ error: 'Incorrect passcode', tries_left: triesLeft });
    const reset = info.resetTime ? new Date(info.resetTime).getTime() : Date.now() + 15 * 60 * 1000;
    const seconds = Math.max(1, Math.ceil((reset - Date.now()) / 1000));
    securityEvent(req, 'admin_login_paused', { count: info.used, retry_after_s: seconds });
    res.set('Retry-After', String(seconds));
    return res.status(401).json({ error: 'Incorrect passcode', tries_left: 0, retry_after_s: seconds });
  }
  securityEvent(req, 'admin_login');
  res.json({ token: signAdminToken() });
});

/** GET /admin/me: checks that a saved admin token is still valid, with its times. */
router.get('/me', requireAdmin, (req, res) => res.json({ admin: true, session: sessionInfo(req.adminClaims) }));

/** POST /admin/refresh -> { token }: "Stay logged in", 12 more hours, up to 7 days after the passcode was typed. */
router.post('/refresh', requireAdmin, async (req, res) => {
  if (!sessionInfo(req.adminClaims).can_extend) throw new HttpError(403, 'Log in again with the team passcode.');
  const loginAt = req.adminClaims.lat ?? req.adminClaims.iat;
  await securityEvent(req, 'admin_session_extended');
  const token = signAdminToken(loginAt);
  res.json({ token });
});

/**
 * POST /admin/logout-all: signs out every device signed in with the passcode (e.g. a lost phone).
 * The device that asks gets a new token, so it stays signed in.
 */
router.post('/logout-all', requireAdmin, async (req, res) => {
  await revokeAdminSessions();
  await securityEvent(req, 'admin_sessions_revoked');
  // A token issued in the same second as the revocation is still accepted (iat >= the revocation time).
  res.json({ token: signAdminToken(req.adminClaims.lat ?? req.adminClaims.iat) });
});

/**
 * GET /admin/security: the Security page. Events of the last 7 days (newest first, shortened addresses),
 * the networks whose login is paused right now, and this sign-in's times.
 */
router.get('/security', requireAdmin, async (req, res) => {
  const { rows: events } = await query(
    `SELECT id, at, event, kind, ip, device, detail FROM security_events
     WHERE at > now() - interval '7 days' ORDER BY at DESC, id DESC LIMIT 500`,
  );
  const { rows: paused } = await query(
    `SELECT DISTINCT ON (ip) ip, at + make_interval(secs => (detail->>'retry_after_s')::int) AS until
     FROM security_events
     WHERE event = 'admin_login_paused' AND at > now() - interval '1 hour'
     ORDER BY ip, at DESC`,
  );
  res.json({
    events,
    paused: paused.filter((p) => new Date(p.until) > new Date()),
    session: sessionInfo(req.adminClaims),
  });
});

export default router;
