import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { requireAdmin, revokeAdminSessions, secretMatches, signAdminToken } from '../auth.js';
import { HttpError } from '../http.js';
import { limiter, securityEvent } from '../security.js';

const router = Router();
// Wrong passcodes: 5 per 15 minutes from one network (its address as the Cloudflare tunnel reports
// it), and 30 per 15 minutes from everyone together, so guessing stays slow even from many addresses.
// Correct sign-ins are not counted.
const perClient = limiter({
  event: 'admin_login_locked',
  message: 'Too many wrong passcodes. Try again in {minutes}.',
  windowMs: 15 * 60 * 1000,
  limit: 5,
  failuresOnly: true,
});
const everyone = limiter({
  event: 'admin_login_rate_limited',
  message: 'Too many sign-in attempts. Try again in {minutes}.',
  windowMs: 15 * 60 * 1000,
  limit: 30,
  failuresOnly: true,
  shared: true,
});

/** POST /admin/login { passcode } -> { token }: the team's sign-in for managing stations. */
router.post('/login', perClient, everyone, (req, res) => {
  const { passcode } = z.object({ passcode: z.string().max(200) }).parse(req.body);
  if (!config.adminPasscode) throw new HttpError(503, 'Admin passcode is not set on the server (ADMIN_PASSCODE)');
  if (!secretMatches(passcode, config.adminPasscode)) {
    securityEvent(req, 'admin_login_failed');
    throw new HttpError(401, 'Incorrect passcode');
  }
  securityEvent(req, 'admin_login');
  res.json({ token: signAdminToken() });
});

/** GET /admin/me: checks that a saved admin token is still valid. */
router.get('/me', requireAdmin, (req, res) => res.json({ admin: true }));

/**
 * POST /admin/logout-all: signs out every device signed in with the passcode (e.g. a lost phone).
 * The device that asks gets a new token, so it stays signed in.
 */
router.post('/logout-all', requireAdmin, async (req, res) => {
  await revokeAdminSessions();
  securityEvent(req, 'admin_sessions_revoked');
  // A token issued in the same second as the revocation is still accepted (iat >= the revocation time).
  res.json({ token: signAdminToken() });
});

export default router;
