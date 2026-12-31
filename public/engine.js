/* ═══════════════════════════════════════════════════
   Oregon Trail AI — Game Engine
   Display layer only. Server handles all simulation.
   ═══════════════════════════════════════════════════ */

// ── Store Prices (hardcoded fallback, server is source of truth) ───

let STORE_PRICES = {
  food:        { price_cents: 30,   unit_amount: 10, unit_label: '10 lbs',    tooltip: '200 lbs per person for the full journey' },
  oxen:        { price_cents: 5000, unit_amount: 2,  unit_label: '1 yoke (2)', tooltip: '6 minimum (3 yoke) to pull a loaded wagon' },
  clothing:    { price_cents: 300,  unit_amount: 1,  unit_label: '1 set',     tooltip: 'Essential for mountain crossings' },
  ammo:        { price_cents: 200,  unit_amount: 20, unit_label: '20 rounds', tooltip: 'For hunting and defense' },
  spare_parts: { price_cents: 200,  unit_amount: 1,  unit_label: '1 part',    tooltip: 'Broken axles and tongues can strand you' },
  medicine:    { price_cents: 100,  unit_amount: 3,  unit_label: '3 doses',   tooltip: 'Reduces disease mortality by half' },
};
let _pricesFetched = false;

const STARTING_MONEY = {
  farmer: 400_00,
  carpenter: 800_00,
  banker: 1600_00,
};

const RECOMMENDED_PURCHASES = {
  farmer:    { food: 20, oxen: 2, clothing: 5, ammo: 5, spare_parts: 2, medicine: 2 },
  carpenter: { food: 30, oxen: 2, clothing: 5, ammo: 8, spare_parts: 3, medicine: 3 },
  banker:    { food: 40, oxen: 3, clothing: 5, ammo: 10, spare_parts: 4, medicine: 5 },
};

// ── Weekly Challenge Info (mirrors server) ───────
const CHALLENGE_INFO = {
  half_rations: { name: 'Half Rations', desc: 'Start with 50% less money. Budget wisely.' },
  speed_run: { name: 'Speed Run', desc: 'Grueling pace only. No slowing down.' },
  pacifist: { name: 'Pacifist Run', desc: 'No ammunition. No hunting. Live off the land.' },
  bare_bones: { name: 'Bare Bones', desc: 'Bare bones rations only. Every pound counts.' },
  nightmare: { name: 'Nightmare Trail', desc: 'Psychological horror tier forced. The trail shows no mercy.' },
  penny_pinch: { name: 'Penny Pincher', desc: 'Start with only 25% of normal funds.' },
  starvation_march: { name: 'Starvation March', desc: 'Grueling pace, meager rations. Pure survival.' },
  iron_man: { name: 'Iron Man', desc: 'No medicine allowed. Pray you stay healthy.' },
  rich_fool: { name: 'Rich Fool', desc: 'Banker funds, but horror tier forced.' },
  minimalist: { name: 'Minimalist', desc: '60% money, no spare parts.' },
};

// ── Micro-flavor text pools ──────────────────────

const TRAIL_FLAVOR = {
  prairie: [
    'The grass sea stretches unbroken to the horizon.',
    'Prairie dogs watch from their mounds as the wagon passes.',
    'Wind bends the bluestem flat against the earth.',
    'A hawk circles lazily overhead.',
    'The wagon wheels leave twin furrows in the virgin sod.',
  ],
  river_valley: [
    'Cottonwoods line the banks, their leaves catching the light.',
    'The river murmurs beside the trail.',
    'Mosquitoes rise in clouds from the standing water.',
    'Willows trail their fingers in the current.',
  ],
  bluffs: [
    'The bluffs rise like broken teeth against the sky.',
    'Erosion has carved strange shapes in the sandstone.',
    'The trail narrows between walls of pale rock.',
  ],
  high_plains: [
    'Nothing moves on the high plains but dust.',
    'The air is thin and dry. Lips crack.',
    'Antelope watch from a ridge, then vanish.',
    'The sky is enormous here.',
  ],
  mountains: [
    'The grade steepens. The oxen labor.',
    'Pine forests close in around the trail.',
    'Snow lingers in the north-facing draws.',
    'Rock cairns mark where others have passed.',
  ],
  desert: [
    'Alkali dust coats everything white.',
    'The water barrel is running low.',
    'Sagebrush and silence.',
    'Bones of oxen bleach beside the trail.',
  ],
  forest: [
    'Douglas fir towers overhead, blocking the sun.',
    'The trail is soft with fallen needles.',
    'A creek runs clear over mossy stones.',
  ],
  canyon: [
    'The canyon walls echo every sound back.',
    'The trail switchbacks down the rocky grade.',
    'Loose scree clatters under the wheels.',
  ],
};

const WEATHER_FLAVOR = {
  clear: ['Clear skies and fair weather.', 'The sun beats down on the train.'],
  cloudy: ['Clouds pile up along the horizon.', 'Overcast skies keep the heat down.'],
  rain: ['Rain drums on the wagon canvas.', 'The trail turns to mud.', 'Everyone huddles under wet blankets.'],
  storm: ['Thunder rolls across the plains.', 'Lightning splits the sky.', 'The oxen are uneasy in the storm.'],
  snow: ['Snow falls silently on the trail.', 'The world goes white and quiet.'],
  dust: ['Dust fills the air thick enough to taste.', 'Handkerchiefs over mouths.'],
};

// ── Daily Trail (Wordle-style daily seed) ────────

const DAILY_EPOCH = new Date('2026-04-13T00:00:00Z');

function mulberry32(a) {
  return function() {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    var t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function getDailyTrailNumber() {
  return Math.floor((Date.now() - DAILY_EPOCH.getTime()) / 86400000) + 1;
}

function getDailySeed() {
  const now = new Date();
  return now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
}

function getDailyCompletion() {
  const num = getDailyTrailNumber();
  try {
    const raw = localStorage.getItem('ot_daily_' + num);
    return raw ? JSON.parse(raw) : null;
  } catch (_) { return null; }
}

function saveDailyCompletion(result) {
  const num = getDailyTrailNumber();
  try {
    localStorage.setItem('ot_daily_' + num, JSON.stringify(result));
  } catch (_) {}
}

function getDailyStats() {
  let streak = 0;
  let totalDaily = 0;
  try {
    const today = getDailyTrailNumber();
    for (let day = today; day >= 1; day--) {
      const raw = localStorage.getItem('ot_daily_' + day);
      if (!raw) break;
      const parsed = JSON.parse(raw);
      if (!parsed?.completed) break;
      streak++;
    }
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !/^ot_daily_\d+$/.test(key)) continue;
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (parsed?.completed) totalDaily++;
    }
  } catch (_) {}
  return { streak, totalDaily };
}

// ── Run Medals (deterministic, localStorage-only) ─────────

const RUN_MEDALS = [
  { id: 'survivor', label: 'Oregon Survivor' },
  { id: 'zero_losses', label: 'Zero Losses' },
  { id: 'farmers_grit', label: "Farmer's Grit" },
  { id: 'into_the_abyss', label: 'Into the Abyss' },
  { id: 'daily_streak', label: 'Trail Regular' },
];

