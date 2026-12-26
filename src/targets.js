// targets.js — the spawn and scoring rules of CLOUDBURST.
// Pure logic (no DOM): the spawn plan is computed here, main.js renders it.
// Keeping the rules in one place makes them easy to tune and to unit-test.
//
// v3 (2026-12-22): beat-synced spawning (120 BPM grid), buff props,
// bomb targets, boss target, chain-lightning milestones, rank tiers,
// daily-challenge seeds. All randomness flows through an injected `rand`
// function so the daily mode can seed it (default: Math.random).

export const ROUND_SECONDS = 90;
export const SURGE_SECONDS = 20; // final stretch: faster spawns, drifting targets
export const COMBO_STEP = 0.25; // each chained hit adds x0.25
export const COMBO_CAP = 5; // multiplier caps at x5
export const COMBO_WINDOW_MS = 2500; // the chain fades if no hit lands within 2.5s
export const GOLDEN_BAR_CHANCE = 0.30; // golden orbs are only tried on bar starts (~7.5% of spawns)
export const FLICK_EVERY = 6; // every 6th spawn is a long flick target
// Regular-stream bombs (2026-12-26): a full 90 s round must spawn
// 15-20 bombs total. The special-prop roll only yields ~3/round and
// caps at ~10 even at 100% bomb weight, so the regular beat stream
// also rolls bombs: after the golden/flick checks, a would-be 'normal'
// becomes a bomb with this probability. Calibrated by simulation
// (200 rounds each, /tmp/cb-bomb-sim.mjs): p = 0.09 gives mean 18.04
// (seeds 1000-1199) and 17.84 (seeds 5000-5199); median 18, p25 15,
// p75 21; non-bomb share stays >= 0.87. 90 s mode only — endless and
// the attract demo pass bombChance 0 (see spawnTarget in main.js).
export const REGULAR_BOMB_CHANCE = 0.09;
// Flick targets spawn at the far corners from the last hit — a real
// cross-arena flick, and always geometrically possible (a fixed fraction of
// the arena diagonal is not: from the center of a 16:9 arena no point is 55%
// of the diagonal away).
export const MAX_ALIVE = 6;
export const MAX_ALIVE_SURGE = 8;

// ---- beat-synced spawning (120 BPM: beat 0.5 s, 8th note 0.25 s) ----
// Normal phase spawns on every beat; surge spawns on every 8th note.
export const SPAWN_BEATS_NORMAL = 1;
export const SPAWN_BEATS_SURGE = 0.5;

// ---- buff props (idea 1) ----
export const BUFF_MS = { double: 8000, freeze: 3000, frenzy: 5000 };
export const CLOCK_SECONDS = 3; // +3 s per clock prop
export const CLOCK_MAX_PER_RUN = 2;
export const SPECIAL_EVERY_BEATS_MIN = 14; // a special prop every 7-11 s
export const SPECIAL_EVERY_BEATS_SPREAD = 8;

// ---- bomb targets (idea 2) ----
// clicking a bomb halves your current score (see hitTarget in main.js)

// ---- boss target + chain lightning (ideas 6-7) ----
export const BOSS_HITS = 5; // hits to break the storm core
export const BOSS_BREAK_BONUS = 2000; // flat bonus on break, x combo multiplier
export const CHAIN_MILESTONES = [10, 25, 50, 100]; // combo crossings that trigger chain lightning
export const CHAIN_MAX_TARGETS = 8; // chain lightning clears at most this many live targets

