import { useEffect, useRef } from 'react';
import { resolvedTheme } from '../theme.js';

/*
 * Animated page background, behind everything:
 *  - aurora: three soft colour blobs (the air colour, a teal mix and the app's teal) slowly
 *    circling each other. Pure CSS, only transform animates, so it costs almost nothing.
 *  - air flow: faint specks drifting sideways like wind, drawn on a canvas at 30 frames a second.
 *    The air quality sets the mood: few light specks when it's Good, more and hazier when worse.
 * Weak phones (class "lite", see motion.js) and "reduce motion" get a still background, no specks.
 */

// Specks per screen (about a 390 × 844 phone), drift speed in px/s and strength, per AQI level.
const AIR = {
  calm: { n: 18, speed: 16, alpha: 0.32 }, // pages without an air reading (Alerts, Settings)
  none: { n: 16, speed: 10, alpha: 0.26 },
  0: { n: 20, speed: 18, alpha: 0.34 },
  1: { n: 30, speed: 14, alpha: 0.38 },
  2: { n: 42, speed: 12, alpha: 0.42 },
  3: { n: 56, speed: 10, alpha: 0.46 },
  4: { n: 70, speed: 9, alpha: 0.5 },
  5: { n: 84, speed: 8, alpha: 0.55 },
};
const FRAME_MS = 1000 / 30;
const PHONE_AREA = 390 * 844;

function newSpeck(w, h, anywhere) {
  return {
    x: anywhere ? Math.random() * w : -20 - Math.random() * 60,
    baseY: Math.random() * h,
    r: 0.9 + Math.random() * 1.6,
    k: 0.6 + Math.random() * 0.8, // speed factor (nearer specks move faster)
    phase: Math.random() * Math.PI * 2,
    wobble: 4 + Math.random() * 12,
    streak: Math.random() < 0.3,
    tinted: Math.random() < 0.4, // drawn in the air colour instead of the text colour
    fade: anywhere ? 1 : 0, // new specks fade in
  };
}

function AirFlow() {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const root = document.documentElement;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    const ctx = canvas.getContext('2d');
    let w = 0;
    let h = 0;
    let dpr = 1;
    let raf = 0;
    let last = 0;
    let colors = { text: '255,255,255', air: '45,212,191', light: false };
    let specks = [];
    let mood = AIR.calm;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5); // sharp enough, half the work of 3×
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const rgb = (value, fallback) => {
      const m = value.match(/rgba?\(([^)]+)\)/);
      if (m) return m[1].split(',').slice(0, 3).join(',');
      const hex = value.trim().match(/^#([0-9a-f]{6})$/i);
      if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).join(',');
      return fallback;
    };
    const readMood = () => {
      const s = getComputedStyle(root);
      colors = {
        text: rgb(s.getPropertyValue('--text'), colors.text),
        air: rgb(s.getPropertyValue('--air'), colors.air),
        light: resolvedTheme() === 'light',
      };
      mood = AIR[root.dataset.air ?? 'calm'] ?? AIR.calm;
    };

    const frame = (t) => {
      raf = requestAnimationFrame(frame);
      if (t - last < FRAME_MS) return;
      const dt = Math.min(0.1, (t - (last || t)) / 1000);
      last = t;
      if (root.classList.contains('lite') || reduce.matches) {
        ctx.clearRect(0, 0, w, h);
        return;
      }
      // Move the number of specks toward this air's target, a few at a time.
      const target = Math.round(mood.n * Math.min(1.6, (w * h) / PHONE_AREA));
      if (specks.length < target) specks.push(newSpeck(w, h, false));
      else if (specks.length > target) specks.pop();

      ctx.clearRect(0, 0, w, h);
      const strength = mood.alpha * (colors.light ? 0.75 : 1);
      for (const p of specks) {
        p.x += mood.speed * p.k * dt;
        p.phase += dt * 0.8;
        p.fade = Math.min(1, p.fade + dt);
        if (p.x > w + 40) Object.assign(p, newSpeck(w, h, false), { x: -20 });
        const y = p.baseY + Math.sin(p.phase) * p.wobble;
        const a = strength * p.fade * (0.5 + p.k * 0.5);
        const c = p.tinted ? colors.air : colors.text;
        if (p.streak) {
          ctx.strokeStyle = `rgba(${c},${a})`;
          ctx.lineWidth = p.r;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(p.x - mood.speed * p.k * 0.9, y - Math.cos(p.phase) * p.wobble * 0.08);
          ctx.lineTo(p.x, y);
          ctx.stroke();
        } else {
          ctx.fillStyle = `rgba(${c},${a})`;
          ctx.beginPath();
          ctx.arc(p.x, y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    resize();
    readMood();
    specks = Array.from({ length: Math.round(mood.n * Math.min(1.6, (w * h) / PHONE_AREA)) }, () => newSpeck(w, h, true));
    const moodTimer = setInterval(readMood, 1000); // air level or theme changed
    window.addEventListener('resize', resize);
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(moodTimer);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return <canvas ref={ref} className="airflow" aria-hidden="true" />;
}

export default function Backdrop() {
  return (
    <div className="backdrop" aria-hidden="true">
      <span className="blob blob-1" />
      <span className="blob blob-2" />
      <span className="blob blob-3" />
      <span className="blob blob-4" />
      <AirFlow />
    </div>
  );
}
