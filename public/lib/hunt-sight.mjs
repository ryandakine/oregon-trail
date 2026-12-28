// The rifle sight of the hunt: a ring and cross that marks where a shot goes,
// and fills round again while the rifle is loaded. It is page markup, not part of
// the game's canvas, because a wide phone shows meadow (and animals) beside the
// canvas frame, where the canvas cannot draw. Taps pass straight through it.

const NS = 'http://www.w3.org/2000/svg';
const R = 21, ROUND = 2 * Math.PI * R;

const make = (name, attrs, up) => {
  const el = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  up?.appendChild(el);
  return el;
};

/** Game pixels (the 640 x 480 frame) to one CSS pixel. */
export const framePerPixel = () => 1 / Math.min(window.innerWidth / 640, window.innerHeight / 480);

export function createSight() {
  document.getElementById('hunt-sight')?.remove();
  const svg = make('svg', { id: 'hunt-sight', viewBox: '-28 -28 56 56', 'aria-hidden': 'true' });
  svg.style.cssText = 'position:fixed;left:0;top:0;width:56px;height:56px;margin:-28px 0 0 -28px;z-index:3;pointer-events:none;opacity:0;transition:opacity .25s';
  const lines = 'M0 -25V-9M0 9V25M-25 0H-9M9 0H25';
  // Dark under light, so it shows on snow and on a storm alike.
  make('path', { d: lines, stroke: '#1a1410', 'stroke-width': 4, 'stroke-linecap': 'round', opacity: 0.65 }, svg);
  make('circle', { r: R, fill: 'none', stroke: '#1a1410', 'stroke-width': 5, opacity: 0.45 }, svg);
  make('path', { d: lines, stroke: '#fff6df', 'stroke-width': 1.6, 'stroke-linecap': 'round' }, svg);
  const ring = make('circle', { r: R, fill: 'none', stroke: '#fff6df', 'stroke-width': 2.6, 'stroke-dasharray': ROUND, transform: 'rotate(-90)' }, svg);
  make('circle', { r: 1.8, fill: '#fff6df' }, svg);
  document.body.appendChild(svg);

  let at = { x: 320, y: 240 }, full = -1;
  return {
    get at() { return at; },
    /** Put it on a frame point. */
    aim(x, y) {
      at = { x, y };
      const per = framePerPixel();
      svg.style.transform = `translate(${window.innerWidth / 2 + (x - 320) / per}px, ${window.innerHeight / 2 + (y - 240) / per}px)`;
    },
    show(on) { svg.style.opacity = on ? 1 : 0; },
    /** 0 just fired .. 1 ready to fire. */
    load(v) {
      if (v === full) return;
      full = v;
      ring.setAttribute('stroke-dashoffset', ROUND * (1 - v));
      ring.setAttribute('stroke', v < 1 ? '#e9b44c' : '#fff6df');
    },
    remove() { svg.remove(); },
  };
}
