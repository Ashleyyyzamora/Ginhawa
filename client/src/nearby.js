import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * The station nearest to the person using the app, like a weather app that opens on "your location".
 *
 * The phone's position is used only on the phone: the distance to each station is worked out here, and the
 * position is never sent to the server or saved, so the app still collects no personal data.
 *
 * How far a station's reading can stand for the air around a person follows the spatial scales of air
 * monitoring that the CLENRO bulletin uses: its PM10 station represents a neighborhood of about 0.5 to 4 km.
 * A GINHAWA station is mounted beside a busy road, where the air changes from street to street, so within
 * 0.5 km it measures the air around the person; up to 4 km it is a guide for the area; farther away it may
 * not match the air where the person is.
 */
export const NEAR_KM = 0.5;
export const AREA_KM = 4;

const EARTH_KM = 6371;
const rad = (deg) => (deg * Math.PI) / 180;

/** Great-circle distance in kilometres between two { latitude, longitude } points. */
export function distanceKm(a, b) {
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** "350 m away", "2.4 km away", "18 km away". */
export function distanceText(km) {
  if (km < 1) return `${Math.max(10, Math.round((km * 1000) / 10) * 10)} m away`;
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km away`;
}

/** How well a station at this distance stands for the air where the person is. */
export function coverage(km) {
  if (km <= NEAR_KM) return { key: 'near', title: 'Near you', note: 'This station measures the air around you.' };
  if (km <= AREA_KM) {
    return {
      key: 'area',
      title: 'Nearest station',
      note: 'A guide for your area. Air beside busy roads can differ from street to street.',
    };
  }
  return { key: 'far', title: 'Nearest station', note: 'Far from you, so its readings may not match the air where you are.' };
}

const hasPlace = (d) => d.latitude != null && d.longitude != null && !d.forecast;

/**
 * Each station with its distance from `here` (null when either has no location), and the nearest one.
 * Forecast stations are left out of "nearest": their values come from a model, not a sensor. A station that
 * is online wins over a nearer one that is offline, so the first screen shows live air.
 */
export function withDistances(devices, here, isOnline) {
  if (!devices) return { list: devices, nearest: null };
  const list = devices.map((d) => ({ ...d, distance_km: here && hasPlace(d) ? distanceKm(here, d) : null }));
  const placed = list.filter((d) => d.distance_km != null).sort((a, b) => a.distance_km - b.distance_km);
  const nearest = placed.find((d) => isOnline(d)) ?? placed[0] ?? null;
  return { list, nearest };
}

const isNative = () => typeof window !== 'undefined' && !!window.Capacitor?.isNativePlatform?.();

/**
 * The phone's location for the dashboard. It is asked for once when the app opens (the phone shows its own
 * "Allow location?" prompt); after a refusal the app does not ask again on its own, and `locate()` asks again
 * when the person taps "Use my location".
 *   status: 'asking' | 'ok' | 'denied' | 'unavailable' | 'unsupported'
 */
export function useUserLocation() {
  const supported = typeof navigator !== 'undefined' && 'geolocation' in navigator;
  const [state, setState] = useState({ status: supported ? 'asking' : 'unsupported', here: null });
  const alive = useRef(true);

  const locate = useCallback(() => {
    if (!supported) return;
    setState((s) => ({ ...s, status: 'asking' }));
    navigator.geolocation.getCurrentPosition(
      (pos) => alive.current && setState({ status: 'ok', here: { latitude: pos.coords.latitude, longitude: pos.coords.longitude } }),
      (err) => alive.current && setState({ status: err.code === 1 ? 'denied' : 'unavailable', here: null }),
      // A position up to 10 minutes old is fine for finding the nearest station, and city-block accuracy is enough.
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 10 * 60 * 1000 },
    );
  }, [supported]);

  useEffect(() => {
    alive.current = true;
    if (!supported) return undefined;
    let cancelled = false;
    // Ask on open, like a weather app; but if the person already said no, wait for them to tap the button.
    const ask = () => !cancelled && locate();
    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'geolocation' })
        .then((p) => (p.state === 'denied' ? !cancelled && setState({ status: 'denied', here: null }) : ask()))
        .catch(ask);
    } else {
      ask();
    }
    return () => {
      cancelled = true;
      alive.current = false;
    };
  }, [supported, locate]);

  return { ...state, locate, native: isNative() };
}