function computeRunMedals(state, opts = {}) {
  const members = state?.party?.members || [];
  const totalMembers = members.length || 5;
  const aliveCount = members.filter(m => m.alive).length;
  const miles = state?.position?.miles_traveled || 0;
  const arrived = opts.arrived !== undefined
    ? Boolean(opts.arrived)
    : opts.survived !== undefined
      ? Boolean(opts.survived && aliveCount > 0)
      : Boolean(state?.position?.arrived || (miles >= 1764 && aliveCount > 0));
  const survivedArrival = arrived && aliveCount > 0;
  const profession = opts.profession ?? state?.party?.profession ?? state?.settings?.profession ?? null;
  const tone = opts.tone ?? state?.settings?.tone_tier ?? state?.simulation?.tone_tier ?? null;
  const dailyStats = getDailyStats();
  const dailyStreak = Math.max(opts.dailyStreak ?? 0, dailyStats.streak);
  const dailyRuns = Math.max(opts.dailyRuns ?? 0, dailyStats.totalDaily);

  const earned = [];
  if (survivedArrival) earned.push(RUN_MEDALS[0]);
  if (survivedArrival && totalMembers >= 5 && aliveCount === totalMembers) earned.push(RUN_MEDALS[1]);
  if (survivedArrival && profession === 'farmer') earned.push(RUN_MEDALS[2]);
  if (survivedArrival && tone === 'high') earned.push(RUN_MEDALS[3]);
  if (dailyStreak >= 3 || dailyRuns >= 3) earned.push(RUN_MEDALS[4]);
  return earned;
}

// ── Meta-progression (localStorage, zero backend) ─────────
// Persists across runs so the title screen can show a "Best: … · N runs"
// line and what's still unbeaten. No backend, no signed state — pure local
// bragging-rights tracking. (IMPROVEMENT_ROADMAP §1.4)

const META_KEY = 'ot_meta';
const TRAVEL_SPEED_KEY = 'ot_travel_speed';

function normalizeTravelSpeed(speed) {
  return Number(speed) >= 2 ? 2 : 1;
}

function loadTravelSpeed() {
  try {
    const raw = localStorage.getItem(TRAVEL_SPEED_KEY);
    if (raw == null) return 1;
    return normalizeTravelSpeed(raw);
  } catch (_) {
    return 1;
  }
}

function defaultMeta() {
  return {
    runs: 0,
    furthestMile: 0,
    bestSurvivors: 0,
    tonesCleared: {},        // { low: true, medium: true, high: true }
    professionsCleared: {},  // { farmer: true, ... }
    bitterPathDiscovered: false,
    medals: [],
  };
}

function loadMeta() {
  try {
    const raw = localStorage.getItem(META_KEY);
    if (!raw) return defaultMeta();
    const parsed = JSON.parse(raw);
    // Merge over defaults so a meta blob from an older shape never throws on
    // a missing field.
    return { ...defaultMeta(), ...parsed,
      tonesCleared: { ...(parsed.tonesCleared || {}) },
      professionsCleared: { ...(parsed.professionsCleared || {}) },
      medals: Array.isArray(parsed.medals) ? [...new Set(parsed.medals)] : [],
    };
  } catch (_) {
    return defaultMeta();
  }
}

function saveMeta(meta) {
  try {
    localStorage.setItem(META_KEY, JSON.stringify(meta));
  } catch (_) {}
}

// ── Pacing ───────────────────────────────────────
// The travel scene carries every piece of art in the game, and the auto-advance
// loop used to fire again 200-400ms after each response — a measured 0.3% of
// playtime on screen, so the game read as a chain of text panels. These are the
// dwell beats the wagon actually rolls for before the next /api/advance.
const TRAVEL_DWELL_MS = 3600;        // returning to the trail (post event/river/landmark)
const TRAVEL_DWELL_REPEAT_MS = 3000; // routine beat, nothing new to read
const TRAVEL_DWELL_READ_MS = 3800;   // routine beat with floating text on screen

// Result beats (choice outcome, river crossing) are dismissed by the player via
// a Continue button in the scene. This is only the safety net for a beat nothing
// ever acknowledges (scene torn down mid-flight) — long enough that a reading
// player never trips it, short enough that the run can't strand in EVENT/RIVER.
const RESULT_BEAT_MAX_MS = 60000;

// The browser gives up on a call after this long. The server answers a slow
// model within about ten seconds, so this only ends a connection that died.
const API_TIMEOUT_MS = 30000;
const DAY_RETRY_MS = 1500; // before a day that failed to load is asked for again
const BUSY_RECHECK_MS = 400; // a day due while another call is out waits this long

const LEDGER_ROUND = (n) => Math.round(n * 100) / 100;
const LEDGER_UNITS = {
  food: ['lb food', 'lbs food'], ammo: ['round', 'rounds'], oxen: ['ox', 'oxen'],
  clothing: ['set of clothing', 'sets of clothing'], spare_parts: ['spare part', 'spare parts'],
  medicine: ['dose of medicine', 'doses of medicine'], health: ['health', 'health'],
};

const DELTA_KEYS = ['food', 'ammo', 'money', 'oxen', 'clothing', 'spare_parts', 'medicine'];
const DELTA_LABELS = {
  food: 'Food', ammo: 'Ammo', money: 'Money', oxen: 'Oxen',
  clothing: 'Clothing', spare_parts: 'Spare parts', medicine: 'Medicine',
  health: 'Health',
};

// ── GameEngine Class ─────────────────────────────

class GameEngine {
  constructor() {
    this.state = 'TITLE';
    this.signedState = null;
    this.shareInfo = null;
    this.currentEvent = null;
    this.currentBitterPath = null;
    this.currentBitterPathMeta = null;
    this._resolvingBitterPath = false;
    this.rumor = null;
    // Every change to a supply or to someone's health this run: {date, cause,
    // item, member?, delta, total}. The server writes the entries.
    this.ledger = [];
    this._ledgerShown = 0;
    this.listeners = {};
    this.apiBase = 'https://oregon-trail-api.trails710.workers.dev';
    this.fullJournal = [];
    this.profession = null;
    this.leaderName = null;
    this.memberNames = null;
    this.pendingPace = null;
    this.pendingRations = null;
    this._advancePaused = false;
    this._advanceTimer = null;
    this._resultBeat = null;
    // The player's pause. _advancePaused above is the narrower "no new travel
    // day": hunting sets it too.
    this.paused = false;
    this._timers = new Set();
    this._heldAnswers = [];
    this._busy = null; // the action that is out, { name }, or null
    this._run = 0;     // counts games: an answer to an earlier one never arrives
    this.hunt = null;  // the open hunt: { field, signed } (lib/hunt-field.mjs)
    this.activeChallenge = null;
    this.dailyMode = false;
    this.dailyPractice = false;
    this.dailyTrailNumber = 0;
    this.dailyRng = null;
    this.travelSpeed = loadTravelSpeed();
    this.llmProvider = null;
    this.lastLlmProvider = null;
  }

  // ── Travel Speed ────────────────────────────

  setTravelSpeed(speed) {
    const next = normalizeTravelSpeed(speed);
    this.travelSpeed = next;
    try {
      localStorage.setItem(TRAVEL_SPEED_KEY, String(next));
    } catch (_) {}
    this.emit('travelSpeedChanged', { speed: next });
    return next;
  }

  // ── Challenge ───────────────────────────────

  activateChallenge(challengeId) {
    this.activeChallenge = challengeId;
  }

  static getCurrentChallengeId() {
    const idx = Math.floor(Date.now() / 604800000) % Object.keys(CHALLENGE_INFO).length;
    return Object.keys(CHALLENGE_INFO)[idx];
  }

  // ── Daily Trail ───────────────────────────

