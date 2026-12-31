import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { config } from './config.js';
import { query } from './db.js';
import adminRoutes from './routes/admin.js';
import enrollRouter from './routes/enroll.js';
import devicesRouter from './routes/devices.js';
import alertRoutes from './routes/alerts.js';
import ingestRouter from './routes/ingest.js';
import settingsRoutes from './routes/settings.js';
import { errorHandler, notFound } from './http.js';
import { limiter } from './security.js';

// Viewing is public, so the API is open to anyone; one network may make 900 requests per 5 minutes
// (3 a second on average), far above what the app needs. Stations have their own limits (ingest, enroll).
const viewing = limiter({
  event: 'api_rate_limited',
  message: 'Too many requests. Try again in {minutes}.',
  windowMs: 5 * 60 * 1000,
  limit: 900,
});

export function createApp(realtime) {
  const app = express();
  app.set('trust proxy', 1); // behind Caddy / nginx
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',') }));
  // A full offline buffer (240 readings) is about 60 kB.
  app.use(express.json({ limit: '256kb' }));

  const api = express.Router();
  api.get('/health', async (req, res) => {
    await query('SELECT 1');
    res.json({ status: 'ok', time: new Date().toISOString() });
  });
  api.use((req, res, next) => (/^\/(ingest|enroll)\b/.test(req.path) ? next() : viewing(req, res, next)));
  api.use('/admin', adminRoutes);
  api.use('/enroll', enrollRouter(realtime));
  api.use('/devices', devicesRouter(realtime));
  api.use('/alerts', alertRoutes);
  api.use('/ingest', ingestRouter(realtime));
  api.use('/settings', settingsRoutes);

  app.use('/api/v1', api);
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
