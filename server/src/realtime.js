import { WebSocketServer } from 'ws';
import { securityEvent } from './security.js';

const HEARTBEAT_MS = 30000;
// Limits: live data only flows from the server, so clients send nothing but small pings.
const MAX_MESSAGE_BYTES = 1024;
const MAX_PER_CLIENT = 20; // open connections from one network (each open app tab or phone uses one)
const MAX_TOTAL = 2000;
const MAX_MESSAGES_PER_MINUTE = 30;

/**
 * WebSocket hub mounted at /ws. Live data is public, so no sign-in is needed.
 *
 * Protocol (JSON messages):
 *   server -> client  { "type": "ready" }                         (right after connecting)
 *   server -> client  { "type": "reading", "deviceId", "reading", "location"? }
 *   server -> client  { "type": "alert" | "alert_resolved", "alert" }
 *   server -> client  { "type": "device_created" | "device_deleted", "deviceId" }
 *   server -> client  { "type": "device_updated", "device" }
 *   client -> server  { "type": "ping" }  ->  { "type": "pong" }
 */
export function createRealtime(server) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_MESSAGE_BYTES });
  const send = (ws, msg) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(msg));
  const perClient = new Map(); // client address -> open connections

  wss.on('connection', (ws, req) => {
    // The client's address as the Cloudflare tunnel or the proxy reports it.
    const ip = String(req.headers['cf-connecting-ip'] ?? req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '-')
      .split(',')[0].trim();
    const logReq = { get: (h) => req.headers[h.toLowerCase()], ip };
    const open = perClient.get(ip) ?? 0;
    if (open >= MAX_PER_CLIENT || wss.clients.size > MAX_TOTAL) {
      securityEvent(logReq, 'live_connection_refused', { open });
      ws.close(1013, 'Too many connections');
      return;
    }
    perClient.set(ip, open + 1);
    ws.on('close', () => {
      const left = (perClient.get(ip) ?? 1) - 1;
      if (left > 0) perClient.set(ip, left);
      else perClient.delete(ip);
    });

    // Oversized messages (over 1 kB) end the connection with code 1009; log it instead of crashing.
    ws.on('error', (err) => {
      securityEvent(logReq, 'live_connection_error', { reason: err.code ?? err.message });
      ws.terminate();
    });

    let windowStart = Date.now();
    let messages = 0;
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    ws.on('message', (raw) => {
      if (Date.now() - windowStart > 60000) {
        windowStart = Date.now();
        messages = 0;
      }
      if (++messages > MAX_MESSAGES_PER_MINUTE) {
        securityEvent(logReq, 'live_connection_flooding');
        ws.close(1008, 'Too many messages');
        return;
      }
      try {
        if (JSON.parse(raw.toString()).type === 'ping') send(ws, { type: 'pong' });
      } catch {
        send(ws, { type: 'error', error: 'invalid JSON' });
      }
    });
    send(ws, { type: 'ready' });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);

  return {
    broadcast(msg) {
      for (const ws of wss.clients) send(ws, msg);
    },
    close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}

/** No-op publisher, handy for scripts and tests that don't need live updates. */
export const nullRealtime = { broadcast() {}, close() {} };
