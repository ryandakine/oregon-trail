import '../../public/engine.js';
import { SEGMENTS } from '../../public/lib/segments.mjs';
import { makeRenderer, journey, phases, loadArt } from '../../public/lib/overland.mjs';

// A travel viewer over display-only snapshots. Never start a real trip,
// request a story, set signedState, or advance the server simulation.
const calendar = ['05-18', '06-02', '06-19', '07-05', '07-17', '08-03', '08-28', '09-10'];
const supplies = [340, 307, 246, 289, 204, 188, 116, 82];
const skies = ['clear', 'rain', 'snow', 'dust'];
const el = (id) => document.getElementById(id);
const names = { bare_bones: 'Bare bones', night: 'Night', dusk: 'Dusk', day: 'Day', dawn: 'Dawn' };
const pretty = (s) => names[s] || s[0].toUpperCase() + s.slice(1);
const engine = window.engine;
const view = document.querySelector('canvas');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let route = 0,
  state,
  paused = false,
  elapsed = 0,
  paint;
function fit() {
  const width = Math.max(640, Math.min(1920, Math.ceil(view.clientWidth * (window.devicePixelRatio || 1))));
  const height = Math.round((width * 9) / 16);
  const changed = view.width !== width || view.height !== height;
  if (view.width !== width) view.width = width;
  if (view.height !== height) view.height = height;
  if (changed && paint && state) paint({ ...state, paused, reduced: reduced.matches }, 0);
}
function refresh() {
  el('pace').querySelector('strong').textContent = pretty(state.pace);
  el('rations').querySelector('strong').textContent = pretty(engine.pendingRations || 'filling');
  el('time').textContent = pretty(state.phase);
  el('weather').textContent = pretty(state.weather);
  el('pause').textContent = paused ? 'Resume' : 'Pause';
  el('pause').setAttribute('aria-pressed', String(paused));
}
function go(step) {
  route = (route + step + SEGMENTS.length) % SEGMENTS.length;
  const segment = SEGMENTS[route];
  const mile = Math.floor((segment.mileStart + segment.mileEnd) / 2);
  const date = '1848-' + calendar[route];
  state = journey({ milesTraveled: mile, currentDate: date, pendingPace: engine.pendingPace });
  state.phase = ['day', 'day', 'dusk', 'dawn', 'day', 'dusk', 'night', 'day'][route];
  state.weather = ['clear', 'rain', 'clear', 'clear', 'snow', 'dust', 'rain', 'clear'][route];
  el('location').textContent = state.name;
  el('mile').textContent = 'Travel preview · Mile ' + mile.toLocaleString('en-US');
  el('date').textContent = engine.formatDate(date);
  el('food').textContent = supplies[route];
  elapsed = 0;
  refresh();
}
const cycle = (list, item) => list[(list.indexOf(item) + 1) % list.length];
function toggle() {
  paused = !paused;
  refresh();
}
function daylight() {
  state.phase = cycle(phases, state.phase);
  elapsed = 0;
  refresh();
}
const actions = {
  previous: () => go(-1),
  next: () => go(1),
  time: daylight,
  weather: () => {
    state.weather = cycle(skies, state.weather);
    refresh();
  },
  pace: () => {
    engine.changePace(cycle(['steady', 'strenuous', 'grueling'], state.pace));
    state.pace = engine.pendingPace;
    refresh();
  },
  rations: () => {
    engine.changeRations(cycle(['filling', 'meager', 'bare_bones'], engine.pendingRations || 'filling'));
    refresh();
  },
  pause: toggle,
};
async function boot() {
  const images = await loadArt((id) => sources[id]);
  paint = makeRenderer(view, images);
  await document.fonts.ready;
  fit();
  go(0);
  for (const [id, action] of Object.entries(actions)) el(id).addEventListener('click', action);
  window.addEventListener('resize', fit);
  const isInteractive = (node) => {
    if (!node) return false;
    if (typeof node.closest === 'function') {
      return Boolean(
        node.closest('button, a[href], input, select, textarea, summary, [role="button"], [contenteditable="true"]')
      );
    }
    const tag = String(node.tagName || '').toUpperCase();
    return ['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY'].includes(tag);
  };
  window.addEventListener('keydown', (e) => {
    if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.code === 'ArrowRight') go(1);
    else if (e.code === 'ArrowLeft') go(-1);
    else if (e.code === 'Space') {
      if (isInteractive(e.target) || isInteractive(document.activeElement)) return;
      e.preventDefault();
      toggle();
    }
  });
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!paused && !reduced.matches) {
      elapsed += dt;
      if (elapsed >= 24) daylight();
    }
    paint({ ...state, paused, reduced: reduced.matches }, dt);
    requestAnimationFrame(frame);
  }
  frame(last);
  document.body.dataset.ready = 'true';
}
boot().catch((error) => {
  el('loading').textContent = 'Artwork could not load. Reopen the local preview.';
  console.error(error);
});
