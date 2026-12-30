import { Capacitor } from '@capacitor/core';

// REST client. The website is served by the server itself (Caddy in production, the Vite proxy in
// development), so it calls its own address. The Android app opens its screens from the server too
// (server.url, set when the APK is built), so app updates arrive without a new APK and it also calls
// its own address. An APK built with its screens inside (served from https://localhost on the phone)
// needs the server's address: built in with VITE_API_URL, or entered in the app and saved on the
// phone (connectServer).
export const isNativeApp = Capacitor.isNativePlatform();
const screensFromServer = isNativeApp && window.location.hostname !== 'localhost';
/** True when the app runs from files inside the phone and can be pointed at another server. */
export const canChangeServer = isNativeApp && !screensFromServer;
const SERVER_KEY = 'ginhawa.server';
const BUILT_IN = (import.meta.env.VITE_API_URL ?? '').trim().replace(/\/+$/, '');

function savedServer() {
  try {
    return localStorage.getItem(SERVER_KEY) || '';
  } catch {
    return '';
  }
}

/** Base address for API calls; '' means this same site. */
export const apiBase = () => (canChangeServer ? savedServer() || BUILT_IN : screensFromServer ? '' : BUILT_IN);
/** The server address to show people. */
export const serverLabel = () => apiBase() || window.location.origin;
/** True while the Android app doesn't know its server yet (first start). */
export const needsServer = () => canChangeServer && !apiBase();

/** Cleans up a typed address: "abc.example.com/" becomes "https://abc.example.com". */
export function normalizeServer(input) {
  let url = input.trim();
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  return new URL(url).origin; // throws for something that isn't an address
}

/** Checks that a Ginhawa server answers at this address, then saves it on the phone. */
export async function connectServer(input) {
  let url;
  try {
    url = normalizeServer(input);
  } catch {
    throw new Error("That doesn't look like a web address.");
  }
  const body = await fetch(`${url}/api/v1/health`, { signal: AbortSignal.timeout(10000) })
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null);
  if (body?.status !== 'ok') throw new Error("Couldn't reach a Ginhawa server at that address. Check it and try again.");
  localStorage.setItem(SERVER_KEY, url);
  return url;
}

export function wsUrl() {
  const base = apiBase() || window.location.origin;
  return base.replace(/^http/, 'ws') + '/ws';
}

const TOKEN_KEY = 'ginhawa.token';
export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (t) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY)),
};

export class ApiError extends Error {
  constructor(status, message, issues, data = {}) {
    super(message);
    this.status = status;
    this.issues = issues;
    this.data = data; // the whole answer, e.g. tries_left and retry_after_s for a wrong passcode
  }
}

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => (onUnauthorized = fn);

export async function request(path, { method = 'GET', body, raw = false } = {}) {
  const token = tokenStore.get();
  const res = await fetch(`${apiBase()}/api/v1${path}`, {
    method,
    headers: {
      ...(body && { 'content-type': 'application/json' }),
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: body && JSON.stringify(body),
  });
  if (res.status === 401 && token) onUnauthorized();
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const detail = data.issues?.map((i) => `${i.path}: ${i.message}`).join(', ');
    throw new ApiError(res.status, detail ? `${data.error} (${detail})` : data.error ?? res.statusText, data.issues, data);
  }
  if (raw) return res;
  return res.status === 204 ? null : res.json();
}

export const api = {
  adminLogin: (passcode) => request('/admin/login', { method: 'POST', body: { passcode } }),
  adminMe: () => request('/admin/me'),
  adminRefresh: () => request('/admin/refresh', { method: 'POST' }), // "Stay logged in"
  adminLogoutAll: () => request('/admin/logout-all', { method: 'POST' }), // signs out the other devices
  adminSecurity: () => request('/admin/security'),

  devices: () => request('/devices'),
  device: (id) => request(`/devices/${id}`),
  updateDevice: (id, body) => request(`/devices/${id}`, { method: 'PATCH', body }),
  // block: the device may not add itself again (lost or stolen hardware).
  allowRejoin: (id) => request(`/devices/${id}/allow-rejoin`, { method: 'POST' }),
  deleteDevice: (id, { block = false } = {}) => request(`/devices/${id}${block ? '?block=true' : ''}`, { method: 'DELETE' }),
  readings: (id, params) => request(`/devices/${id}/readings?${new URLSearchParams(params)}`),
  hourlyProfile: (id, days = 7) => request(`/devices/${id}/hourly-profile?days=${days}`),
  exportCsv: (id, params) => request(`/devices/${id}/export.csv?${new URLSearchParams(params)}`, { raw: true }),

  alerts: (params = {}) => request(`/alerts?${new URLSearchParams(params)}`),
  ackAlert: (id) => request(`/alerts/${id}/ack`, { method: 'POST' }),

  // "About the readings" in Settings: public text, edited by the team (empty text = default).
  aboutText: () => request('/settings/about'),
  saveAboutText: (text) => request('/settings/about', { method: 'PUT', body: { text } }),
};