  startDailyTrail(opts = {}) {
    this.dailyMode = true;
    this.dailyPractice = Boolean(opts?.practice || getDailyCompletion()?.completed);
    this.dailyTrailNumber = getDailyTrailNumber();
    this.dailyRng = mulberry32(getDailySeed());
  }

  completeDailyTrail() {
    if (!this.dailyMode) return;
    const existing = getDailyCompletion();
    if (existing?.completed) {
      return existing;
    }
    const gs = this.gameState;
    const alive = gs?.party?.members?.filter(m => m.alive)?.length || 0;
    const total = gs?.party?.members?.length || 5;
    const miles = this.milesTraveled || 0;
    const survived = alive > 0;
    const result = { completed: true, survived, alive, total, miles, date: new Date().toISOString() };
    saveDailyCompletion(result);
    return result;
  }

  // Wordle-style emoji trail strip \u2014 one glyph per major landmark across the
  // full 1764-mile route. The shareable pattern is the mechanic that made
  // Wordle viral: glanceable, spoiler-free, copy-pasteable. (ROADMAP \u00a72)
  //   \u2b1c landmark passed alive   \ud83e\udea6 a party member died at/near it
  //   \u2b1b never reached            \u2620\ufe0f total wipe (appended)   \ud83c\udfde\ufe0f arrival
  getDailyTrailStrip() {
    const LANDMARK_MILES = [319, 554, 640, 838, 914, 1150, 1400, 1630, 1764];
    const miles = this.milesTraveled || 0;
    const deaths = this.deaths || [];
    // Bucket each death to its nearest landmark by mile so a glyph shows where
    // the party started losing people. Death entries may lack a mile field; if
    // so they fall to the segment the party had reached.
    const deathMiles = deaths
      .map(d => (typeof d.mile === 'number' ? d.mile : null))
      .filter(m => m !== null);
    let prev = 0;
    const strip = LANDMARK_MILES.map((lm) => {
      let glyph;
      if (miles >= lm) {
        const lostHere = deathMiles.some(dm => dm > prev && dm <= lm);
        glyph = lostHere ? '\u{1FAA6}' : '\u2b1c'; // \ud83e\udea6 grave : \u2b1c white
      } else {
        glyph = '\u2b1b'; // \u2b1b never reached
      }
      prev = lm;
      return glyph;
    }).join('');
    const alive = this.aliveMembers?.length || 0;
    const arrived = this.gameState?.position?.arrived || (miles >= 1764 && alive > 0);
    const suffix = alive === 0 ? '\u2620\ufe0f' : arrived ? '\u{1F3DE}\ufe0f' : '';
    return strip + suffix;
  }

  getDailyShareText() {
    const num = this.dailyTrailNumber || getDailyTrailNumber();
    const gs = this.gameState;
    const alive = gs?.party?.members?.filter(m => m.alive)?.length || 0;
    const total = gs?.party?.members?.length || 5;
    const miles = this.milesTraveled || 0;
    const startDate = new Date('1848-04-15');
    const curDate = gs?.position?.date ? new Date(gs.position.date) : startDate;
    const days = Math.max(0, Math.round((curDate - startDate) / 86400000));
    const strip = this.getDailyTrailStrip();

    if (alive === 0) {
      return `Daily Trail #${num} \u2014 Party wiped \u{1F480}\n${strip}\n${miles} miles | ${days} days\ntrail.osi-cyber.com`;
    }
    if (alive === total) {
      return `Daily Trail #${num} \u2014 All survived! \u{1F389}\n${strip}\n${miles} miles | ${days} days\ntrail.osi-cyber.com`;
    }
    return `Daily Trail #${num} \u2014 ${alive}/${total} survived \u{1FAA6}\n${strip}\n${miles} miles | ${days} days\ntrail.osi-cyber.com`;
  }

  static getDailyCompletion() {
    return getDailyCompletion();
  }

  static getDailyTrailNumber() {
    return getDailyTrailNumber();
  }

  // ── Meta-progression ──────────────────────────

  static getMeta() {
    return loadMeta();
  }

  static computeRunMedals(state, opts) {
    return computeRunMedals(state, opts);
  }

  computeRunMedals(opts = {}) {
    return computeRunMedals(this.gameState, {
      profession: this.profession,
      tone: this.tone,
      ...opts,
    });
  }

  // One-line title-screen summary, e.g.
  //   "Best: 847 mi · 12 runs · Horror not yet survived"
  // before any run: "No runs yet — the trail awaits".
  static getMetaSummary() {
    const m = loadMeta();
    if (!m.runs) return 'No runs yet — the trail awaits';
    const parts = [`Best: ${m.furthestMile} mi`, `${m.runs} run${m.runs === 1 ? '' : 's'}`];
    if (!m.tonesCleared.high) {
      parts.push('Horror not yet survived');
    } else if (m.bestSurvivors > 0) {
      parts.push(`Most survivors: ${m.bestSurvivors}`);
    }
    const medalCount = Array.isArray(m.medals) ? m.medals.length : 0;
    if (medalCount > 0) {
      parts.push(`${medalCount} medal${medalCount === 1 ? '' : 's'}`);
    }
    return parts.join(' · ');
  }

  // Update the persisted meta blob from the current run's end state. Called on
  // arrival (survived) and wipe (everyone dead). "Cleared" a tone/profession =
  // reached Oregon City with at least one survivor.
  recordRunOutcome(survived) {
    const meta = loadMeta();
    meta.runs += 1;
    meta.furthestMile = Math.max(meta.furthestMile, this.milesTraveled || 0);
    const survivors = this.aliveMembers?.length || 0;
    meta.bestSurvivors = Math.max(meta.bestSurvivors, survivors);
    if (this.gameState?.simulation?.bitter_path_taken &&
        this.gameState.simulation.bitter_path_taken !== 'none') {
      meta.bitterPathDiscovered = true;
    }
    if (survived && survivors > 0) {
      const tier = this.tone;
      if (tier) meta.tonesCleared[tier] = true;
      if (this.profession) meta.professionsCleared[this.profession] = true;
    }
    const runMedals = this.computeRunMedals({ survived });
    const medalSet = new Set(Array.isArray(meta.medals) ? meta.medals : []);
    for (const medal of runMedals) medalSet.add(medal.id);
    meta.medals = [...medalSet];
    saveMeta(meta);
    return meta;
  }

  // ── Run Save/Restore (localStorage) ────────

  // Lazy-fetch prices from server before store scene (hardcoded fallback if fails)
  async _fetchPrices() {
    if (_pricesFetched) return;
    try {
      const res = await fetch(this.apiBase + '/api/prices', { signal: AbortSignal.timeout?.(5000) });
      if (res.ok) {
        const data = await res.json();
        if (data.prices) { STORE_PRICES = data.prices; _pricesFetched = true; }
      }
    } catch (_) { /* use hardcoded fallback */ }
  }

  _saveRun() {
    if (!this.signedState) return;
    try {
      localStorage.setItem('ot_saved_run', JSON.stringify({
        signedState: this.signedState,
        profession: this.profession,
        leaderName: this.leaderName,
        memberNames: this.memberNames,
        fullJournal: this.fullJournal,
        ledger: this.ledger,
        ledgerShown: this._ledgerShown,
        activeChallenge: this.activeChallenge,
        currentEvent: this.currentEvent,
        currentRiver: this.currentRiver,
        currentLandmark: this.currentLandmark,
        currentBitterPath: this.currentBitterPath,
        currentBitterPathMeta: this.currentBitterPathMeta,
        dailyMode: this.dailyMode,
        dailyTrailNumber: this.dailyTrailNumber,
      }));
    } catch (_) {}
  }

