import { useEffect } from 'react';

/**
 * Colours the page's background glow: an AQI level (0–5) uses that level's colour, null means
 * "no data" (grey), undefined keeps the app's own teal. Pages without a tint get the teal.
 */
export function usePageTint(level) {
  useEffect(() => {
    if (level === undefined) return undefined;
    const root = document.documentElement;
    root.dataset.air = level === null ? 'none' : String(level);
    return () => {
      delete root.dataset.air;
    };
  }, [level]);
}

/** A page drawn on the blue sky instead of the white sheet (e.g. Admin login): <html data-page="blue">. */
export function usePageMode(mode) {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.page = mode;
    return () => {
      delete root.dataset.page;
    };
  }, [mode]);
}
