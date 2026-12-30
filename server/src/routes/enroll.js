import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { generateDeviceKey, hashDeviceKey, secretMatches } from '../auth.js';
import { HttpError } from '../http.js';
import { query } from '../db.js';
import { loadStation, serializeDevice, uniqueName } from '../stations.js';
import { limiter, securityEvent } from '../security.js';

// Joining: 60 attempts per 15 minutes in all, and 10 refused attempts per hour from one network
// (a wrong enroll secret is refused), so the team secret cannot be guessed.
const everyone = limiter({
  event: 'enroll_rate_limited',
  message: 'Too many join attempts. Try again in {minutes}.',
  windowMs: 15 * 60 * 1000,
  limit: 60,
  shared: true,
});
const perClient = limiter({
  event: 'enroll_locked',
  message: 'Too many refused join attempts. Try again in {minutes}.',
  windowMs: 60 * 60 * 1000,
  limit: 10,
  failuresOnly: true,
  // A registered station waiting for the team to allow it to rejoin (409) asks once a minute; that is not
  // a refused secret, so it must not lock the station out before the team says yes.
  succeeded: (req, res) => res.statusCode < 400 || res.statusCode === 409,
});
// How long the team's "Allow to rejoin" lasts (routes/devices.js).
export const REJOIN_MINUTES = 30;

const enrollSchema = z.object({
  // ESP32 hardware ID (e.g. the 48-bit eFuse MAC as hex).
  chip_id: z.string().trim().regex(/^[A-Za-z0-9_-]{4,32}$/, 'letters, digits, - or _ (4-32)'),
  // Optional fixed name; otherwise the station is named from its GPS position.
  name: z.string().trim().min(1).max(100).optional(),
  landmark: z.string().trim().max(200).optional(),
});

export default function enrollRouter(realtime) {
  const router = Router();

  /**
   * POST /api/v1/enroll   Header: X-Enroll-Secret
   * A station switched on for the first time adds itself and receives its own device key.
   * A station that is already registered (e.g. after its memory was erased) gets a new key, keeping the
   * station and its history, only within REJOIN_MINUTES after the team allowed it in the station settings;
   * otherwise it is answered 409 and the request is shown to the team. So someone who copied the enrollment
   * secret from a station cannot take over another station by sending its hardware ID.
   */
  router.post('/', perClient, everyone, async (req, res) => {
    if (!config.enrollSecret) throw new HttpError(503, 'Enrollment is not set up on the server (ENROLL_SECRET)');
    if (!secretMatches(req.get('x-enroll-secret'), config.enrollSecret)) {
      securityEvent(req, 'enroll_rejected', { reason: 'wrong_secret' });
      throw new HttpError(401, 'Wrong enroll secret');
    }
    const body = enrollSchema.parse(req.body);
    const chip = body.chip_id.toUpperCase();

    const { rows: blocked } = await query('SELECT 1 FROM blocked_chips WHERE chip_id = $1', [chip]);
    if (blocked.length) {
      securityEvent(req, 'enroll_blocked', { chip });
      throw new HttpError(403, 'This device has been blocked by the Ginhawa team');
    }

    const apiKey = generateDeviceKey();
    let { rows: existing } = await query('SELECT id, name, rejoin_until FROM devices WHERE chip_id = $1', [chip]);
    if (!existing[0] && body.name) {
      // A station added before self-enrollment existed (no hardware ID yet) with the same name and
      // landmark is taken over by this device, keeping its history instead of making a duplicate.
      ({ rows: existing } = await query(
        `SELECT id, name, rejoin_until FROM devices WHERE chip_id IS NULL AND lower(name) = lower($1)
           AND lower(coalesce(landmark, '')) = lower(coalesce($2, '')) LIMIT 1`,
        [body.name, body.landmark || null],
      ));
    }
    let id;
    let created = false;
    if (existing[0]) {
      const station = existing[0];
      if (!(station.rejoin_until && new Date(station.rejoin_until) > new Date())) {
        await query('UPDATE devices SET rejoin_requested_at = now() WHERE id = $1', [station.id]);
        securityEvent(req, 'enroll_rejoin_refused', { chip, station: station.name });
        throw new HttpError(409, 'This station is already registered. In the app, open its station settings and tap '
          + '"Allow to rejoin"; the station then joins again by itself.');
      }
      id = station.id;
      // One use: the permission ends as soon as the station has its new key.
      await query(
        'UPDATE devices SET api_key_hash = $2, chip_id = $3, rejoin_until = NULL, rejoin_requested_at = NULL WHERE id = $1',
        [id, hashDeviceKey(apiKey), chip],
      );
    } else {
      const landmark = body.landmark || null;
      const name = await uniqueName(body.name ?? `New station (${chip.slice(-4)})`, landmark);
      const { rows } = await query(
        `INSERT INTO devices (chip_id, name, landmark, name_from_gps, api_key_hash)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [chip, name, landmark, !body.name, hashDeviceKey(apiKey)],
      );
      id = rows[0].id;
      created = true;
      realtime.broadcast({ type: 'device_created', deviceId: id });
    }
    const device = serializeDevice(await loadStation(id));
    securityEvent(req, created ? 'station_enrolled' : 'station_rekeyed', { chip, station: device.name });
    res.status(created ? 201 : 200).json({ device, apiKey });
  });

  return router;
}