// ---- v5: PERFECT beat bonus, endless BPM climb, boss phases ----
// PERFECT: a click whose raw time is within +/-40 ms of a beat pays +50%.
// The window is judged on the audio clock (sound.js), never on the
// quantized note onset — see docs/v5-changes.md for the probe basis.
export const PERFECT_WINDOW_MS = 40;
export const PERFECT_BONUS = 0.5; // +50% points on a PERFECT hit
export const ENDLESS_BPM_START = 120;
export const ENDLESS_BPM_STEP = 2; // +2 BPM per 60 s survived
export const ENDLESS_BPM_EVERY_SEC = 60;
export const ENDLESS_BPM_CAP = 132;
/** BPM for an endless elapsed time: 120, 122, ... cap 132. */
export function endlessBpm(elapsedSec) {
  return Math.min(
    ENDLESS_BPM_CAP,
    ENDLESS_BPM_START + ENDLESS_BPM_STEP * Math.floor(elapsedSec / ENDLESS_BPM_EVERY_SEC),
  );
}
/**
 * Boss fight phase for hits left: the core gets faster and smaller as it
 * loses HP, and flashes red at 10 hits left. Pure math, unit-tested.
 * speedFactor 1.0x (full HP) -> 2.5x (0 HP); scale 1.0 -> 0.75.
 */
export function bossPhase(hitsLeft, hitsMax) {
  const hpFrac = Math.max(0, Math.min(1, hitsLeft / hitsMax));
  return {
    hpFrac,
    speedFactor: 1 + 1.5 * (1 - hpFrac),
    scale: 0.75 + 0.25 * hpFrac,
    lowHp: hitsLeft <= 10,
  };
}

// ---- rank tiers (idea 5) ----
// Tier by score; accuracy below 80% drops one tier (the rule is shown on
// the results screen, so the player can see exactly what it costs).
export const RANKS = [
  { name: '风暴学徒', en: 'Storm Apprentice', min: 0 },
  { name: '云海射手', en: 'Cloud Archer', min: 30000 },
  { name: '疾风猎手', en: 'Gale Hunter', min: 80000 },
  { name: '雷霆游侠', en: 'Thunder Ranger', min: 150000 },
  { name: '风暴领主', en: 'Storm Lord', min: 220000 },
  { name: '雷霆大师', en: 'Thunder Master', min: 300000 },
];
// ---- endless mode (v4) ----
// No timer, 3 lives, a boss every 60 s. Rank lines are x3 the 90 s lines:
// a casual 90 s run scores ~76k, so the 90 s top tier (300k) would be
// cleared in a few endless minutes; x3 keeps the top tier a ~10-minute
// chase at casual pace (faster with the boss score multiplier).
export const ENDLESS_RANKS = [
  { name: '风暴学徒', en: 'Storm Apprentice', min: 0 },
  { name: '云海射手', en: 'Cloud Archer', min: 90000 },
  { name: '疾风猎手', en: 'Gale Hunter', min: 240000 },
  { name: '雷霆游侠', en: 'Thunder Ranger', min: 450000 },
  { name: '风暴领主', en: 'Storm Lord', min: 660000 },
  { name: '雷霆大师', en: 'Thunder Master', min: 900000 },
];
export const ENDLESS_BOSS_EVERY_SEC = 60; // a boss every 60 s
export const ENDLESS_BOSS_HITS = 35; // hits to break a boss (vs 5 in a 90 s round)
export const ENDLESS_BOSS_TIME_FIRST = 20; // seconds for boss #1
export const ENDLESS_BOSS_TIME_STEP = 1; // each later boss gets 1 s less
export const ENDLESS_BOSS_TIME_MIN = 12; // floor: 35 hits in 12 s is ~3/s
export const ENDLESS_LIVES_START = 3;
export const ENDLESS_LIVES_MAX = 3;
export const ENDLESS_MULT_STEP = 0.1; // +0.1 score multiplier per boss broken
export const ENDLESS_MULT_CAP = 2.0;
export const ENDLESS_RAMP_TIER_SEC = 30; // difficulty tier every 30 s
export const ENDLESS_SPAWN_INTERVAL_START_MS = 600;
export const ENDLESS_SPAWN_INTERVAL_STEP_MS = 50;
export const ENDLESS_SPAWN_INTERVAL_MIN_MS = 400;
export const ENDLESS_LIFETIME_MIN_MS = 800; // targets never vanish faster than this
export const ENDLESS_SURPRISE_MIN_SEC = 45; // surprise every 45-60 s
export const ENDLESS_SURPRISE_SPREAD_SEC = 15;
export const ENDLESS_SHIELD_WEIGHT = 0.08; // clock props become rare shields
/** Difficulty tier (0-based) for an endless elapsed time. */
export function endlessTier(elapsedSec) {
  return Math.max(0, Math.floor(elapsedSec / ENDLESS_RAMP_TIER_SEC));
}
/** Spawn interval in ms for a tier: 600 -> 550 -> 500 -> 450 (floor). */
export function endlessSpawnIntervalMs(tier) {
  return Math.max(
    ENDLESS_SPAWN_INTERVAL_MIN_MS,
    ENDLESS_SPAWN_INTERVAL_START_MS - ENDLESS_SPAWN_INTERVAL_STEP_MS * tier,
  );
}
/** Time limit in seconds for boss number n (1-based): 20, 19, ... floor 12. */
export function endlessBossTimeSec(n) {
  return Math.max(
    ENDLESS_BOSS_TIME_MIN,
    ENDLESS_BOSS_TIME_FIRST - ENDLESS_BOSS_TIME_STEP * (n - 1),
  );
}
/** Score multiplier after k bosses broken: 1.0, 1.1, ... cap 2.0. */
export function endlessScoreMult(k) {
  return Math.min(ENDLESS_MULT_CAP, 1 + ENDLESS_MULT_STEP * k);
}
/** Target lifetime for a tier: -8% per tier, never below 800 ms. */
export function endlessLifetimeMs(baseMs, tier) {
  return Math.max(ENDLESS_LIFETIME_MIN_MS, Math.round(baseMs * (1 - 0.08 * tier)));
}
/** Bomb weight inside the special-prop roll for a tier (surge weighs more). */
export const BOMB_WEIGHT_MULT = 1.40; // bomb weight multiplier — calibrated so the MEASURED bombs-per-round rises ~30% (a literal x1.3 on a relative share only yields ~+19%; 200-round paired simulation: baseline 2.26 -> 2.94 = +30.1%)

