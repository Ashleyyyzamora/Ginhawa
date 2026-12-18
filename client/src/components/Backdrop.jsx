import { useEffect, useRef } from 'react';

/*
 * Air flow: faint white specks drifting sideways like wind across the blue sky header, drawn on a
 * canvas the size of the header at 30 frames a second. The air quality sets the mood: few light
 * specks when it's Good, more and hazier when worse (the page's AQI level, set by usePageTint).
 * Weak phones (class "lite", see motion.js) and "reduce motion" get no specks.
 */

// Specks per header (about a 390 × 420 area), drift speed in px/s and strength, per AQI level.
const AIR = {
  calm: { n: 14, speed: 16, alpha: 0.42 }, // pages without an air reading (Alerts, Settings)
  none: { n: 12, speed: 10, alpha: 0.36 },
  0: { n: 16, speed: 18, alpha: 0.45 },
  1: { n: 22, speed: 14, alpha: 0.5 },
  2: { n: 30, speed: 12, alpha: 0.55 },
  3: { n: 40, speed: 10, alpha: 0.6 },
  4: { n: 50, speed: 9, alpha: 0.62 },
  5: { n: 60, speed: 8, alpha: 0.66 },
};
const FRAME_MS = 1000 / 30;
const AREA = 390 * 420;

function newSpeck(w, h, anywhere) {
  return {
    x: anywhere ? Math.random() * w : -20 - Math.random() * 60,
    baseY: Math.random() * h,
    r: 0.8 + Math.random() * 1.5,
    k: 0.6 + Math.random() * 0.8, // speed factor (nearer specks move faster)
    phase: Math.random() * Math.PI * 2,
    wobble: 4 + Math.random() * 10,
    streak: Math.random() < 0.3,
    fade: anywhere ? 1 : 0, // new specks fade in
  };
}

export function AirFlow() {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const box = canvas.parentElement;
    const root = document.documentElement;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    const ctx = canvas.getContext('2d');
    let w = 0;
    let h = 0;
    let raf = 0;
    let last = 0;
    let specks = [];
    let mood = AIR.calm;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5); // sharp enough, half the work of 3×
      w = box.clientWidth;
      h = box.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const readMood = () => {
      mood = AIR[root.dataset.air ?? 'calm'] ?? AIR.calm;
    };
    const target = () => Math.round(mood.n * Math.min(1.6, Math.max(0.4, (w * h) / AREA)));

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
      if (specks.length < target()) specks.push(newSpeck(w, h, false));
      else if (specks.length > target()) specks.pop();

      ctx.clearRect(0, 0, w, h);
      for (const p of specks) {
        p.x += mood.speed * p.k * dt;
        p.phase += dt * 0.8;
        p.fade = Math.min(1, p.fade + dt);
        if (p.x > w + 40) Object.assign(p, newSpeck(w, h, false), { x: -20 });
        const y = p.baseY + Math.sin(p.phase) * p.wobble;
        const a = mood.alpha * p.fade * (0.5 + p.k * 0.5);
        if (p.streak) {
          ctx.strokeStyle = `rgba(255,255,255,${a})`;
          ctx.lineWidth = p.r;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(p.x - mood.speed * p.k * 0.9, y - Math.cos(p.phase) * p.wobble * 0.08);
          ctx.lineTo(p.x, y);
          ctx.stroke();
        } else {
          ctx.fillStyle = `rgba(255,255,255,${a})`;
          ctx.beginPath();
          ctx.arc(p.x, y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    resize();
    readMood();
    specks = Array.from({ length: target() }, () => newSpeck(w, h, true));
    const moodTimer = setInterval(readMood, 1000); // the page's air level changed
    const ro = new ResizeObserver(resize);
    ro.observe(box);
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(moodTimer);
      ro.disconnect();
    };
  }, []);

  return <canvas ref={ref} className="airflow" aria-hidden="true" />;
}
