// One optional canvas underneath the original Kaplay HUD. Leave all events,
// controls, scoring, saves and transitions in the existing travel scene.
import { journey, loadArt, makeRenderer } from './overland.mjs';

let art;
// cancelled() lets a scene that was left while the art was still loading
// skip building a canvas nobody will mount.
export async function createScenery(cancelled) {
  if (!art)
    art = loadArt((id) => new URL('../assets/overland/' + id + '.webp', import.meta.url).href).catch((err) => {
      art = null;
      throw err;
    });
  const images = await art;
  if (cancelled?.()) return null;
  const canvas = document.createElement('canvas');
  canvas.id = 'painted-trail';
  canvas.setAttribute('aria-hidden', 'true');
  const scene = document.querySelector('canvas:not(#three-canvas)');
  const previous = scene.style.position;
  canvas.style.cssText =
    'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);pointer-events:none;image-rendering:auto;box-shadow:none;';
  const paint = makeRenderer(canvas, images);
  let width = 0,
    height = 0,
    dpr = 0;
  const fit = () => {
    const ratio = window.devicePixelRatio || 1;
    const w = Math.min(window.innerWidth, (window.innerHeight * 4) / 3);
    canvas.style.width = w + 'px';
    canvas.style.height = w * 0.75 + 'px';
    const nextW = Math.round(Math.min(1536, w * ratio));
    const nextH = Math.round(nextW * 0.75);
    if (canvas.width !== nextW) canvas.width = nextW;
    if (canvas.height !== nextH) canvas.height = nextH;
    width = window.innerWidth;
    height = window.innerHeight;
    dpr = ratio;
  };
  let snapshot, lastKey;
  return {
    draw(engine, dt, paused, reduced) {
      if (width !== window.innerWidth || height !== window.innerHeight || dpr !== (window.devicePixelRatio || 1)) fit();
      const k = [engine.milesTraveled, engine.currentDate, engine.pendingPace, engine.settings?.pace].join('/');
      if (lastKey !== k) {
        snapshot = journey(engine);
        lastKey = k;
      }
      paint({ ...snapshot, paused, reduced }, dt);
    },
    mount() {
      if (!previous) scene.style.position = 'relative';
      scene.before(canvas);
    },
    dispose() {
      canvas.remove();
      scene.style.position = previous;
    },
  };
}