  _clearSavedRun() {
    try {
      localStorage.removeItem('ot_saved_run');
    } catch (_) {}
  }

  _loadSavedRun() {
    try {
      const raw = localStorage.getItem('ot_saved_run');
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }

  getResumeScene() {
    if (this.currentBitterPath) return 'BITTER_PATH';
    if (this.currentEvent) return 'EVENT';
    if (this.currentRiver) return 'RIVER';
    if (this.currentLandmark) return 'LANDMARK';
    return 'TRAVEL';
  }

  // ── Event Emitter ────────────────────────────

  on(event, fn) {
    (this.listeners[event] ||= []).push(fn);
  }

  emit(event, data) {
    (this.listeners[event] || []).forEach(fn => fn(data));
  }

  off(event, fn) {
    if (!this.listeners[event]) return;
    this.listeners[event] = this.listeners[event].filter(f => f !== fn);
  }

  offAll(event) {
    delete this.listeners[event];
  }

  // ── State Machine ────────────────────────────

  async init() {
    // Restore journal from localStorage if present
    try {
      const saved = localStorage.getItem('ot_journal');
      if (saved) this.fullJournal = JSON.parse(saved);
    } catch (_) { /* ignore */ }

    this._savedRunData = this._loadSavedRun();
    this.transition('TITLE');
  }

  transition(to, data) {
    const from = this.state;
    this.state = to;
    const show = () => this.emit('stateChange', { from, to, data });
    // lib/curtain.mjs dims the old screen first; without it the change is instant.
    if (this.curtain && from) this.curtain(show);
    else show();
  }

  // ── API Helpers ──────────────────────────────

  // Every action sends the state it starts from and gets the next one back, so
  // two at once would undo each other. While one is out, others do nothing.
  // Travel days have their own flag, _advancing.
  async _oneAtATime(name, act) {
    if (this.busy) return undefined;
    const mine = this._busy = { name };
    try {
      return await act();
    } finally {
      if (this._busy === mine) this._busy = null;
    }
  }

  // The name of the call that is out ('advance', 'hunt', 'camp'...), or null.
  get busy() { return this._busy?.name || (this._advancing ? 'advance' : null); }

  // While the game is paused, server answers (and errors) wait here, so nothing
  // the player sees changes until they resume. whilePaused is for the actions
  // offered on the pause menu itself.
  // An answer to a run the player has since abandoned never arrives.
  async api(endpoint, body, { whilePaused = false } = {}) {
    const run = this._run;
    try {
      return await this._request(endpoint, body);
    } finally {
      while (this.paused && !whilePaused) await new Promise((go) => this._heldAnswers.push(go));
      if (run !== this._run) await new Promise(() => {});
    }
  }

  async _request(endpoint, body) {
    const headers = { 'Content-Type': 'application/json' };
    let storedProvider = null;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        storedProvider = window.localStorage.getItem('oregon_llm_provider');
      }
    } catch (_) {
      // Storage access blocked or denied (e.g. privacy sandbox, private browsing)
    }
    const queryProvider =
      typeof window !== 'undefined' && window.location
        ? new URLSearchParams(window.location.search).get('llm')
        : null;
    const llmChoice = this.llmProvider || queryProvider || storedProvider;
    if (llmChoice) {
      headers['X-LLM-Provider'] = llmChoice;
    }

