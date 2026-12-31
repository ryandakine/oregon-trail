// What the player sees while the game waits for the server.
//
// This used to be a near-black cover over the whole screen, so the trail
// vanished for as long as the next event took to write. Now the picture stays:
// the wagon keeps rolling and one small line at the foot of the frame says what
// is going on. Quick answers show nothing at all.
//
// On the trail the line lets every tap through, so Hunt and Pause work during a
// wait. On any other screen a clear sheet holds taps until the answer is in: a
// choice already sent cannot be sent again. (Keys are held by the engine's lock.)

import { segmentForMiles } from './segments.mjs';

const SHOW_AFTER_MS = 1000; // a day that loads faster than this never flickers a line
const LINE_MS = 4000;
const LONG_MS = 12000;

// Which of the engine's trail lines suit each stretch (lib/segments.mjs ids).
const POOLS = {
  arc_prairie: 'prairie', arc_platte: 'river_valley', arc_bluffs: 'bluffs', arc_sweetwater: 'high_plains',
  arc_divide: 'mountains', arc_snake: 'desert', arc_blue_mtns: 'mountains', arc_willamette: 'forest',
};

/** The lines for one wait, in the order they show. `busy` is the engine's lock. */
export function waitLines(busy, miles = 0, flavor = {}) {
  if (busy === 'newspaper') return ['Setting the newspaper in type…', 'Inking the press…'];
  if (busy !== 'advance') return ['One moment…'];
  const pool = flavor[POOLS[segmentForMiles(miles).id]] || flavor.prairie || [];
  const start = pool.length ? Math.floor(miles) % pool.length : 0;
  return ['Writing what happens next…', ...pool.slice(start), ...pool.slice(0, start)];
}

/** The line to show `ms` into the wait. */
export function lineAt(lines, ms) {
  const n = Math.floor(Math.max(0, ms - SHOW_AFTER_MS) / LINE_MS);
  // Every other line comes back to what is going on, and a long wait says so.
  if (lines.length > 2 && ms >= LONG_MS && n % 2 === 1) return 'Still writing…';
  return lines[n % lines.length];
}

export function createWaitLine(engine) {
  const sheet = document.createElement('div');
  sheet.id = 'ai-loading';
  sheet.setAttribute('role', 'status');
  sheet.setAttribute('aria-live', 'polite');
  const line = document.createElement('p');
  sheet.appendChild(line);
  document.body.appendChild(sheet);

  let since = 0, tick = 0, lines = [];
  const show = () => {
    const ms = performance.now() - since;
    sheet.classList.toggle('through', engine.state === 'TRAVEL');
    if (ms < SHOW_AFTER_MS) return;
    const text = lineAt(lines, ms);
    if (line.textContent !== text) line.textContent = text;
    sheet.classList.add('shown');
    window.__zenHud?.notifyActivity?.(); // the controls stay lit while there is a wait to use them in
  };
  const end = () => {
    clearInterval(tick);
    tick = 0;
    sheet.classList.remove('on', 'shown', 'through');
    line.textContent = '';
  };
  const start = () => {
    end();
    since = performance.now();
    lines = waitLines(engine.busy, engine.milesTraveled, window.TRAIL_FLAVOR);
    sheet.classList.add('on');
    show();
    tick = setInterval(show, 100);
  };

  // The tone screen has its own line while the first day is made.
  engine.on('loading', (on) => (on && engine.state !== 'TONE' ? start() : end()));
  // The pause menu goes over the screen, and answers wait for it to close.
  engine.on('pauseChanged', ({ paused }) => sheet.classList.toggle('held', paused));
  // Never let it outlive a scene change or a failed call.
  engine.on('stateChange', end);
  engine.on('error', end);
  return sheet;
}
