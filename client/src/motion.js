// Decides whether this phone gets the animated background. Weak phones (little memory, or that
// can't keep the screen smooth) get class="lite" on <html>: a still background and solid bars.
// "Reduce motion" in the phone's settings already stops all animation (see styles.css).

const SAMPLE_FRAMES = 60;
const SLOW_FRAME_MS = 34; // under ~30 frames per second

export function initMotion() {
  const root = document.documentElement;
  const memory = navigator.deviceMemory; // GB, rounded down; Chrome / Android only
  const cores = navigator.hardwareConcurrency;
  if ((memory && memory <= 2) || (cores && cores <= 2)) {
    root.classList.add('lite');
    return;
  }
  // Otherwise watch real smoothness for about a second, once the app has settled after loading.
  setTimeout(() => {
    const gaps = [];
    let last = 0;
    const step = (t) => {
      if (document.hidden) return; // a hidden tab doesn't draw; skip the check
      if (last) gaps.push(t - last);
      last = t;
      if (gaps.length < SAMPLE_FRAMES) {
        requestAnimationFrame(step);
        return;
      }
      gaps.sort((a, b) => a - b);
      if (gaps[gaps.length >> 1] > SLOW_FRAME_MS) root.classList.add('lite');
    };
    requestAnimationFrame(step);
  }, 2500);
}
