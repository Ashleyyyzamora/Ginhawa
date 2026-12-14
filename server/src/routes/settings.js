import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db.js';
import { requireAdmin } from '../auth.js';
import { securityEvent } from '../security.js';

// App texts the team can change from the app. Anyone may read them; only the team may edit.
const router = Router();

const aboutSchema = z.object({ text: z.string().max(2000) });

/** GET /settings/about -> { text, updated_at }; text is null until the team writes one (the app shows its default). */
router.get('/about', async (req, res) => {
  const { rows } = await query("SELECT value, updated_at FROM app_settings WHERE key = 'about_readings'");
  res.json({ text: rows[0]?.value ?? null, updated_at: rows[0]?.updated_at ?? null });
});

/** PUT /settings/about { text }  (an empty text goes back to the app's default) */
router.put('/about', requireAdmin, async (req, res) => {
  const text = aboutSchema.parse(req.body).text.trim();
  securityEvent(req, 'settings_updated', { setting: 'about_readings' });
  if (!text) {
    await query("DELETE FROM app_settings WHERE key = 'about_readings'");
    return res.json({ text: null, updated_at: null });
  }
  const { rows } = await query(
    `INSERT INTO app_settings (key, value) VALUES ('about_readings', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
     RETURNING value, updated_at`,
    [text],
  );
  res.json({ text: rows[0].value, updated_at: rows[0].updated_at });
});

export default router;