export function endlessBombWeight(tier, surge = false) {
  const w = (surge ? 0.30 : 0.20) + 0.05 * tier;
  return Math.min(0.45, Math.round(w * 100) / 100);
}
/** Rank tier index (0-5) for a score + accuracy. Returns { tier, dropped }. */
export function rankFor(score, accPct, ranks = RANKS) {
  let tier = 0;
  for (let i = 0; i < ranks.length; i++) if (score >= ranks[i].min) tier = i;
  let dropped = false;
  if (accPct < 80 && tier > 0) { tier--; dropped = true; }
  return { tier, dropped };
}
/** Points to the next tier (0 at the top tier). */
export function pointsToNext(score, tier, ranks = RANKS) {
  if (tier >= ranks.length - 1) return 0;
  return Math.max(0, ranks[tier + 1].min - score);
}

// ---- seeded RNG for the daily challenge (idea 8) ----
/** mulberry32: small deterministic PRNG. Same seed -> same sequence. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Daily seed from a date: YYYYMMDD as an integer (local date). */
export function seedFromDate(d = new Date()) {
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}
/** Short label for the daily challenge, e.g. "12-22". */
export function dailyLabel(d = new Date()) {
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Target lifetime in milliseconds. Special props live 4 s (use it or lose
 * it); bombs live 2 s; the boss lives until broken or the round ends. */
export function targetLifetimeMs(kind, rand = Math.random) {
  if (kind === 'golden') return 1000;
  if (kind === 'flick') return 1500; // 3 beats at 120 BPM (was 1600 = 3.2 beats)
  if (kind === 'bomb') return 2000;
  if (kind === 'freeze' || kind === 'frenzy' || kind === 'double' || kind === 'clock') return 4000;
  if (kind === 'boss') return Infinity;
  return 1150 + rand() * 750; // 1.15s - 1.9s
}

/** Target diameter in px. Smaller targets are worth more. */
export function targetSizePx(kind, rand = Math.random) {
  if (kind === 'golden') return 52;
  if (kind === 'flick') return 64;
  if (kind === 'bomb') return 72; // portrait: bombs must read as bombs at a glance
  if (kind === 'freeze' || kind === 'frenzy' || kind === 'double' || kind === 'clock') return 64;
  if (kind === 'boss') return 140;
  return 46 + rand() * 38; // 46 - 84px
}

/** Base points by diameter. Small = more. Props score 0 (the buff is the
 * reward); the boss pays a flat 300 per hit. */
export function basePoints(diameter, kind) {
  if (kind === 'golden') return 500;
  if (kind === 'boss') return 300;
  if (kind === 'freeze' || kind === 'frenzy' || kind === 'double' || kind === 'clock' || kind === 'bomb') return 0;
  if (diameter >= 72) return 100;
  if (diameter >= 56) return 150;
  return 200;
}

/**
 * Points for one hit.
 * lifeFraction: 1 = just spawned, 0 = about to vanish. Fast hits pay up to 2x.
 * flick: long-distance flick hits pay double on top.
 * boss: flat 300 x combo (no life bonus — the core does not shrink).
 * The double-score buff is applied by the caller, after this function.
 */
export function scoreHit({ diameter, kind, lifeFraction, comboMult }) {
  const base = basePoints(diameter, kind);
  if (kind === 'boss') return Math.round(base * comboMult);
  const lifeBonus = 1 + Math.max(0, Math.min(1, lifeFraction));
  let pts = base * lifeBonus * comboMult;
  if (kind === 'flick') pts *= 2;
  return Math.round(pts);
}

/** Combo multiplier after `combo` consecutive hits (combo counts the hit just made). */
export function comboMultiplier(combo) {
  return Math.min(1 + COMBO_STEP * Math.max(0, combo - 1), COMBO_CAP);
}

/**
 * Pick a spawn point inside the arena (px, margin kept from the edges).
 * For flick targets, keep sampling until the point is far enough from the
 * last hit — or give up after 24 tries and take the farthest found.
 */
/**
 * Clearance of a candidate point (x, y) with diameter d against live
 * targets ({x, y, d} centers + spawn diameters): the smallest gap to any
 * other center, in px. >= 0 means the point clears everyone by
 * (d1+d2)/2 + 4. Infinity when there are no others. Diameters are spawn
 * diameters — targets shrink as they age, so this is conservative.
 */
export function clearanceAt(x, y, d, others) {
  let m = Infinity;
  for (const o of others) {
    const gap = Math.hypot(x - o.x, y - o.y) - (d + o.d) / 2 - 4;
    if (gap < m) m = gap;
  }
  return m;
}

/**
 * Pick a spawn point for a new target.
 * `d` is the new target's spawn diameter, `others` is the live targets
 * list ({x, y, d} centers + spawn diameters). A new target's center must
 * sit at least (d1+d2)/2 + 4px from every live target's center, so no
 * two targets (or a target and a bomb / the boss) ever spawn overlapped.
 * Up to 8 samples; the first clear one wins, otherwise the sample
 * farthest from its nearest neighbour (never block the 0.5 s beat).
 */
export function pickSpawn({ width, height, margin, top = 0, kind, lastHit, d = 0, others = [], rand = Math.random }) {
  const x0 = margin, y0 = Math.max(margin, top);
  const x1 = Math.max(x0 + 1, width - margin), y1 = Math.max(y0 + 1, height - margin);
  // Clearance of a candidate point: smallest gap to any live target.
  const clearance = (x, y) => clearanceAt(x, y, d, others);
  // Best (least-bad) candidate seen so far, for a genuinely full field.
  let best = null, bestGap = -Infinity;
  // Returns the point if it clears everyone, else tracks it as fallback.
  const consider = (x, y) => {
    const g = clearance(x, y);
    if (g >= 0) return { x, y };
    if (g > bestGap) { bestGap = g; best = { x, y }; }
    return null;
  };
  const randPoint = () => ({ x: x0 + rand() * (x1 - x0), y: y0 + rand() * (y1 - y0) });

  if (kind === 'flick' && lastHit) {
    // Flick targets live at the far end of the sky: sample around one of
    // the two farthest corners from the last hit (corner-to-corner is the
    // longest flick the arena allows). Keep the farthest CLEAR corner
    // sample; if the corner is crowded, fall through to the field-wide
    // search below instead of spawning on top of another target.
    const corners = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]];
    const scored = corners
      .map(([cx, cy]) => ({ cx, cy, d: Math.hypot(cx - lastHit.x, cy - lastHit.y) }))
      .sort((a, b) => b.d - a.d);
    const corner = scored[rand() < 0.5 ? 0 : 1];
    const R = 100;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    let cornerBest = null, cornerBestDist = -Infinity;
    for (let i = 0; i < 8; i++) {
      const x = clamp(corner.cx + (rand() * 2 - 1) * R, x0, x1);
      const y = clamp(corner.cy + (rand() * 2 - 1) * R, y0, y1);
      if (clearance(x, y) >= 0) {
        const dHit = Math.hypot(x - lastHit.x, y - lastHit.y);
        if (dHit > cornerBestDist) { cornerBestDist = dHit; cornerBest = { x, y }; }
      } else if (clearance(x, y) > bestGap) {
        bestGap = clearance(x, y); best = { x, y };
      }
    }
    if (cornerBest) return cornerBest;
  }

  // Field-wide random samples: first clear point wins.
  for (let i = 0; i < 8; i++) {
    const p = randPoint();
    const hit = consider(p.x, p.y);
    if (hit) return hit;
  }
  // Deterministic grid sweep: random sampling can miss a clear pocket
  // when the field is crowded — sweep for any clear point instead.
  const step = 36;
  for (let gy = y0; gy <= y1; gy += step) {
    for (let gx = x0; gx <= x1; gx += step) {
      const hit = consider(gx, gy);
      if (hit) return hit;
    }
  }
  // Field genuinely full (no clear point exists): least-bad point seen.
  // Never block the 0.5 s beat — a spawn always happens.
  return best || { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
}

