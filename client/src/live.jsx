import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, wsUrl } from './api.js';
import { useUi } from './components/ui.jsx';
import { useAdmin } from './auth.jsx';
import { metricName } from './format.js';

// Holds all stations (devices) and keeps them fresh from the WebSocket stream.
const LiveContext = createContext(null);

// Connection check: the app pings the server this often and treats a missing answer as a dropped
// connection, so "Live" is never shown for a connection that silently died (e.g. after phone sleep).
const PING_MS = 25000;
const PONG_TIMEOUT_MS = 10000;
// If the live connection isn't ready this soon, load the stations without waiting for it.
const FIRST_LOAD_FALLBACK_MS = 2000;

/** Readable message for a failed request ("Failed to fetch" means the server could not be reached). */
function errorText(err) {
  if (err instanceof TypeError) return "Can't reach the server. Check the internet connection.";
  if (err.status >= 500) return "The server isn't responding right now. Try again in a moment.";
  return err.message || 'Something went wrong while loading the stations.';
}

export function LiveProvider({ children }) {
  const [devices, setDevices] = useState(null);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState('connecting'); // connecting (first time) | live | offline
  const [syncing, setSyncing] = useState(false); // a station-list request is running
  const [lastSyncAt, setLastSyncAt] = useState(null); // last time data was received (list or live update)
  const listeners = useRef(new Set());
  const inflight = useRef(null);
  const { toast } = useUi();
  const { isAdmin } = useAdmin();

  /** Loads the station list; calls made while a request is running share that request. */
  const load = useCallback(() => {
    if (inflight.current) return inflight.current;
    setSyncing(true);
    const request = api
      .devices()
      .then(({ devices }) => {
        setDevices(devices);
        setError(null);
        setLastSyncAt(Date.now());
      })
      .catch((err) => setError(errorText(err)))
      .finally(() => {
        inflight.current = null;
        setSyncing(false);
      });
    inflight.current = request;
    return request;
  }, []);

  /** Fresh station list for callers that just changed something (never reuses an older request). */
  const refresh = useCallback(() => (inflight.current ? inflight.current.then(load) : load()), [load]);

  const handleEvent = useCallback((msg) => {
    if (msg.type === 'reading') {
      setLastSyncAt(Date.now());
      setDevices((list) =>
        list?.map((d) =>
          d.id === msg.deviceId
            ? {
                ...d,
                latest: msg.reading,
                ...('aqi_24h' in msg && { aqi_24h: msg.aqi_24h }),
                last_seen_at: new Date().toISOString(),
                ...(msg.location && {
                  latitude: msg.location.latitude,
                  longitude: msg.location.longitude,
                  location_updated_at: msg.location.updated_at,
                }),
              }
            : d,
        ),
      );
    } else if (msg.type === 'alert' || msg.type === 'alert_resolved') {
      if (msg.type === 'alert') {
        toast(`High ${metricName(msg.alert.metric).toLowerCase()} at ${msg.alert.device_name}`, { tone: 'danger', duration: 6000 });
      }
      const delta = msg.type === 'alert' ? 1 : -1;
      setDevices((list) =>
        list?.map((d) => (d.id === msg.alert.device_id ? { ...d, open_alerts: Math.max(0, d.open_alerts + delta) } : d)),
      );
    } else if (msg.type === 'device_updated') {
      // Broadcasts are shared by everyone, so they never change what this viewer may manage.
      const { can_manage, chip_id, ...shared } = msg.device;
      setDevices((list) => list?.map((d) => (d.id === shared.id ? { ...d, ...shared } : d)));
    } else if (msg.type === 'device_created') {
      load();
    } else if (msg.type === 'device_deleted') {
      setDevices((list) => list?.filter((d) => d.id !== msg.deviceId));
    }
    for (const fn of listeners.current) fn(msg);
  }, [load, toast]);

  /** Pull-to-refresh and Retry: reload the station list and tell open pages to reload their data. */
  const refreshAll = useCallback(async () => {
    await refresh();
    for (const fn of listeners.current) fn({ type: 'refresh' });
  }, [refresh]);

  useEffect(() => {
    let ws;
    let retry = 0;
    let reconnectTimer;
    let pingTimer;
    let pongTimer = null;
    let closed = false;
    let ready = false; // the live connection has been ready at least once

    const stopPing = () => {
      clearInterval(pingTimer);
      clearTimeout(pongTimer);
      pongTimer = null;
    };

    const onClosed = () => {
      stopPing();
      if (closed) return;
      setStatus('offline');
      if (!ready) load(); // live connection blocked or down: still show the stations once
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connect, Math.min(30000, 1000 * 2 ** retry++));
    };

    // Give up on the current socket at once (a dead one can take minutes to report closing).
    const drop = () => {
      if (!ws) return;
      const old = ws;
      ws = null;
      old.onclose = old.onmessage = null;
      try {
        old.close();
      } catch {
        /* already closed */
      }
      onClosed();
    };

    const ping = () => {
      if (ws?.readyState !== WebSocket.OPEN || pongTimer) return;
      ws.send(JSON.stringify({ type: 'ping' }));
      pongTimer = setTimeout(drop, PONG_TIMEOUT_MS);
    };

    function connect() {
      clearTimeout(reconnectTimer);
      const socket = new WebSocket(wsUrl());
      ws = socket;
      socket.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.type === 'ready') {
          retry = 0;
          ready = true;
          setStatus('live');
          load(); // (re)load everything; changes from now on arrive live
          stopPing();
          pingTimer = setInterval(ping, PING_MS);
        } else if (msg.type === 'pong') {
          clearTimeout(pongTimer);
          pongTimer = null;
        } else {
          handleEvent(msg);
        }
      };
      socket.onclose = onClosed;
    }

    // Phone woke up / tab shown again: check the connection now instead of waiting for the next ping.
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || closed) return;
      if (ws?.readyState === WebSocket.OPEN) ping();
      else if (!ws || ws.readyState === WebSocket.CLOSED) {
        retry = 0;
        connect();
      }
    };
    const onOnline = () => {
      if (closed || ws?.readyState === WebSocket.OPEN || ws?.readyState === WebSocket.CONNECTING) return;
      retry = 0;
      connect();
    };
    const onOffline = () => drop();

    const firstLoad = setTimeout(() => {
      if (!ready) load();
    }, FIRST_LOAD_FALLBACK_MS);
    connect();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      closed = true;
      clearTimeout(firstLoad);
      clearTimeout(reconnectTimer);
      stopPing();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      if (ws) {
        ws.onclose = ws.onmessage = null;
        ws.close();
      }
    };
  }, [load, handleEvent]);

  // Signing in or out as the team changes which stations can be managed (nothing to do on first load).
  const lastAdmin = useRef(isAdmin);
  useEffect(() => {
    if (lastAdmin.current === isAdmin) return;
    lastAdmin.current = isAdmin;
    refresh();
  }, [isAdmin, refresh]);

  const subscribe = useCallback((fn) => {
    listeners.current.add(fn);
    return () => listeners.current.delete(fn);
  }, []);

  return (
    <LiveContext.Provider value={{ devices, error, status, syncing, lastSyncAt, refresh, refreshAll, subscribe, setDevices }}>
      {children}
    </LiveContext.Provider>
  );
}

export const useLive = () => useContext(LiveContext);

/** Re-renders every `ms` so relative times ("12s ago") and online dots stay current. */
export function useNow(ms = 5000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
