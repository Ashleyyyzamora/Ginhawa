import { useEffect, useState } from 'react';

// "Install app". Chrome, Edge and Samsung Internet hand the page an install prompt
// (beforeinstallprompt) once, soon after it loads, so it's caught at start-up and kept for the
// Install button in Settings. The browser's own install banner still shows as usual.
// iPhone Safari has no prompt: people use Share → Add to Home Screen.
let deferred = null;
const listeners = new Set();
const notify = () => listeners.forEach((fn) => fn());

export function initInstall() {
  window.addEventListener('beforeinstallprompt', (e) => {
    deferred = e;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    notify();
  });
}

// Where the Android app (APK) is published by the GitHub build (.github/workflows/android.yml).
export const ANDROID_APP_URL =
  import.meta.env.VITE_ANDROID_APP_URL || 'https://github.com/Ashleyyyzamora/Ginhawa/releases/download/android/Ginhawa.apk';

const standalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const iphone = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Whether the app is already installed, can be installed with one tap, or needs the iPhone steps. */
export function useInstall() {
  const read = () => ({ installed: standalone(), canPrompt: deferred != null, ios: iphone(), android: /Android/i.test(navigator.userAgent) });
  const [state, setState] = useState(read);
  useEffect(() => {
    const update = () => setState(read());
    listeners.add(update);
    return () => listeners.delete(update);
  }, []);
  const install = async () => {
    const e = deferred;
    if (!e) return;
    deferred = null; // a prompt can be shown only once
    await e.prompt();
    await e.userChoice?.catch(() => null);
    notify();
  };
  return { ...state, install };
}