/**
 * Decide the kind of the next beat-spawn. Golden orbs are only tried on
 * bar starts (every 4th beat), so they land on the downbeat. `bombChance`
 * is the regular-stream bomb probability (90 s mode only): after the
 * golden/flick checks, a would-be 'normal' becomes a bomb — golden and
 * flick rates are untouched, bombs only displace plain normal targets.
 */
export function nextKind(spawnCount, { isBarStart = false, bombChance = 0 } = {}, rand = Math.random) {
  if (isBarStart && rand() < GOLDEN_BAR_CHANCE) return 'golden';
  if ((spawnCount + 1) % FLICK_EVERY === 0) return 'flick';
  if (bombChance > 0 && rand() < bombChance) return 'bomb';
  return 'normal';
}

/**
 * Pick the next special prop / hazard. Weights: double 25%, freeze 20%,
 * frenzy 20%, clock 15% (0 once the run's clock cap is hit), bomb 20%
 * (30% in the surge). Returns null when nothing should spawn.
 * Endless: clock props become rare shields (8%, 0 while a shield is up,
 * no per-run cap), and the bomb weight climbs +5% per difficulty tier.
 */
export function nextSpecial({ surge = false, clocksUsed = 0, endless = false, shieldUp = false, tier = 0 } = {}, rand = Math.random) {
  // Bomb count +30% (2026-12-26): bomb weight scaled up. The weight is
  // a relative share, so the multiplier is calibrated (not exactly 1.3)
  // so the MEASURED bombs-per-round rises ~30% — see the simulation.
  const bombW = (endless ? endlessBombWeight(tier, surge) : (surge ? 0.30 : 0.20)) * BOMB_WEIGHT_MULT;
  const clockW = endless ? (shieldUp ? 0 : ENDLESS_SHIELD_WEIGHT) : (clocksUsed >= CLOCK_MAX_PER_RUN ? 0 : 0.15);
  const entries = [
    ['double', 0.25],
    ['freeze', 0.20],
    ['frenzy', 0.20],
    ['clock', clockW],
    ['bomb', bombW],
  ];
  const total = entries.reduce((a, [, w]) => a + w, 0);
  let roll = rand() * total;
  for (const [kind, w] of entries) {
    roll -= w;
    if (roll <= 0) return kind;
  }
  return 'bomb';
}

/** Is `kind` a buff prop (grants a timed effect when clicked)? */
export function isBuffKind(kind) {
  return kind === 'double' || kind === 'freeze' || kind === 'frenzy';
}
