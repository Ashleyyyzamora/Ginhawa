import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import { config } from './config.js';
import { pool } from './db.js';
import { migrate } from './migrate.js';
import { createApp } from './app.js';
import { loadSessionPolicy } from './auth.js';
import { createRealtime } from './realtime.js';
import { createReferenceFeed } from './reference.js';

/** Starts the API + WebSocket server. Exported so tests can boot it on a random port. */
export async function start({ port = config.port } = {}) {
  await migrate();
  await loadSessionPolicy();
  // Weak secrets are easy to guess despite the rate limits.
  if (config.adminPasscode && config.adminPasscode.length < 10) {
    console.warn('Warning: ADMIN_PASSCODE is shorter than 10 characters; use a longer passcode.');
  }
  if (config.enrollSecret && config.enrollSecret.length < 16) {
    console.warn('Warning: ENROLL_SECRET is shorter than 16 characters; use a longer secret.');
  }

  // `realtime` needs the HTTP server and the app needs `realtime`, so hand the app a
  // forwarding object and fill it in once the server exists.
  const hub = { broadcast: () => {}, close: () => {} };
  const app = createApp({ broadcast: (...a) => hub.broadcast(...a) });

  const server =
    config.tlsKeyFile && config.tlsCertFile
      ? https.createServer({ key: readFileSync(config.tlsKeyFile), cert: readFileSync(config.tlsCertFile) }, app)
      : http.createServer(app);
  Object.assign(hub, createRealtime(server));

  await new Promise((resolve) => server.listen(port, resolve));
  const scheme = server instanceof https.Server ? 'https' : 'http';
  console.log(`Ginhawa API listening on ${scheme}://0.0.0.0:${server.address().port}`);

  const { reference } = config;
  const referenceFeed =
    Number.isFinite(reference.latitude) && Number.isFinite(reference.longitude)
      ? createReferenceFeed({ ...reference, realtime: hub })
      : null;
  referenceFeed?.start();

  return {
    server,
    port: server.address().port,
    async stop() {
      referenceFeed?.stop();
      hub.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const instance = await start().catch((err) => {
    console.error('Failed to start:', err);
    process.exit(1);
  });
  const shutdown = async () => {
    await instance.stop();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