    const giveUp = new AbortController();
    const timer = setTimeout(() => giveUp.abort(), API_TIMEOUT_MS);
    let data;
    try {
      const res = await fetch(this.apiBase + endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: giveUp.signal,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'unknown' }));
        throw Object.assign(new Error(err.error || `api_error_${res.status}`), { status: res.status });
      }
      data = await res.json();
    } catch (e) {
      if (giveUp.signal.aborted) throw new Error('timeout');
      throw e;
    } finally {
      clearTimeout(timer);
    }
    if (data && data.llm_provider) {
      this.lastLlmProvider = data.llm_provider;
      console.log(`[OregonTrail AI] Event powered by: ${data.llm_provider}`);
    }
    return data;
  }

  // ── Ledger ───────────────────────────────────

  // The only way a server answer becomes the current state. Its ledger entries
  // are added, then checked against the totals the player sees: a change the
  // entries don't cover gets an entry of its own, so the two always agree.
  _accept(res, cause) {
    const was = this.signedState ? this._totals() : null;
    this.signedState = res.signed_state;
    if (was) {
      const running = { ...was };
      for (const entry of res.ledger || []) {
        this.ledger.push(entry);
        running[entry.item === 'health' ? `health:${entry.person}` : entry.item] += entry.delta;
      }
      // An older server sends no entries; then all we know is what was asked for.
      const why = res.ledger ? 'Unexplained change' : cause;
      for (const [key, total] of Object.entries(this._totals())) {
        const delta = LEDGER_ROUND(total - (running[key] ?? total));
        if (Math.abs(delta) < 0.05) continue;
        const [item, person] = key.split(':');
        const who = person ? { person: Number(person), member: this.party.members[person].name } : {};
        this.ledger.push({ date: this.currentDate, cause: why, item, ...who, delta, total: LEDGER_ROUND(total) });
        if (res.ledger) console.warn('ledger_mismatch', key, delta);
      }
    }
    this.emit('ledgerChanged');
  }

  _totals() {
    const out = {};
    for (const key of DELTA_KEYS) out[key] = this.supplies?.[key] ?? 0;
    (this.party?.members || []).forEach((m, i) => { out[`health:${i}`] = m.health; });
    return out;
  }

  resetLedger(entries = [], shown = entries.length) {
    this.ledger = entries;
    this._ledgerShown = shown;
  }

  // "+25 lbs food", "−$1.00", "−10 rounds"
  formatChange(item, delta) {
    return `${delta > 0 ? '+' : '−'}${this.formatAmount(item, Math.abs(delta))}`;
  }

  formatAmount(item, n) {
    if (item === 'money') return this.formatMoney(n);
    const shown = this.formatCount(n);
    return `${shown} ${LEDGER_UNITS[item][shown === '1' ? 0 : 1]}`;
  }

  // A running total. The status bar and the ledger both print it this way.
  formatTotal(item, n) {
    if (item === 'money') return this.formatMoney(n);
    return item === 'food' ? `${this.formatCount(n)} lbs` : this.formatCount(n);
  }

  // Rations come out in fractions of a pound; show one decimal at most.
  formatCount(n) {
    return String(Math.round((n ?? 0) * 10) / 10);
  }

  // What moved since the last result the player was shown, one line per supply:
  // "Trade: +25 lbs food. Trail rations: −15 lbs food. Total: 490 lbs."
  takeLedgerLines() {
    const fresh = this.ledger.slice(this._ledgerShown);
    this._ledgerShown = this.ledger.length;
    this._saveRun();
    return DELTA_KEYS.flatMap((item) => {
      const byCause = new Map();
      for (const e of fresh) if (e.item === item) byCause.set(e.cause, (byCause.get(e.cause) || 0) + e.delta);
      if (!byCause.size) return [];
      const steps = [...byCause].map(([cause, delta]) => `${cause}: ${this.formatChange(item, delta)}`);
      return [`${steps.join('. ')}. Total: ${this.formatTotal(item, this.supplies[item])}.`];
    });
  }

  // ── Game State Accessors ─────────────────────

  get gameState() {
    return this.signedState?.state || null;
  }

  get party() {
    return this.gameState?.party || null;
  }

  get supplies() {
    return this.gameState?.supplies || null;
  }

  get position() {
    return this.gameState?.position || null;
  }

  get settings() {
    return this.gameState?.settings || null;
  }

  get deaths() {
    return this.gameState?.deaths || [];
  }

  get aliveMembers() {
    return (this.party?.members || []).filter(m => m.alive);
  }

  get deadMembers() {
    return (this.party?.members || []).filter(m => !m.alive);
  }

  get currentDate() {
    return this.position?.date || '1848-04-15';
  }

  get milesTraveled() {
    return this.position?.miles_traveled || 0;
  }

  get tone() {
    // tone_tier lives on Settings (worker/src/types.ts), NOT simulation — reading
    // simulation.tone_tier silently returned 'medium' for every run (fixed 2026-08-21).
    return this.gameState?.settings?.tone_tier ?? 'medium';
  }

  formatDate(dateStr) {
    const d = new Date(dateStr + 'T00:00:00');
    if (isNaN(d.getTime())) return String(dateStr ?? ''); // never emit "undefined NaN, NaN"
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  }

  formatMoney(cents) {
    return '$' + (cents / 100).toFixed(2);
  }

  // ── Actions ──────────────────────────────────

  selectProfession(p) {
    this.profession = p;
    this.transition('NAMES');
  }

  submitNames(leader, members) {
    this.leaderName = leader;
    this.memberNames = members;
    this.transition('TONE');
  }

  selectTone(tier) {
    return this._oneAtATime('start', () => this._selectTone(tier));
  }

  async _selectTone(tier) {
    this.emit('loading', true);
    try {
      const body = {
        leader_name: this.leaderName,
        member_names: this.memberNames,
        profession: this.profession,
        tone_tier: tier,
      };
      if (this.activeChallenge) body.challenge_id = this.activeChallenge;

      const res = await this.api('/api/start', body);
      this.signedState = null;
      this.resetLedger();
      this._accept(res, 'Setting out');
      this.rumor = res.rumor || null;
      this.fullJournal = [];
      try {
        localStorage.removeItem('ot_journal');
      } catch (_) {}
      this._saveRun();
      this.track('run_started', { tone: tier, profession: this.profession, daily: this.dailyMode });
      this.emit('loading', false);
      const run = this._run;
      await this._fetchPrices();
      if (run !== this._run) return; // restarted meanwhile
      this.transition('STORE', { rumor: this.rumor });
    } catch (e) {
      this.emit('loading', false);
      this.emit('error', { message: e.message, recoverable: true });
    }
  }

  purchaseSupplies(purchases) {
    return this._oneAtATime('store', () => this._purchaseSupplies(purchases));
  }

  async _purchaseSupplies(purchases) {
    this.emit('loading', true);
    try {
      const res = await this.api('/api/store', {
        signed_state: this.signedState,
        purchases,
      });
      this._accept(res, 'Bought at the general store');
      this._ledgerShown = this.ledger.length; // the player has just added this up
      this._saveRun();
      this.emit('loading', false);
      this.transition('TRAVEL');
    } catch (e) {
      this.emit('loading', false);
      this.emit('error', { message: e.message, recoverable: true });
    }
  }

  async advance() {
    if (this.paused || this._advancePaused || this._advancing) return;
    // Camp was asked for on the pause menu and is still on its way.
    if (this._busy) { this.queueAdvance(BUSY_RECHECK_MS); return; }
    // Invariant 3.4: the server rejects /api/advance while an event is
    // unresolved. With a dwell timer in the loop there is now a window where a
    // queued advance could outlive an unresolved event — never fire it. If the
    // event body is still in hand, route back to it instead of stalling on a
    // timer that will never be re-armed.
    if (this.gameState?.simulation?.pending_event_hash) {
      if (this.currentEvent && this.state !== 'EVENT') {
        this.transition('EVENT', this.currentEvent);
      } else if (!this.currentEvent) {
        this.emit('error', { message: 'resolve_pending_event', recoverable: true });
      }
      return;
    }
    this.cancelQueuedAdvance();
    this._advancing = true;
    this.emit('loading', true);
    try {
      const body = { signed_state: this.signedState };
      if (this.pendingPace) body.pace = this.pendingPace;
      if (this.pendingRations) body.rations = this.pendingRations;

      const res = await this._loadDay(body);
      this._accept(res, 'On the trail');
      // Unless the player changed them again while this day was loading.
      if (this.pendingPace === body.pace) this.pendingPace = null;
      if (this.pendingRations === body.rations) this.pendingRations = null;

      // Phase 2 share stub: terminal advances (arrival/wipe) carry a
      // server-issued share object {url, score, challenge_id} for the /r/<id>
      // result page. Pinned capture point #1 (PHASE2_BIG_BETS_PLAN).
      if (res.share) this.shareInfo = res.share;

      // Save journal entries to local backup
      if (res.summaries) {
        for (const summary of res.summaries) {
          for (const evt of (summary.events || [])) {
            this.fullJournal.push(evt);
          }
        }
        try {
          localStorage.setItem('ot_journal', JSON.stringify(this.fullJournal));
        } catch (_) {}
      }

      this.emit('loading', false);
      this.emit('daysAdvanced', {
        summaries: res.summaries || [],
        days: res.days_advanced || 0,
      });

      // Handle trigger — _saveRun() after trigger data assigned
      switch (res.trigger) {
        case 'event':
          this.currentEvent = res.trigger_data;
          this._saveRun();
          this.transition('EVENT', res.trigger_data);
          break;
        case 'bitter_path':
          // trigger_data is the full EventResponse (body the scene renders +
          // echoes back for hash binding). trigger_meta carries sim metadata
          // (dead_member_name, trigger_variant, days_since_death) for display.
          this.currentBitterPath = res.trigger_data;
          this.currentBitterPathMeta = res.trigger_meta || null;
          this._saveRun();
          this.transition('BITTER_PATH', res.trigger_data);
          break;
        case 'landmark':
          this.currentLandmark = res.trigger_data;
          this._saveRun();
          this.transition('LANDMARK', res.trigger_data);
          break;
        case 'river':
          this.currentRiver = res.trigger_data;
          this._saveRun();
          this.transition('RIVER', res.trigger_data);
          break;
        case 'death':
          this._saveRun();
          this.transition('DEATH', res.trigger_data);
          break;
        case 'arrival':
          this._trackBitterPathOutcome('arrival');
          if (this.dailyMode) this.completeDailyTrail();
          this.recordRunOutcome(true);
          this.track('run_completed', { outcome: 'arrival', miles: this.milesTraveled, tone: this.tone });
          this._clearSavedRun();
          this.transition('ARRIVAL');
          break;
        case 'wipe':
          this._trackBitterPathOutcome('wipe');
          if (this.dailyMode) this.completeDailyTrail();
          this.recordRunOutcome(false);
          this.track('run_completed', { outcome: 'wipe', miles: this.milesTraveled, tone: this.tone });
          this._clearSavedRun();
          this.transition('WIPE');
          break;
        default:
          this._saveRun();
          this._scheduleNextAdvance(res.summaries);
          break;
      }
    } catch (e) {
      this.emit('loading', false);
      this.emit('error', { message: e.message, recoverable: true });
      // Nothing else sets the wagon going again: the travel scene offers the day
      // once more.
      this.emit('dayFailed', { message: e.message });
    } finally {
      this._advancing = false;
      // A hunt asked for while this day was loading. If the day brought no stop
      // the wagon is still on the trail, so hunt now; otherwise the travel scene
      // opens it on the way back. A pause outranks it: the travel scene opens the
      // hunt on resume.
      if (this.state === 'TRAVEL' && !this._advancePaused && this.consumePendingHunt()) this.startHunt();
    }
  }

  // Ask for the next day, and once more if the line failed. Only the request is
  // repeated: the phone still holds the old state, so no day is charged twice.
  // A refusal (4xx) would only be refused again, and a waiting hunt comes first.
  async _loadDay(body) {
    try {
      return await this.api('/api/advance', body);
    } catch (e) {
      const refused = e.status >= 400 && e.status < 500;
      if (refused || this._pendingHuntOnTravel) throw e;
      await new Promise((go) => this.after(DAY_RETRY_MS, go)); // a restart ends it here
      if (this._pendingHuntOnTravel) throw e;
      return this.api('/api/advance', body);
    }
  }

  _scheduleNextAdvance(summaries) {
    // Dwell on the moving wagon between routine advances. Longer when the day
    // produced journal text, since travel.js is floating that text on screen.
    const hasEvents = summaries && summaries.some(s => s.events && s.events.length > 0);
    this.queueAdvance(hasEvents ? TRAVEL_DWELL_READ_MS : TRAVEL_DWELL_REPEAT_MS);
  }

  // The auto-advance driver. Every path back onto the trail goes through here,
  // so the wagon is always visibly rolling for a beat before the next call.
  queueAdvance(delay = TRAVEL_DWELL_MS) {
    this.cancelQueuedAdvance();
    if (this.paused || this._advancePaused) return;
    const speed = normalizeTravelSpeed(this.travelSpeed);
    const scaledDelay = Math.max(0, Math.round(delay / speed));
    this._advanceTimer = setTimeout(() => {
      this._advanceTimer = null;
      this.advance();
    }, scaledDelay);
  }

  cancelQueuedAdvance() {
    if (!this._advanceTimer) return;
    clearTimeout(this._advanceTimer);
    this._advanceTimer = null;
  }

  // Snapshot of everything a result beat can report on. /api/choice and
  // /api/river return only the new signed state — what changed is measured
  // here, before vs after, not reported by the server.
  _statsSnapshot() {
    const s = this.supplies || {};
    const members = {};
    for (const m of (this.party?.members || [])) members[m.name] = m.alive ? m.health : 0;
    const snap = { members };
    for (const key of DELTA_KEYS) snap[key] = s[key] ?? 0;
    return snap;
  }

  _statsDelta(before, after) {
    const out = {};
    for (const key of DELTA_KEYS) {
      const d = (after[key] ?? 0) - (before[key] ?? 0);
      if (d !== 0) out[key] = d;
    }
    // Health as the average change across everyone who was alive going in, so
    // a death reads as the large negative it is instead of raising the average
    // of the survivors.
    const living = Object.keys(before.members).filter(n => before.members[n] > 0);
    if (living.length) {
      const sum = living.reduce((acc, n) => acc + ((after.members[n] ?? 0) - before.members[n]), 0);
      const avg = Math.round(sum / living.length);
      if (avg !== 0) out.health = avg;
      const died = living.filter(n => (after.members[n] ?? 0) === 0);
      if (died.length) out.died = died;
    }
    return out;
  }

  // One compact line for the result beat, shared by the event and river scenes
  // so both read identically. Empty string when nothing measurable changed —
  // the caller supplies its own wording for that case.
  formatDeltas(deltas) {
    if (!deltas) return '';
    const parts = [];
    for (const key of [...DELTA_KEYS, 'health']) {
      const d = deltas[key];
      if (!d) continue;
      const sign = d > 0 ? '+' : '−';
      const mag = Math.abs(d);
      if (key === 'money') parts.push(`Money ${sign}${this.formatMoney(mag)}`);
      else if (key === 'food') parts.push(`Food ${sign}${this.formatCount(mag)} lbs`);
      else parts.push(`${DELTA_LABELS[key]} ${sign}${mag}`);
    }
    if (deltas.died?.length) parts.push(`${deltas.died.join(', ')} did not survive`);
    return parts.join('  ·  ');
  }

  // Hold the scene on a result beat until the player presses Continue. The
  // scene stays mounted because no transition fires here — without that the
  // outcome text would be torn down within a frame of rendering.
  _holdResultBeat(done) {
    this.clearResultBeat();
    const beat = { release: () => { this.clearResultBeat(); done(); } };
    beat.timer = this.after(RESULT_BEAT_MAX_MS, beat.release);
    this._resultBeat = beat;
  }

  clearResultBeat() {
    if (!this._resultBeat) return;
    this._resultBeat.timer.cancel();
    this._resultBeat = null;
  }

  // Continue button on a result beat.
  continueFromResult() {
    const beat = this._resultBeat;
    if (beat) { beat.release(); return; }
    if (this.state === 'EVENT' || this.state === 'RIVER') this.transition('TRAVEL');
  }

  makeChoice(choiceIndex) {
    return this._oneAtATime('choice', () => this._makeChoice(choiceIndex));
  }

  async _makeChoice(choiceIndex) {
    // Nothing pending means the caller is asking to leave the result beat,
    // mirroring resolveRiver's no-crossing branch.
    if (!this.currentEvent) { this.continueFromResult(); return; }
    const event = this.currentEvent;
    const before = this._statsSnapshot();
    this.emit('loading', true);
    try {
      const res = await this.api('/api/choice', {
        signed_state: this.signedState,
        event,
        choice_index: choiceIndex,
      });
      this._accept(res, event.title || 'Trail event');
      this.currentEvent = null;
      this._saveRun();
      this.emit('loading', false);
      const choice = event.choices?.[choiceIndex] || null;
      this.emit('choiceResolved', {
        choiceIndex,
        choiceLabel: choice?.label || choice?.text || '',
        // The server appends the event's journal entry to state.journal as it
        // applies the choice, so the freshly signed state carries the outcome
        // line. Fall back to the event body if journal is empty.
        outcome: this.gameState?.journal?.slice(-1)[0] || event.journal_entry || '',
        ledger: this.takeLedgerLines(),
        deltas: this._statsDelta(before, this._statsSnapshot()),
      });
      this._holdResultBeat(() => this.transition('TRAVEL'));
    } catch (e) {
      this.emit('loading', false);
      this.emit('error', { message: e.message, recoverable: true });
    }
  }

  // Bitter Path resolution — mirrors makeChoice but routes to /api/bitter_path
  // and uses a spam-click guard since the scene disables buttons on click.
  // On 400 errors from unrecoverable server states (already_resolved,
  // wrong_trigger_kind, event_hash_mismatch) we clear currentBitterPath so
  // the scene doesn't resume into a permanent loop. On network-level errors
  // we leave currentBitterPath set so retry works via button re-enable.
  // On success: emit bitterPathResolved, hold 1500ms for the scene to show
  // its outcome beat, then transition to TRAVEL.
  async resolveBitterPath(choiceIndex) {
    if (this._resolvingBitterPath) return;
    if (choiceIndex < 0 || choiceIndex > 2) return;
    if (!this.currentBitterPath) return;
    this._resolvingBitterPath = true;
    this.emit('loading', true);
    try {
      const res = await this.api('/api/bitter_path', {
        signed_state: this.signedState,
        event: this.currentBitterPath,
        choice_index: choiceIndex,
      });
      this._accept(res, this.currentBitterPath?.title);
      const outcome = res.outcome;
      this.currentBitterPath = null;
      this.currentBitterPathMeta = null;
      this._saveRun();
      this.emit('loading', false);
      this.emit('bitterPathResolved', { outcome, choiceIndex });
      this.after(1500, () => this.transition('TRAVEL'));
    } catch (e) {
      this.emit('loading', false);
      if (this._isUnrecoverableBitterPathError(e.message)) {
        this.currentBitterPath = null;
        this.currentBitterPathMeta = null;
        this._saveRun();
      }
      this.emit('error', { message: e.message, recoverable: true });
    } finally {
      this._resolvingBitterPath = false;
    }
  }

  // Skip via content-warning gate. Fires BEFORE the scene body renders.
  // Server applies zero mechanical effects but flags the run as "refused"
  // for newspaper/telemetry differentiation. Same spam-click guard.
  async skipBitterPath() {
    if (this._resolvingBitterPath) return;
    if (!this.currentBitterPath) return;
    this._resolvingBitterPath = true;
    this.emit('loading', true);
    try {
      const res = await this.api('/api/bitter_path_skip', {
        signed_state: this.signedState,
        event: this.currentBitterPath,
      });
      this._accept(res, this.currentBitterPath?.title);
      this.currentBitterPath = null;
      this.currentBitterPathMeta = null;
      this._saveRun();
      this.emit('loading', false);
      this.emit('bitterPathResolved', { outcome: 'refused', choiceIndex: -1 });
      this.after(1500, () => this.transition('TRAVEL'));
    } catch (e) {
      this.emit('loading', false);
      if (this._isUnrecoverableBitterPathError(e.message)) {
        this.currentBitterPath = null;
        this.currentBitterPathMeta = null;
        this._saveRun();
      }
      this.emit('error', { message: e.message, recoverable: true });
    } finally {
      this._resolvingBitterPath = false;
    }
  }

  // Analytics contract: a thin, never-throwing wrapper over Plausible so
  // scenes can fire funnel events without each guarding for adblock / offline
  // / local dev. Silent if window.plausible isn't loaded. The ~7 funnel goals
  // (run_started, run_completed, share_clicked, osi_link_clicked, etc.) are
  // configured as Goals in the Plausible dashboard. (IMPROVEMENT_ROADMAP §1.5)
  track(name, props) {
    try {
      if (typeof window.plausible !== 'function') return;
      if (props && typeof props === 'object') {
        window.plausible(name, { props });
      } else {
        window.plausible(name);
      }
    } catch (_) { /* analytics must never break gameplay */ }
  }

  _isUnrecoverableBitterPathError(message) {
    if (!message || typeof message !== 'string') return false;
    return (
      message.includes('already_resolved') ||
      message.includes('wrong_trigger_kind') ||
      message.includes('event_hash_mismatch')
    );
  }

  // Fires on terminal trigger (arrival/wipe) when the run took any bitter-path
  // branch. Lets the Plausible funnel compare bitter_path_choice_* counts
  // against actual arrivals/wipes so we can measure which choices survive.
  // Silent if plausible isn't loaded (local dev, adblock, offline).
  _trackBitterPathOutcome(outcomeKind) {
    try {
      const taken = this.signedState?.state?.simulation?.bitter_path_taken;
      if (!taken || taken === 'none') return;
      if (typeof window.plausible !== 'function') return;
      const event = outcomeKind === 'arrival'
        ? 'bitter_path_outcome_arrival'
        : 'bitter_path_outcome_wipe';
      window.plausible(event, { props: { branch: taken } });
    } catch (_) {}
  }

  resolveRiver(choice) {
    return this._oneAtATime('river', () => this._resolveRiver(choice));
  }

  async _resolveRiver(choice) {
    if (!this.currentRiver) {
      this.transition('TRAVEL');
      return;
    }
    const before = this._statsSnapshot();
    this.emit('loading', true);
    try {
      const res = await this.api('/api/river', {
        signed_state: this.signedState,
        crossing_id: this.currentRiver.id,
        choice,
      });
      this._accept(res, `Crossing ${this.currentRiver.name}`);
      this.currentRiver = null;
      this._saveRun();
      this.emit('loading', false);
      // The river scene renders this as a result beat and owns the Continue
      // button; transitioning here would tear the scene down before the
      // crossing's outcome ever painted a frame.
      this.emit('riverResolved', {
        narrative: res.narrative,
        choice,
        ledger: this.takeLedgerLines(),
        deltas: this._statsDelta(before, this._statsSnapshot()),
      });
      this._holdResultBeat(() => this.transition('TRAVEL'));
    } catch (e) {
      this.emit('loading', false);
      this.emit('error', { message: e.message, recoverable: true });
    }
  }

  resolveLandmark(action, tradeItems) {
    return this._oneAtATime('landmark', () => this._resolveLandmark(action, tradeItems));
  }

  async _resolveLandmark(action, tradeItems) {
    if (action === 'continue') {
      this.currentLandmark = null;
      this.transition('TRAVEL');
      return;
    }

    this.emit('loading', true);
    const from = this.ledger.length;
    try {
      const body = {
        signed_state: this.signedState,
        landmark_id: this.currentLandmark?.id || this.currentLandmark?.name,
        action,
      };
      if (action === 'trade' && tradeItems) {
        body.trade_items = tradeItems;
      }

      const res = await this.api('/api/landmark', body);
      this._accept(res, `At ${this.currentLandmark?.name}`);
      this._saveRun();
      this.emit('loading', false);
      // Re-render landmark with updated state and message
      this.emit('landmarkActionResult', {
        action,
        message: res.message,
        changes: this.ledger.slice(from).filter((e) => e.item !== 'health').map((e) => this.formatChange(e.item, e.delta)).join(', '),
      });
    } catch (e) {
      this.emit('loading', false);
      this.emit('error', { message: e.message, recoverable: true });
    }
  }

  generateNewspaper() {
    return this._oneAtATime('newspaper', () => this._generateNewspaper());
  }

  async _generateNewspaper() {
    this.emit('loading', true);
    try {
      const res = await this.api('/api/newspaper', {
        signed_state: this.signedState,
        full_journal: this.fullJournal,
      });
      // Phase 2 share stub — pinned capture point #2: /api/newspaper re-issues
      // the share object so resumed terminal states still get a /r link.
      if (res.share) this.shareInfo = res.share;
      this.emit('loading', false);
      this.transition('NEWSPAPER', res);
    } catch (e) {
      this.emit('loading', false);
      // Generate a local fallback newspaper
      this.transition('NEWSPAPER', this._fallbackNewspaper());
    }
  }

  _fallbackNewspaper() {
    const survivors = this.aliveMembers;
    const leader = this.party?.leader_name || 'Unknown';
    const total = this.party?.members?.length || 5;
    const arrived = this.state === 'ARRIVAL' || this.state === 'NEWSPAPER';

    return {
      newspaper_name: 'The Independence Gazette',
      date: this.currentDate,
      headline: arrived
        ? `${leader.toUpperCase()} PARTY REACHES OREGON CITY`
        : `${leader.toUpperCase()} PARTY LOST ON THE TRAIL`,
      byline: 'From our correspondent on the Oregon Trail',
      article_paragraphs: [
        arrived
          ? `The wagon party led by ${leader} has arrived in the Willamette Valley after a journey of ${this.milesTraveled} miles. ${survivors.length} of the original ${total} members survived the crossing.`
          : `Word has reached Independence that the wagon party led by ${leader} has been lost on the trail, some ${this.milesTraveled} miles from their departure. None are expected to reach Oregon City.`,
        'The trail continues to test the resolve of all who dare its passage.',
      ],
      survivors: survivors.map(m => m.name),
      deaths: this.deaths,
    };
  }

  // ── Hunting ─────────────────────────────────

  // Why there can be no hunt now, in the player's words, or null. The server
  // refuses these too; saying so first saves a hunt that could never count.
  huntRefusal() {
    if (this.gameState?.settings?.challenge_id === 'pacifist') return 'No hunting on this run.';
    if (!(this.supplies?.ammo > 0)) return 'No ammunition left to hunt with.';
    if (!(this.milesTraveled > 0)) return 'Travel a day first. There is no game this close to town.';
    return null;
  }

  // True when the hunt opened. The caller keeps the wagon going when it did not.
  startHunt() {
    if (this.state !== 'TRAVEL') return false;
    const refusal = this.huntRefusal();
    if (refusal) {
      this.emit('huntRefused', { message: refusal });
      return false;
    }
    // The day being loaded decides the next screen and would replace the hunt,
    // and any other answer still out changes the state the herd hangs on.
    // Keep the request until the wagon is next on the trail.
    if (this.busy) {
      this._pendingHuntOnTravel = true;
      this.emit('huntWaiting');
      return false;
    }
    this.pauseAdvance();
    this.transition('HUNTING');
    return true;
  }

  // Landmark → Hunt: /api/hunt is gated to the TRAVEL phase server-side and
  // startHunt() guards on state==='TRAVEL', so a landmark can't hunt directly.
  // Return to TRAVEL and let the travel scene honor this flag on mount (before
  // its auto-advance), then hunt. Pure scene-routing, not simulation logic.
  requestHuntFromLandmark() {
    if (this.busy) return; // a rest or a trade is still being settled
    const refusal = this.huntRefusal();
    if (refusal) { // say so here, and keep the player at the fort
      this.emit('landmarkActionResult', { action: 'hunt', message: refusal });
      return;
    }
    this._pendingHuntOnTravel = true;
    this.currentLandmark = null;
    this.transition('TRAVEL');
  }

  consumePendingHunt() {
    if (!this._pendingHuntOnTravel) return false;
    this._pendingHuntOnTravel = false;
    return true;
  }

  // Send in the shots of a finished hunt: [{ t, animal }]. The server works out
  // the herd again from the same signed state and counts the meat itself. The
  // same shots always earn the same, so sending them again after a lost line is
  // safe. `ammo_spent` is what a server from before the shooting hunt reads.
  submitHunt(shots, signed = this.signedState) {
    if (this.busy) { this.emit('huntFailed', { message: 'busy' }); return undefined; }
    return this._oneAtATime('hunt', () => this._submitHunt(shots, signed));
  }

  async _submitHunt(shots, signed) {
    let res;
    try {
      res = await this.api('/api/hunt', { signed_state: signed, ammo_spent: shots.length, shots });
      this._accept(res, 'Hunting');
    } catch (e) {
      this.emit('huntFailed', { message: e.message, status: e.status });
      return;
    }
    this._saveRun();
    this.emit('huntResults', { ...res.results, ledger: this.takeLedgerLines() });
  }

  // ── Make Camp (Phase 2 — Bet 3) ─────────────
  // One rest day, miles unchanged. The server runs the real per-day attrition
  // tick then applies rest healing; the response is {signed_state, summary:
  // {date, food_consumed, healed, notes}}. Returns the summary on success.
  // Errors (resolve_pending_event, wrong_phase, HMAC failures) RE-THROW to
  // the caller — the scene owns the toast; never swallow silently.
  async makeCamp() {
    // The day being loaded was asked for from the state before camp. Its answer
    // would overwrite the camp day.
    if (this.busy) throw new Error('day_in_progress');
    return this._oneAtATime('camp', () => this._makeCamp());
  }

  async _makeCamp() {
    this.emit('loading', true);
    try {
      const res = await this.api('/api/camp', {
        signed_state: this.signedState,
      }, { whilePaused: true });
      this._accept(res, 'Day of rest');
      this._saveRun();
      this.emit('loading', false);
      this.track('camp_made');
      return res.summary;
    } catch (e) {
      this.emit('loading', false);
      throw e;
    }
  }

  // ── Epitaph Generation ─────────────────────

  async generateEpitaph(name) {
    try {
      const res = await this.api('/api/epitaph', {
        signed_state: this.signedState,
        name,
      });
      return res.epitaph || null;
    } catch (_) {
      return null;
    }
  }

  changePace(pace) {
    this.pendingPace = pace;
    this.emit('settingsChanged', { pace });
  }

  changeRations(rations) {
    this.pendingRations = rations;
    this.emit('settingsChanged', { rations });
  }

  pauseAdvance() {
    this._advancePaused = true;
    // A dwell in flight must die with the pause, or the wagon keeps ticking
    // behind the pause overlay / hunting scene.
    this.cancelQueuedAdvance();
    this.emit('advancePaused', { paused: true });
  }

  resumeAdvance() {
    this._advancePaused = false;
    this.emit('advancePaused', { paused: false });
  }

  // ── Pause ───────────────────────────────────
  // P, Escape and the on-screen button all land here.

  togglePause() {
    this.setPaused(!this.paused);
  }

  setPaused(paused) {
    if (this.paused === paused) return;
    this.paused = paused;
    for (const t of this._timers) paused ? t.hold() : t.run();
    this.emit('pauseChanged', { paused });
    if (!paused) this._heldAnswers.splice(0).forEach((go) => go());
  }

  // setTimeout that stands still while the game is paused.
  after(ms, fn) {
    let id = null, left = ms, startedAt = 0;
    const timer = {
      run: () => {
        startedAt = Date.now();
        id = setTimeout(() => { this._timers.delete(timer); fn(); }, left);
      },
      hold: () => { clearTimeout(id); left = Math.max(0, left - (Date.now() - startedAt)); },
      cancel: () => { clearTimeout(id); this._timers.delete(timer); },
    };
    this._timers.add(timer);
    if (!this.paused) timer.run();
    return timer;
  }

  restart() {
    this._run++;
    this._busy = null;
    this._advancing = false;
    this.setPaused(false);
    this.emit('loading', false);
    for (const t of [...this._timers]) t.cancel();
    this.signedState = null;
    this.resetLedger();
    this.shareInfo = null;
    this.currentEvent = null;
    this.currentRiver = null;
    this.currentLandmark = null;
    this.currentBitterPath = null;
    this.currentBitterPathMeta = null;
    this._resolvingBitterPath = false;
    this.rumor = null;
    this.fullJournal = [];
    this.profession = null;
    this.leaderName = null;
    this.memberNames = null;
    this.pendingPace = null;
    this.pendingRations = null;
    this._advancePaused = false;
    this._pendingHuntOnTravel = false;
    this.hunt = null;
    this.cancelQueuedAdvance();
    this.clearResultBeat();
    this.activeChallenge = null;
    this.dailyMode = false;
    this.dailyPractice = false;
    try {
      localStorage.removeItem('ot_journal');
    } catch (_) {}
    this._clearSavedRun();
    this.transition('TITLE');
  }
}

window.GameEngine = GameEngine;
window.computeRunMedals = computeRunMedals;
window.engine = new GameEngine();
window.CHALLENGE_INFO = CHALLENGE_INFO;
window.TRAIL_FLAVOR = TRAIL_FLAVOR;
