import { useEffect, useState } from 'react';

/*
 * Liquid-glass refraction for the tab bar: an SVG filter that bends the content behind the glass
 * near its edges, like light through a curved lens. Only Chrome-based browsers can apply SVG
 * filters to what's behind an element (backdrop-filter: url(#…)), so it's switched on there only
 * (class "refract" on <html>); Safari, iPhone and Firefox keep the frosted glass. Weak phones
 * (.lite) and "reduce transparency" are left out too.
 */

const EDGE = 18; // px from the rim where the glass bends what's behind it
const SCALE = 44; // strongest bend, in px
const FROST = 12; // blur, so text scrolling under the bar can't be read through it

function supported() {
  const ua = navigator.userAgent;
  const chromium = /Chrome\/|Chromium\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  const reduce = window.matchMedia('(prefers-reduced-transparency: reduce)').matches;
  const cores = navigator.hardwareConcurrency ?? 4;
  return chromium && !reduce && cores >= 4 && !document.documentElement.classList.contains('lite');
}

/** Displacement map for a capsule w × h: red/green say how far (and which way) to shift each pixel. */
function capsuleMap(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const r = h / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      // Nearest point on the capsule's centre line; the inward direction points to it.
      const dx = Math.min(Math.max(px, r), w - r) - px;
      const dy = r - py;
      const dist = Math.hypot(dx, dy);
      const fromRim = r - dist;
      const s = dist > 0 && fromRim < EDGE ? (1 - Math.max(0, fromRim) / EDGE) ** 2 : 0;
      const i = (y * w + x) * 4;
      img.data[i] = 128 + (dist ? dx / dist : 0) * s * 127;
      img.data[i + 1] = 128 + (dist ? dy / dist : 0) * s * 127;
      img.data[i + 2] = 128;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL();
}

export default function LiquidGlassFilter({ target }) {
  const [map, setMap] = useState(null); // { href, w, h }

  useEffect(() => {
    const el = target.current;
    if (!el || !supported()) return undefined;
    const root = document.documentElement;
    const build = () => {
      const w = Math.round(el.offsetWidth);
      const h = Math.round(el.offsetHeight);
      if (w > 0 && h > 0) setMap((m) => (m && m.w === w && m.h === h ? m : { href: capsuleMap(w, h), w, h }));
    };
    build();
    root.classList.add('refract');
    const ro = new ResizeObserver(build);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.classList.remove('refract');
    };
  }, [target]);

  if (!map) return null;
  return (
    <svg aria-hidden="true" width="0" height="0" style={{ position: 'absolute', width: 0, height: 0 }}>
      <filter id="lg-refract" filterUnits="userSpaceOnUse" x="0" y="0" width={map.w} height={map.h} colorInterpolationFilters="sRGB">
        {/* Chrome ignores CSS filters listed after url(), so the frost lives in here: blur, bend, saturate. */}
        <feGaussianBlur in="SourceGraphic" stdDeviation={FROST} edgeMode="duplicate" result="frost" />
        <feImage href={map.href} x="0" y="0" width={map.w} height={map.h} preserveAspectRatio="none" result="map" />
        <feDisplacementMap in="frost" in2="map" scale={SCALE} xChannelSelector="R" yChannelSelector="G" result="bent" />
        <feColorMatrix in="bent" type="saturate" values="1.9" />
      </filter>
    </svg>
  );
}
