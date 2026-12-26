// main.js — CLOUDBURST game loop, input, screens and booth behavior.
// One frame, static files, no network. Targets are DOM elements over the
// painted sky; the loop runs on requestAnimationFrame.
//
// v3 (2026-12-22): beat-synced gameplay on the 120 BPM grid.
//   - Spawns land on beats (every beat, every 8th note in the surge);
//     golden orbs only on bar starts. Target lifetimes are whole beats,
//     so a target shrinks and vanishes exactly on a beat.
//   - Buff props (double / freeze / frenzy) stack; bombs punish careless
//     clicks; +3s clocks extend the round; a boss core closes the last
//     10 s; combo milestones (10/25/50/100) fire chain lightning.
//   - A surprise golden rain hits at a fixed beat mid-run (round beat 116,
//     ~58 s in) — the "boss walks by" moment.
//   - Ranks climb LIVE: the HUD shows the current tier and progress to the
//     next; rank-ups flash mid-run; results show the tier, the gap to the
//     next tier, and a "90s <tier> 通关" clear line.
//   - The music is the metronome: clicks are improv, SFX quantize to the
//     16th grid, pitches are pentatonic. Beat-hits (beats with >=1 hit)
//     are counted and shown at results.

import { makeSound } from './sound.js';
import {
  ROUND_SECONDS, SURGE_SECONDS, MAX_ALIVE, MAX_ALIVE_SURGE, COMBO_WINDOW_MS,
  SPAWN_BEATS_NORMAL, SPAWN_BEATS_SURGE, BUFF_MS, CLOCK_SECONDS,
  SPECIAL_EVERY_BEATS_MIN, SPECIAL_EVERY_BEATS_SPREAD,
  BOSS_HITS, BOSS_BREAK_BONUS, CHAIN_MILESTONES,
  CHAIN_MAX_TARGETS, RANKS, ENDLESS_RANKS, rankFor, pointsToNext,
  ENDLESS_BOSS_EVERY_SEC, ENDLESS_BOSS_HITS,
  ENDLESS_LIVES_START, ENDLESS_LIVES_MAX,
  ENDLESS_MULT_CAP, ENDLESS_SURPRISE_MIN_SEC, ENDLESS_SURPRISE_SPREAD_SEC,
  PERFECT_WINDOW_MS, PERFECT_BONUS, endlessBpm, bossPhase,
  endlessTier, endlessSpawnIntervalMs, endlessBossTimeSec, endlessScoreMult,
  endlessLifetimeMs,
  mulberry32, seedFromDate, dailyLabel,
  targetLifetimeMs, targetSizePx,
  scoreHit, comboMultiplier, pickSpawn, clearanceAt, nextKind, nextSpecial, isBuffKind,
  REGULAR_BOMB_CHANCE,
} from './targets.js';
import { getBoard, bestScore, qualifies, addEntry, boardHTML, getEndlessBest, saveEndlessBest } from './leaderboard.js';

const $ = (sel) => document.querySelector(sel);

const arena = $('#arena');
const field = $('#field');
const popups = $('#popups');
const hud = $('#hud');
const timeFill = $('#time-fill');
const timeLeftEl = $('#time-left');
const scoreEl = $('#score');
const comboEl = $('#combo');
const comboFill = $('#combo-fill');
const accEl = $('#acc');
const countdownEl = $('#countdown');
const countNum = $('#count-num');
const attractEl = $('#attract');
const resultsEl = $('#results');
const boardOverlay = $('#board-overlay');
const soundBtn = $('#sound-btn'); // cached: queried once, used by mute + boot
const pauseBtn = $('#pause-btn'); // in-HUD pause: visible during play on every device

const sound = makeSound();

// Douyin detail page: the platform's own buttons own the right 60px
// strip. Nothing the game spawns, shows or lets the player tap may live
// there — targets, HUD, chips, banners and panels all stay left of it.
const SAFE_RIGHT_PX = 60;

// ---------- state ----------
let state = 'attract'; // attract | countdown | playing | paused | results
let rafId = 0;
let clockOffset = 0; // ms added while paused, so all game clocks freeze
let pauseStart = 0;
let startAt = 0; // clock time the round started
let spawnCount = 0;
let spawnStats = { golden: 0, flick: 0 }; // per-round spawn counts, for the play-test
let targets = new Map(); // id -> target record
let nextTargetId = 1;
let stats = freshStats(); // per-round stats; initialized up front so the HUD
// can render on the attract screen before the first round starts
let surgeOn = false;
let lastTickSecond = -1;
let autoResetTimer = 0;
let autoResetAt = 0;

// Results-screen input lock (mis-tap guard): when a round ends the player's
// hand is still tapping at full speed, so every button on the results panel
// plus the initials input ignores taps for 1.5 s after the panel appears.
// The CSS class (.locked on #results) is the visible half (pointer-events
// none + dimmed); the timestamp guard below is the half a tap cannot slip
// past. Applies to both the 90 s timeout and the endless game-over — both
// go through showResults(). The 5 s auto-return timer is NOT touched.
let resultsLockedUntil = 0;
let resultsLockTimer = 0;
const resultsLocked = () => Date.now() < resultsLockedUntil;

// v3 state
let rng = Math.random; // run RNG: Math.random, or mulberry32(seed) in daily mode
let mode = 'random'; // 'random' | 'daily' | 'endless'
let dailySeed = 0;
let roundStartBeat = 0; // music beat at round start (spawn grid anchor)
let nextSpawnBeat = 0; // round-beat of the next beat-spawn
let nextSpecialBeat = 0; // round-beat of the next special prop
let bonusSeconds = 0; // +3s clocks extend the round
let buffs = { double: 0, freeze: 0, frenzy: 0 }; // game-clock ms when each buff ends (0 = off)
let bossSpawned = false;
let bossRec = null;
let bossHitsLeft = 0;
let surpriseDone = false;
let surpriseFires = 0; // surprise events fired this run (test hook)
let chainsFired = new Set(); // milestones already triggered this run
let beatHits = new Set(); // round-beats on which >=1 scoring hit landed
let lastRankTier = 0;
let roundStartPerf = 0; // performance.now() at round start (for the clear line)

// v4 state (endless mode): no timer, 3 lives, a boss every 60 s.
let lives = ENDLESS_LIVES_START;
let shieldUp = false; // a shield prop blocks one bomb life-loss
let scoreMult = 1; // endless score multiplier: +0.1 per boss broken, cap 2.0
let bossKills = 0; // bosses broken this run
let bossCount = 0; // bosses spawned this run (1-based for the timer)
let bossDeadline = 0; // game-clock ms when the live boss escapes (0 = none)
let bossHitsMax = BOSS_HITS;
let nextBossAt = ENDLESS_BOSS_EVERY_SEC; // elapsed seconds of the next boss
let nextSurpriseAt = 0; // elapsed seconds of the next endless surprise
let deathCause = null; // 'bomb' when an endless run ends on a bomb, else null

// v5 state.
let bossTutorialShown = false; // first boss of the run gets the tutorial banner
let bossTutorialText = '';
let bossTutorialCount = 0;
let breatherUntil = 0; // game-clock ms: beat-spawns are golden, no bombs
let lastHeartbeatAt = 0; // game-clock ms of the last danger heartbeat
let heartbeatCount = 0;
let lastHit = null; // { kind, pts, perfect, prePerfectPts, offsetMs } (test hook)
let resultsData = null; // share-card payload, set when the results show
let lastShareCard = null; // last built card payload (test hook)
let endDurationSec = 0; // survival/round seconds frozen at death, not at the results panel

const isEndless = () => mode === 'endless';
const ranksForMode = () => (isEndless() ? ENDLESS_RANKS : RANKS);
/** mm:ss for a survival time. */
function fmtDuration(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function now() {
  // While paused the game clock freezes at the moment of pausing; on resume
  // clockOffset absorbs the paused span so the clock continues seamlessly.
  if (state === 'paused') return pauseStart - clockOffset;
  return performance.now() - clockOffset;
}
function elapsed() { return (now() - startAt) / 1000; }
// Endless has no timer: remaining() is Infinity there, and every caller
// that reads it is guarded by isEndless() (HUD, surge, boss spawn, end).
function remaining() { return isEndless() ? Infinity : Math.max(0, ROUND_SECONDS + bonusSeconds - elapsed()); }
function roundBeat() { return sound.beatsElapsed() - roundStartBeat; }

function freshStats() {
  return {
    score: 0, hits: 0, shots: 0, combo: 0, maxCombo: 0,
    gold: 0, bestFlickMs: null, bestFlickPx: null,
    lastHitAt: null, lastHitPos: null, flickShots: 0, flickHits: 0,
    // v3
    bombs: 0, buffs: 0, jackpots: 0, chains: 0, clocks: 0, timeGained: 0,
    bossBroken: false, bossHits: 0,
    // v4 (endless)
    shields: 0,
    // v5
    perfects: 0,
  };
}

// ---------- helpers ----------
function show(el) { el.hidden = false; }
function hide(el) { el.hidden = true; }

function buffActive(name) { return buffs[name] > now(); }
function activeBuffCount() { return ['double', 'freeze', 'frenzy'].filter((n) => buffActive(n)).length; }

function updateHud() {
  // Endless: no timer — the time slot shows survival time instead.
  if (isEndless()) {
    timeLeftEl.textContent = fmtDuration(elapsed());
    timeLeftEl.classList.remove('low');
    timeFill.style.width = '100%';
  } else {
    const rem = remaining();
    const total = ROUND_SECONDS + bonusSeconds;
    timeLeftEl.textContent = String(Math.ceil(rem));
    timeLeftEl.classList.toggle('low', rem <= 5.5);
    timeFill.style.width = `${(rem / total) * 100}%`;
  }
  // Lives (endless only): hearts for lives left, shield icon when up.
  const livesWrap = $('#lives-wrap');
  if (livesWrap) {
    if (isEndless()) {
      show(livesWrap);
      $('#lives').textContent = '❤'.repeat(lives) + '🤍'.repeat(Math.max(0, ENDLESS_LIVES_MAX - lives)) + (shieldUp ? ' 🛡' : '');
    } else hide(livesWrap);
  }
  // Danger: 1 life left in endless — red pulsing vignette (v5).
  arena.classList.toggle('danger', isEndless() && lives === 1);
  scoreEl.textContent = stats.score.toLocaleString();
  const mult = comboMultiplier(stats.combo);
  comboEl.textContent = `x${mult.toFixed(1)}`;
  // The combo bar is the chain's fuse: it drains over the 2.5s window,
  // so the player can see the combo about to die.
  if (stats.combo > 0 && stats.lastHitAt !== null) {
    const left = Math.max(0, 1 - (now() - stats.lastHitAt) / COMBO_WINDOW_MS);
    comboFill.style.width = `${left * 100}%`;
    comboFill.classList.toggle('urgent', left < 0.32);
  } else {
    comboFill.style.width = '0%';
    comboFill.classList.remove('urgent');
  }
  accEl.textContent = stats.shots ? `${Math.round((stats.hits / stats.shots) * 100)}%` : '—';
  $('#best-score').textContent = bestScore() ? bestScore().toLocaleString() : '—';
  // Live rank: tier name + progress to the next tier + local-board position.
  // Endless uses the x3 rank lines and shows the endless best instead.
  const ranks = ranksForMode();
  const acc = stats.shots ? (stats.hits / stats.shots) * 100 : 100;
  const { tier } = rankFor(stats.score, acc, ranks);
  const rankEl = $('#rank-name');
  if (rankEl) {
    rankEl.textContent = ranks[tier].name;
    const gap = pointsToNext(stats.score, tier, ranks);
    $('#rank-fill').style.width = tier >= ranks.length - 1
      ? '100%'
      : `${Math.min(100, ((stats.score - ranks[tier].min) / (ranks[tier + 1].min - ranks[tier].min)) * 100)}%`;
    const rankNextEl = $('#rank-next');
    if (rankNextEl) rankNextEl.textContent = gap > 0 ? `离下一级 ${gap.toLocaleString()} 分` : '已是最高段位';
    const rankBeatEl = $('#rank-beat');
    if (rankBeatEl) {
      if (isEndless()) {
        const eb = getEndlessBest();
        rankBeatEl.textContent = eb ? `无尽最佳 ${eb.score.toLocaleString()} 分` : '无尽首战';
      } else {
        const board = getBoard();
        const beaten = board.filter((e) => stats.score > e.score).length;
        rankBeatEl.textContent = board.length
          ? `已超越本机 ${beaten}/${board.length} 名` : '本机首战';
      }
    }
  }
  // Buff chips with live countdowns.
  const chipsEl = $('#chips');
  if (chipsEl) {
    const t = now();
    const parts = [];
    if (buffs.double > t) parts.push(`<span class="chip chip-double">×2 ${Math.ceil((buffs.double - t) / 1000)}秒</span>`);
    if (buffs.freeze > t) parts.push(`<span class="chip chip-freeze">❄ ${Math.ceil((buffs.freeze - t) / 1000)}秒</span>`);
    if (buffs.frenzy > t) parts.push(`<span class="chip chip-frenzy">狂暴 ${Math.ceil((buffs.frenzy - t) / 1000)}秒</span>`);
    if (isEndless() && scoreMult > 1) parts.push(`<span class="chip chip-mult">倍率 ×${scoreMult.toFixed(1)}</span>`);
    if (isEndless() && shieldUp) parts.push(`<span class="chip chip-shield">🛡 护盾</span>`);
    chipsEl.innerHTML = parts.join('');
  }
  // Boss HP bar.
  const bossWrap = $('#boss-wrap');
  if (bossWrap) {
    if (bossRec) {
      show(bossWrap);
      $('#boss-hp-fill').style.width = `${(bossHitsLeft / bossHitsMax) * 100}%`;
      let txt = `风暴核心 ${bossHitsLeft}/${bossHitsMax}`;
      if (isEndless() && bossDeadline) txt += ` · ${Math.max(0, Math.ceil((bossDeadline - now()) / 1000))}s`;
      $('#boss-hp-text').textContent = txt;
    } else hide(bossWrap);
  }
  // Daily badge.
  const dailyBadge = $('#daily-badge');
  if (dailyBadge) {
    if (mode === 'daily') { show(dailyBadge); dailyBadge.textContent = `每日挑战 ${dailyLabel()}`; }
    else hide(dailyBadge);
  }
}

function popup(x, y, text, cls = '') {
  const el = document.createElement('div');
  el.className = `score-pop ${cls}`;
  el.textContent = text;
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  popups.appendChild(el);
  setTimeout(() => el.remove(), 850);
}

/** Big center banner (rank-up, jackpot, surprise, boss). Auto-hides after
 * `ms` — no banner is ever allowed to linger (audit: "风暴核心跑了！" etc.
 * must disappear on time). Boss spawns get a longer 2.6 s so the player
 * actually sees the core arrive. */
let bannerTimer = 0;
function banner(text, cls = '', ms = 1600) {
  const el = $('#banner');
  el.textContent = text;
  el.className = `show ${cls}`;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { el.className = ''; }, ms);
}
/** Clear any banner at once (screen switches: attract / results / round). */
function clearBanner() {
  clearTimeout(bannerTimer);
  const el = $('#banner');
  if (el) el.className = '';
}

/** Toast: one-line transient feedback ("成绩卡已保存" / "保存失败…").
 * Nothing the player taps may end in silence. */
let toastTimer = 0;
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove('show'); el.hidden = true; }, 2200);
}

function flash() {
  const el = $('#flash');
  el.classList.remove('go');
  void el.offsetWidth;
  el.classList.add('go');
}

// ---------- haptics (v5, item 9) ----------
// Vibration patterns are tuned to the iPhone Taptic Engine feel: short and
// crisp, never a long Android-style buzz. Honest boundary: iOS Safari does
// not expose navigator.vibrate at all, so on iPhone there is no real motor
// — only the synced crisp sound plus the screen micro-shake below. Android
// Chrome gets the real vibration. A Capacitor shell with native Taptic
// Engine would be needed for a real iPhone motor; that is a separate job.
// The switch lives next to the sound button, defaults on, persists in
// localStorage. prefers-reduced-motion turns the screen shake off by
// default. Vibration only ever fires from a gameplay event handler (i.e.
// after a user gesture), never at page load.
const VIBRATE_KEY = 'cloudburst-vibrate-v1';
const HAPTICS = {
  hit: 10,
  perfect: [10, 25, 10],
  golden: 25,
  flick: 25,
  bossHit: 12,
  bossBreak: [25, 40, 40],
  bomb: [50, 40, 60],
  gameOver: [80, 50, 60, 50, 80],
};
const SHAKE_PX = { golden: 1, bossBreak: 2, bomb: 2, gameOver: 3 }; // px, on #arena
let hapticsOn = true;
try { hapticsOn = localStorage.getItem(VIBRATE_KEY) !== '0'; } catch { hapticsOn = true; }
let prefersReducedMotion = false;
try { prefersReducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch { prefersReducedMotion = false; }
let screenShakeOn = hapticsOn && !prefersReducedMotion;
let shakeTimer = 0;
const hapticLog = []; // { event, pattern, vibrated, shook, t } — test hook
function vibrateSupported() {
  try { return typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function'; } catch { return false; }
}
function haptic(event) {
  if (!hapticsOn) return; // off means off: nothing fires, nothing logged
  const pattern = HAPTICS[event];
  if (!pattern) return;
  let vibrated = false;
  if (vibrateSupported()) {
    try { vibrated = navigator.vibrate(pattern) === true; } catch { vibrated = false; }
  }
  let shook = false;
  const px = SHAKE_PX[event] || 0;
  if (px > 0 && screenShakeOn) {
    arena.classList.remove('shake-1', 'shake-2', 'shake-3');
    void arena.offsetWidth; // restart the animation
    arena.classList.add(`shake-${px}`);
    clearTimeout(shakeTimer);
    shakeTimer = setTimeout(() => arena.classList.remove('shake-1', 'shake-2', 'shake-3'), 240);
    shook = true;
  }
  hapticLog.push({ event, pattern, vibrated, shook, t: Date.now() });
  if (hapticLog.length > 200) hapticLog.shift();
}
function setHaptics(on) {
  hapticsOn = !!on;
  screenShakeOn = hapticsOn && !prefersReducedMotion;
  try { localStorage.setItem(VIBRATE_KEY, hapticsOn ? '1' : '0'); } catch { /* ignore */ }
  const btn = $('#vibrate-btn');
  if (btn) {
    btn.setAttribute('aria-pressed', String(hapticsOn));
    btn.classList.toggle('off', !hapticsOn);
  }
}

/** A jagged lightning bolt between two points, drawn on the field SVG. */
function bolt(x1, y1, x2, y2) {
  const svg = $('#bolts');
  const pts = [];
  const segs = 6;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const mx = x1 + (x2 - x1) * t + (i > 0 && i < segs ? (rng() - 0.5) * 46 : 0);
    const my = y1 + (y2 - y1) * t + (i > 0 && i < segs ? (rng() - 0.5) * 46 : 0);
    pts.push(`${mx.toFixed(1)},${my.toFixed(1)}`);
  }
  const pl = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  pl.setAttribute('points', pts.join(' '));
  pl.setAttribute('class', 'bolt');
  svg.appendChild(pl);
  setTimeout(() => pl.remove(), 350);
}

// ---------- targets ----------
/** Bottom edge of the in-arena HUD in field coords (0 when the HUD is
 * hidden, e.g. on the attract screen). The spawn zone and the drift
 * clamp both read it live, so they stay correct if the HUD shrinks. */
function hudFloorPx() {
  if (!hud || hud.hidden) return 0;
  const hr = hud.getBoundingClientRect();
  const fr = field.getBoundingClientRect();
  return Math.max(0, hr.bottom - fr.top);
}

function spawnTarget(kindOverride = null, posOverride = null) {
  const rect = field.getBoundingClientRect();
  const surge = remaining() <= SURGE_SECONDS;
  // Endless difficulty tier: every 30 s a tier up. From tier 1 (30 s in)
  // targets drift like the surge does.
  const tier = isEndless() ? endlessTier(elapsed()) : 0;
  const drift = surge || isEndless() && tier >= 1;
  // Golden orbs only on bar starts (the downbeat); the beat grid is the
  // music's beat, anchored at round start.
  const musicBeat = Math.floor(sound.beatsElapsed());
  const isBarStart = musicBeat % 4 === 0;
  // Regular-stream bombs (90 s mode, in-round only): the attract demo
  // and endless mode never roll them, and the post-boss breather stays
  // bomb-free (breatherUntil is checked here, not in nextKind, because
  // the special-roll bombs are suppressed separately in maybeSpawnSpecial).
  const regularBombChance = (!isEndless() && state !== 'attract' && breatherUntil <= now())
    ? REGULAR_BOMB_CHANCE : 0;
  let kind = kindOverride || nextKind(spawnCount, { isBarStart, bombChance: regularBombChance }, rng);
  // v5 breather: for 5 s after a boss break the beat stream is golden orbs
  // only (a release window). Bombs are suppressed separately, in the
  // special-prop roll. Bosses, buffs and explicit overrides are untouched.
  if (breatherUntil > now() && (kind === 'normal' || kind === 'flick')) kind = 'golden';
  const margin = kind === 'boss' ? 90 : 60;
  // Spawn floor: the HUD's bottom edge in field coords, plus room for
  // the target's radius so no target's edge ever slides under a HUD
  // card. Boss needs more: its countdown ring sticks 44px above it
  // (36px ring + 8px gap), so the core spawns a full ring-height lower.
  const floor = hudFloorPx();
  const topMin = floor > 0 ? floor + (kind === 'boss' ? 122 : 60) : margin;
  // Diameter first: pickSpawn needs it for the no-overlap check (a new
  // target's center must clear every live target by (d1+d2)/2 + 4px).
  // Frenzy: new targets spawn bigger and slower.
  let diameter = targetSizePx(kind, rng);
  if (buffActive('frenzy') && (kind === 'normal' || kind === 'flick')) diameter = Math.round(diameter * 1.3);
  // Endless ramp: targets get smaller (-3% per tier, never below 44 px —
  // a fingertip still has to land on it).
  if (isEndless() && (kind === 'normal' || kind === 'flick')) {
    diameter = Math.max(44, Math.round(diameter * (1 - 0.03 * tier)));
  }
  const pos = (() => {
    if (!posOverride) return null;
    // A supplied position (surprise gold rain) still has to clear the
    // live targets — if it doesn't, fall through to pickSpawn below.
    const others = [...targets.values()].map((t) => ({ x: t.x, y: t.y, d: t.diameter }));
    return clearanceAt(posOverride.x, posOverride.y, diameter, others) >= 0 ? posOverride : null;
  })() || pickSpawn({
    width: rect.width - SAFE_RIGHT_PX, height: rect.height, margin,
    top: topMin, kind, lastHit: stats.lastHitPos, rand: rng,
    d: diameter, others: [...targets.values()].map((t) => ({ x: t.x, y: t.y, d: t.diameter })),
  });
  let lifetime = targetLifetimeMs(kind, rng);
  // Lifetimes are whole beats (120 BPM: 1 beat = 500 ms), so a target
  // shrinks and vanishes exactly on a beat. Small = 3 beats, big = 4.
  if (kind === 'normal') lifetime = (diameter < 56 ? 3 : 4) * 500;
  if (buffActive('frenzy') && (kind === 'normal' || kind === 'flick')) lifetime = Math.round(lifetime * 1.5);
  // Endless ramp: scoring targets vanish faster (-8% per tier, floor 800 ms).
  // Props, bombs and the boss keep their own lifetimes.
  if (isEndless() && (kind === 'normal' || kind === 'golden' || kind === 'flick')) {
    lifetime = endlessLifetimeMs(lifetime, tier);
  }
  const id = nextTargetId++;
  const el = document.createElement('div');
  el.className = `target ${kind === 'normal' ? '' : kind}`;
  el.style.width = `${diameter}px`;
  el.style.height = `${diameter}px`;
  el.style.left = `${pos.x}px`;
  el.style.top = `${pos.y}px`;
  el.dataset.id = String(id);
  if (kind === 'double') el.textContent = '×2';
  else if (kind === 'freeze') el.textContent = '❄';
  else if (kind === 'frenzy') el.textContent = 'BIG';
  else if (kind === 'clock') el.textContent = isEndless() ? '🛡' : '+3s';
  field.appendChild(el);

  const rec = {
    id, el, kind, diameter, bornAt: now(), lifetime,
    x: pos.x, y: pos.y,
    vx: drift || kind === 'boss' ? (rng() - 0.5) * (kind === 'boss' ? 22 : 36) : 0,
    vy: drift || kind === 'boss' ? (rng() - 0.5) * (kind === 'boss' ? 16 : 26) : 0,
    bvx: 0, bvy: 0, // boss base velocity (v5 phases scale from this)
    bossDurationMs: 0,
  };
  // v5 boss phases scale the drift from the spawn velocity, so keep it.
  rec.bvx = rec.vx;
  rec.bvy = rec.vy;
  targets.set(id, rec);
  spawnCount++;
  if (kind === 'golden') spawnStats.golden++;
  if (kind === 'flick') spawnStats.flick++;
  if (kind === 'boss') {
    bossRec = rec;
    bossHitsMax = isEndless() ? ENDLESS_BOSS_HITS : BOSS_HITS;
    bossHitsLeft = bossHitsMax;
    if (isEndless()) {
      // Timed boss: the countdown ring above its head drains with it.
      bossCount++;
      rec.bossDurationMs = endlessBossTimeSec(bossCount) * 1000;
      bossDeadline = now() + rec.bossDurationMs;
      const ring = document.createElement('div');
      ring.className = 'boss-timer';
      ring.innerHTML = '<span></span>';
      el.appendChild(ring);
    } else bossDeadline = 0;
  }
  return rec;
}

/** Boss spawn announcement. The first boss of a run gets the tutorial
 * banner (exact hit count, never a wrong number); later bosses get the
 * plain banner. v5 item 2. */
function announceBoss(rec) {
  const hits = isEndless() ? ENDLESS_BOSS_HITS : BOSS_HITS;
  if (!bossTutorialShown) {
    bossTutorialShown = true;
    bossTutorialCount++;
    bossTutorialText = isEndless()
      ? `猛点！${hits} 下击碎它 · 限时 ${Math.ceil(rec.bossDurationMs / 1000)} 秒`
      : `猛点！${hits} 下击碎风暴核心！`;
    banner(bossTutorialText, 'boss', 2600);
  } else if (isEndless()) {
    banner(`风暴核心出现！点击 ${hits} 次击碎它 · 限时 ${Math.ceil(rec.bossDurationMs / 1000)} 秒`, 'boss', 2600);
  } else {
    banner(`风暴核心出现！点击 ${hits} 次击碎它`, 'boss', 2600);
  }
}

function removeTarget(rec) {
  if (rec.kind === 'boss' && bossRec === rec) bossRec = null;
  rec.el.remove();
  targets.delete(rec.id);
}

function clearTargets() {
  for (const rec of targets.values()) rec.el.remove();
  targets.clear();
  bossRec = null;
}

// ---------- attract demo (portrait / Douyin) ----------
// The attract screen IS the live arena: demo targets spawn, shrink and
// vanish in the two strips the opaque title panel leaves visible — above
// it and below it (never behind it, where nobody could see them). No
// score, no input. The player sees moving targets within 0.5 s of page
// load, and the first real target is already waiting the moment the
// round starts. This is what makes the 0.5 s "open and play" rule true —
// there is no splash, no rules modal, no menu level between the player
// and the game.
const DEMO_MAX_ALIVE = 4;
const DEMO_MIN_VISIBLE = 2; // Douyin rule: >=2 moving targets visible at 0.5 s
const DEMO_SPAWN_MS = 700;
let demoTimer = 0;
let demoRaf = 0;

/** The two strips the opaque attract panel does NOT cover, in field
 * coords: above the panel and below it. Measured live from the panel's
 * rect, so an opened "玩法详情" or a resize moves the strips with it.
 * Width always stops at the 60px Douyin strip on the right. */
function demoZones() {
  const fr = field.getBoundingClientRect();
  const pr = attractEl.querySelector('.panel').getBoundingClientRect();
  const zones = [];
  const top = Math.max(0, pr.top - fr.top);
  const bottom = Math.min(fr.height, pr.bottom - fr.top);
  if (top > 0) zones.push({ y0: 0, y1: top });
  if (bottom < fr.height) zones.push({ y0: bottom, y1: fr.height });
  return { zones, width: fr.width - SAFE_RIGHT_PX };
}

/** A random point inside a visible strip, keeping the whole target
 * (max demo diameter 84px) inside the strip and out of the right strip.
 * Zone picked weighted by height, so the two strips share the targets. */
function demoSpawnPos() {
  const { zones, width } = demoZones();
  const usable = zones.filter((z) => z.y1 - z.y0 >= 24);
  if (!usable.length) return null;
  // One random point in a visible strip (existing logic).
  const sample = () => {
    const total = usable.reduce((a, z) => a + (z.y1 - z.y0), 0);
    let roll = Math.random() * total;
    let zone = usable[0];
    for (const z of usable) { roll -= (z.y1 - z.y0); if (roll <= 0) { zone = z; break; } }
    const m = 48; // >= max demo radius (42) + a little air
    const x = m + Math.random() * Math.max(1, width - 2 * m);
    const y0 = Math.min(zone.y0 + m, zone.y1 - 8);
    const y1 = Math.max(zone.y1 - m, zone.y0 + 8);
    return { x, y: y0 + Math.random() * Math.max(1, y1 - y0) };
  };
  // No-overlap: the new demo target's center must clear every live
  // target by (d1+d2)/2 + 4px. Candidate diameter is the max demo
  // diameter (84) — conservative. Up to 8 samples, first clear wins,
  // otherwise the sample farthest from its nearest neighbour.
  const d = 84;
  const others = [...targets.values()].map((t) => ({ x: t.x, y: t.y, d: t.diameter }));
  let best = null, bestGap = -Infinity;
  for (let i = 0; i < 8; i++) {
    const p = sample();
    if (!p) continue;
    const g = clearanceAt(p.x, p.y, d, others);
    if (g >= 0) return p;
    if (g > bestGap) { bestGap = g; best = p; }
  }
  return best;
}

function spawnDemoTarget() {
  const pos = demoSpawnPos();
  if (!pos) return null;
  const rec = spawnTarget(null, pos);
  if (!rec) return null;
  rec.demo = true;
  rec.el.style.pointerEvents = 'none';
  rec.el.classList.add('demo');
  return rec;
}

/** Keep a demo target inside its strip. Demo targets get a slow drift
 * velocity (attract mode reads as the surge), and the panel can grow
 * when 玩法详情 opens — either way the target is clamped back into the
 * nearest visible strip every frame, so it can never slide behind the
 * panel. The radius used is the target's own, so a small target gets
 * more room to roam than a big one. */
function clampDemoTarget(rec) {
  const { zones, width } = demoZones();
  if (!zones.length) return;
  let zone = zones[0];
  let best = Infinity;
  for (const z of zones) {
    const cy = Math.max(z.y0, Math.min(z.y1, rec.y));
    const d = Math.abs(rec.y - cy);
    if (d < best) { best = d; zone = z; }
  }
  const rh = Math.min(rec.diameter / 2 + 4, Math.max(8, (zone.y1 - zone.y0) / 2 - 2));
  const x0 = rh, x1 = Math.max(x0 + 1, width - rh);
  rec.x = Math.max(x0, Math.min(x1, rec.x));
  const y0 = zone.y0 + rh, y1 = Math.max(y0 + 1, zone.y1 - rh);
  rec.y = Math.max(y0, Math.min(y1, rec.y));
  rec.el.style.left = `${rec.x}px`;
  rec.el.style.top = `${rec.y}px`;
}

function demoFrame() {
  if (state !== 'attract') return;
  const t = now();
  for (const rec of [...targets.values()]) {
    if (!rec.demo) continue;
    const ageFrac = rec.lifetime === Infinity ? 0 : (t - rec.bornAt) / rec.lifetime;
    if (ageFrac >= 1) { removeTarget(rec); continue; }
    clampDemoTarget(rec);
    const scale = 1 - 0.55 * ageFrac;
    rec.el.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(3)})`;
    rec.el.style.opacity = ageFrac > 0.8 ? String(1 - (ageFrac - 0.8) * 4) : '1';
  }
  // Clamping into strips can nudge two demo targets together — push apart.
  separateTargets();
  // Never drop below 2 visible demo targets: two targets can expire on
  // the same frame, so top up here, not only on the 700 ms timer.
  let alive = 0;
  for (const rec of targets.values()) if (rec.demo) alive++;
  while (alive < DEMO_MIN_VISIBLE) {
    if (!spawnDemoTarget()) break;
    alive++;
  }
  demoRaf = requestAnimationFrame(demoFrame);
}
function startDemo() {
  stopDemo();
  spawnDemoTarget();
  spawnDemoTarget();
  demoTimer = setInterval(() => {
    if (state !== 'attract') return;
    if (targets.size < DEMO_MAX_ALIVE) spawnDemoTarget();
  }, DEMO_SPAWN_MS);
  demoRaf = requestAnimationFrame(demoFrame);
}
function stopDemo() {
  clearInterval(demoTimer);
  cancelAnimationFrame(demoRaf);
  for (const rec of [...targets.values()]) if (rec.demo) removeTarget(rec);
}

// ---------- hits & misses ----------
function hitTarget(rec) {
  const t = now();
  sound.tickNow(); // immediate feel tick; the melody note is quantized
  const ageFrac = rec.lifetime === Infinity ? 0 : Math.min((t - rec.bornAt) / rec.lifetime, 1);
  const lifeFraction = 1 - ageFrac;

  // --- bomb: the one target you must NOT click ---
  if (rec.kind === 'bomb') {
    stats.shots++;
    stats.bombs++;
    stats.combo = 0;
    const lost = stats.score - Math.floor(stats.score / 2); // bomb halves your score
    stats.score = Math.floor(stats.score / 2);
    rec.el.classList.add('hit-pop');
    rec.el.style.pointerEvents = 'none';
    setTimeout(() => rec.el.remove(), 230);
    targets.delete(rec.id);
    if (lost > 0) popup(rec.x, rec.y - rec.diameter / 2 - 8, `-${lost}`, 'bomb');
    arena.classList.add('bomb-flash');
    setTimeout(() => arena.classList.remove('bomb-flash'), 260);
    sound.bomb();
    haptic('bomb');
    // Endless: a bomb costs a life — unless a shield takes the hit.
    // At 0 lives the run ends right here.
    if (isEndless()) {
      if (shieldUp) {
        shieldUp = false;
        popup(rec.x, rec.y + rec.diameter / 2 + 16, '护盾挡住了！', 'shield');
        sound.shield();
      } else {
        lives--;
        popup(rec.x, rec.y + rec.diameter / 2 + 16, '-1 命', 'bomb');
        if (lives <= 0) {
          updateHud();
          endRound('bomb');
          return;
        }
      }
    }
    updateHud();
    return;
  }

  // --- buff props / clock: the reward is the effect, not points ---
  if (isBuffKind(rec.kind) || rec.kind === 'clock') {
    stats.shots++;
    stats.hits++;
    rec.el.classList.add('hit-pop');
    rec.el.style.pointerEvents = 'none';
    setTimeout(() => rec.el.remove(), 230);
    targets.delete(rec.id);
    if (rec.kind === 'clock') {
      if (isEndless()) {
        // Endless: clocks are shields — one blocked bomb life-loss.
        stats.shields++;
        shieldUp = true;
        popup(rec.x, rec.y - 40, '护盾！', 'shield');
        sound.shield();
      } else {
        stats.clocks++;
        stats.timeGained += CLOCK_SECONDS;
        bonusSeconds += CLOCK_SECONDS;
        popup(rec.x, rec.y - 40, `+${CLOCK_SECONDS}秒`, 'clock');
        sound.clock();
      }
    } else {
      const before = activeBuffCount();
      buffs[rec.kind] = t + BUFF_MS[rec.kind];
      stats.buffs++;
      const label = rec.kind === 'double' ? '×2 得分' : rec.kind === 'freeze' ? '冻结' : '狂暴';
      popup(rec.x, rec.y - 40, label, rec.kind);
      if (rec.kind === 'double') sound.double();
      else if (rec.kind === 'freeze') sound.freeze();
      else sound.frenzy();
      // Jackpot: 2+ buffs live at once — the Fruit Ninja banana moment.
      if (before >= 1 && activeBuffCount() >= 2) {
        stats.jackpots++;
        banner('大满贯！增益叠加', 'jackpot');
        flash();
        sound.jackpot();
      }
    }
    stats.lastHitAt = t;
    stats.lastHitPos = { x: rec.x, y: rec.y };
    updateHud();
    return;
  }

  // --- scoring targets: normal / golden / flick / boss ---
  stats.hits++;
  stats.shots++;
  stats.combo++;
  stats.maxCombo = Math.max(stats.maxCombo, stats.combo);
  const mult = comboMultiplier(stats.combo);
  beatHits.add(Math.floor(roundBeat()));

  let flickMs = null;
  if (rec.kind === 'flick' && stats.lastHitAt !== null) {
    flickMs = Math.round(t - stats.lastHitAt);
    const dist = Math.round(Math.hypot(rec.x - stats.lastHitPos.x, rec.y - stats.lastHitPos.y));
    stats.flickHits++;
    if (stats.bestFlickMs === null || flickMs < stats.bestFlickMs) {
      stats.bestFlickMs = flickMs;
      stats.bestFlickPx = dist;
    }
  }
  if (rec.kind === 'golden') stats.gold++;

  // v5 PERFECT: judged on the RAW click time against the beat clock
  // (audio clock), never on the quantized note onset. Within +/-40 ms of
  // a beat the hit pays +50% and gets a crisp ping. Scoring hits only.
  const offsetMs = sound.perfectOffsetMs();
  const perfect = offsetMs !== null && Math.abs(offsetMs) <= PERFECT_WINDOW_MS;

  let pts = scoreHit({ diameter: rec.diameter, kind: rec.kind, lifeFraction, comboMult: mult });
  if (buffActive('double')) pts *= 2;
  // Endless boss multiplier: applies to every point scored after the
  // boss that earned it (the break bonus below uses the pre-kill value).
  if (isEndless()) pts = Math.round(pts * scoreMult);
  const prePerfectPts = pts;
  if (perfect) {
    pts = Math.round(pts * (1 + PERFECT_BONUS));
    stats.perfects++;
  }
  stats.score += pts;
  lastHit = { kind: rec.kind, pts, perfect, prePerfectPts, offsetMs };

  // Boss: 5 hits to break in a 90 s round, 35 in endless. Each hit scores;
  // the break pays a big bonus and fires chain lightning across the sky.
  let bossBroke = false;
  if (rec.kind === 'boss') {
    stats.bossHits++;
    bossHitsLeft--;
    if (bossHitsLeft <= 0) {
      bossBroke = true;
      stats.bossBroken = true;
      // The core is gone: clear the live-boss refs here, not on the
      // 230 ms pop timeout — otherwise the HP bar lingers at 0 and (in
      // endless) the next 60 s boss can never spawn, because the frame
      // still thinks a boss is alive.
      bossRec = null;
      bossDeadline = 0;
      const bonus = Math.round(BOSS_BREAK_BONUS * mult * (isEndless() ? scoreMult : 1));
      stats.score += bonus;
      popup(rec.x, rec.y - 80, `核心击碎 +${bonus}`, 'boss');
      if (isEndless()) {
        // Endless boss reward: a lost life back (never above the 3 cap),
        // and +0.1 score multiplier either way (cap x2.0).
        bossKills++;
        if (lives < ENDLESS_LIVES_MAX) {
          lives++;
          popup(rec.x, rec.y - 110, '+1 命', 'life');
        }
        scoreMult = endlessScoreMult(bossKills);
        popup(rec.x, rec.y - 140, `倍率 ×${scoreMult.toFixed(1)}`, 'mult');
      }
      // v5 breather: 5 s of golden-only spawns and no bombs after a break.
      breatherUntil = now() + 5000;
    }
  }

  // feedback: pop animation, ring, floating points, sound.
  // The popped target stops intercepting clicks at once — it is already gone
  // as far as the game is concerned, so a click must reach whatever is
  // behind it (a live target or the sky) instead of eating the shot.
  // The boss is the exception: a non-breaking hit only flashes it, and it
  // stays live and clickable until the 5th hit breaks it.
  if (rec.kind === 'boss' && !bossBroke) {
    rec.el.classList.remove('boss-hit');
    void rec.el.offsetWidth; // restart the flash animation
    rec.el.classList.add('boss-hit');
    // Drop the class once the 0.18 s flash ends, so the low-HP pulse
    // (and the spin) can show again between hits.
    setTimeout(() => rec.el.classList.remove('boss-hit'), 200);
  } else {
    rec.el.classList.add('hit-pop');
    rec.el.style.pointerEvents = 'none';
    const ring = document.createElement('span');
    ring.className = 'ring';
    rec.el.appendChild(ring);
    setTimeout(() => rec.el.remove(), 230);
    targets.delete(rec.id);
  }
  const cls = rec.kind === 'golden' ? 'gold' : rec.kind === 'flick' ? 'flick' : rec.kind === 'boss' ? 'boss' : '';
  popup(rec.x, rec.y - rec.diameter / 2 - 8, perfect ? `+${pts} 完美` : `+${pts}${mult > 1 ? `  x${mult.toFixed(1)}` : ''}`, perfect ? 'perfect' : cls);

  if (rec.kind === 'golden') sound.golden();
  else if (rec.kind === 'flick') sound.flick();
  else if (rec.kind === 'boss') sound.bossHit();
  else sound.pop(mult);
  // v5 haptics: the vibrate fires in the same event handler as the SFX,
  // so it lines up with the immediate feel tick; the quantized melody
  // note may land up to half a 16th later by design. PERFECT gets its
  // own double-tap pattern instead of the kind's pattern.
  if (perfect) { sound.perfect(); haptic('perfect'); }
  else if (rec.kind === 'golden') haptic('golden');
  else if (rec.kind === 'flick') haptic('flick');
  else if (rec.kind === 'boss') haptic(bossBroke ? 'bossBreak' : 'bossHit');
  else haptic('hit');

  // Groove thickens with the combo: the game layers percussion into the
  // music (intensity 0-3), and milestones fire a drum fill on the bar line.
  const level = stats.combo >= 50 ? 3 : stats.combo >= 25 ? 2 : stats.combo >= 10 ? 1 : 0;
  sound.setIntensity(level);
  if (CHAIN_MILESTONES.includes(stats.combo) && !chainsFired.has(stats.combo)) {
    chainsFired.add(stats.combo);
    sound.requestFill();
    fireChainLightning();
  }
  if (bossBroke) {
    sound.bossBreak();
    flash();
    banner('风暴核心击碎！', 'boss');
    fireChainLightning();
  }

  stats.lastHitAt = t;
  stats.lastHitPos = { x: rec.x, y: rec.y };
  updateHud();
  // Live rank-up: the tier climbs mid-run, like the reference video.
  checkRankUp();
}

function checkRankUp() {
  const acc = stats.shots ? (stats.hits / stats.shots) * 100 : 100;
  const ranks = ranksForMode();
  const { tier } = rankFor(stats.score, acc, ranks);
  if (tier > lastRankTier) {
    lastRankTier = tier;
    banner(`段位提升：${ranks[tier].name}`, 'rankup');
    sound.double();
  }
}

/** Chain lightning: clears up to 8 live scoring targets, scores them at
 * the current combo (score only — not hits, so accuracy can never exceed
 * 100%), draws a bolt to each, and plays the chain run. The event counts
 * even when the sky is momentarily empty of victims: the lightning still
 * fires, the sound still plays, the flash still shows. */
function fireChainLightning() {
  const mult = comboMultiplier(stats.combo);
  stats.chains++;
  sound.chain();
  flash();
  const victims = [...targets.values()]
    .filter((r) => r.kind === 'normal' || r.kind === 'golden' || r.kind === 'flick')
    .slice(0, CHAIN_MAX_TARGETS);
  const from = stats.lastHitPos || { x: field.clientWidth / 2, y: field.clientHeight / 2 };
  for (const rec of victims) {
    let pts = scoreHit({ diameter: rec.diameter, kind: rec.kind, lifeFraction: 0.5, comboMult: mult });
    if (isEndless()) pts = Math.round(pts * scoreMult);
    stats.score += pts;
    bolt(from.x, from.y, rec.x, rec.y);
    popup(rec.x, rec.y - 30, `+${pts}`, 'chain');
    rec.el.classList.add('hit-pop');
    rec.el.style.pointerEvents = 'none';
    setTimeout(() => rec.el.remove(), 230);
    targets.delete(rec.id);
  }
  updateHud();
}

function missAt(x, y) {
  stats.shots++;
  if (stats.combo > 0) stats.combo = 0; // a miss breaks the chain
  sound.tickNow();
  const ripple = document.createElement('div');
  ripple.className = 'miss-ripple';
  ripple.style.left = `${x}px`;
  ripple.style.top = `${y}px`;
  field.appendChild(ripple);
  setTimeout(() => ripple.remove(), 420);
  sound.miss();
  updateHud();
}

// ---------- surprise event ----------
/** Fixed-beat surprise (the reference video's 1:16 "boss walks by"): at
 * round beat 116 (~58 s in) a rain of 5 golden orbs drops at once.
 * Endless: the same rain every 45-60 s instead (scheduled by the frame). */
const SURPRISE_BEAT = 116;
const SURPRISE_GOLD = 5;
function fireSurprise() {
  if (!isEndless()) surpriseDone = true;
  surpriseFires++;
  banner('金雨突袭！5 颗金球', 'surprise');
  sound.golden();
  const rect = field.getBoundingClientRect();
  // Golden orbs are 52px wide: keep the whole orb below the HUD.
  const y0 = Math.max(120, hudFloorPx() + 34);
  for (let i = 0; i < SURPRISE_GOLD; i++) {
    spawnTarget('golden', {
      x: 120 + rng() * (rect.width - SAFE_RIGHT_PX - 240),
      y: y0 + rng() * Math.max(1, rect.height - 120 - y0),
    });
  }
  updateHud();
}

// ---------- game loop ----------
/** Keep live targets from drifting into each other. After every frame's
 * movement, push overlapping pairs apart along their center line, each
 * by half the overlap. Uses spawn diameters (conservative — visuals
 * shrink with age). Purely positional: no change to spawn rate,
 * lifetime, drift speed, or scoring. With n <= ~10 targets the pair
 * scan is trivial. Called once per frame in play and on the attract
 * screen; per-frame drift is < 1 px, so pushes stay tiny and targets
 * never visibly jump. */
function separateTargets() {
  const list = [...targets.values()];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      const min = (a.diameter + b.diameter) / 2 + 4;
      if (dist >= min) continue;
      let nx = 1, ny = 0;
      if (dist > 0.01) { nx = dx / dist; ny = dy / dist; }
      const push = (min - dist) / 2;
      a.x -= nx * push; a.y -= ny * push;
      b.x += nx * push; b.y += ny * push;
      a.el.style.left = `${a.x}px`; a.el.style.top = `${a.y}px`;
      b.el.style.left = `${b.x}px`; b.el.style.top = `${b.y}px`;
    }
  }
}

function frame() {
  if (state !== 'playing') return;
  const t = now();
  const rem = remaining();
  const rb = roundBeat();

  // storm surge in the final stretch
  if (!surgeOn && rem <= SURGE_SECONDS) {
    surgeOn = true;
    arena.classList.add('surge');
    sound.surge();
  }

  // surprise golden rain: fixed beat mid-run, or every 45-60 s in endless
  if (isEndless()) {
    if (elapsed() >= nextSurpriseAt) {
      fireSurprise();
      nextSurpriseAt = elapsed() + ENDLESS_SURPRISE_MIN_SEC + rng() * ENDLESS_SURPRISE_SPREAD_SEC;
    }
  } else if (!surpriseDone && rb >= SURPRISE_BEAT) fireSurprise();

  // boss core in the last 10 seconds — the end event
  if (!bossSpawned && rem <= 10 && rem > 0) {
    bossSpawned = true;
    announceBoss(spawnTarget('boss'));
  }

  // endless boss: one every 60 s, timed (20 s, -1 s each, floor 12 s).
  // If the timer runs out the boss escapes with no reward and no penalty.
  if (isEndless()) {
    if (!bossRec && elapsed() >= nextBossAt) {
      const rec = spawnTarget('boss');
      nextBossAt += ENDLESS_BOSS_EVERY_SEC;
      announceBoss(rec);
    } else if (bossRec && bossDeadline && t >= bossDeadline) {
      removeTarget(bossRec);
      bossDeadline = 0;
      banner('风暴核心跑了！', 'boss');
      sound.miss();
      updateHud();
    }
  }

  // v5: endless BPM climb (120 -> 132, +2 per 60 s survived). The sound
  // module applies it at the next bar line, so the grid never jumps.
  if (isEndless()) sound.setBpm(endlessBpm(elapsed()));

  // v5: danger heartbeat — 1 life left in endless, one thump per second.
  if (isEndless() && lives === 1 && t - lastHeartbeatAt >= 1000) {
    lastHeartbeatAt = t;
    heartbeatCount++;
    sound.heartbeat();
  }

  // the combo chain fades if no hit lands inside its window
  if (stats.combo > 0 && stats.lastHitAt !== null && t - stats.lastHitAt > COMBO_WINDOW_MS) {
    stats.combo = 0;
  }

  // last-5-seconds ticks
  const sec = Math.ceil(rem);
  if (sec <= 5 && sec !== lastTickSecond && sec > 0) {
    lastTickSecond = sec;
    sound.tick();
  }

  // beat-synced spawns: every beat (every 8th note in the surge).
  // The beat grid is the music's clock, so spawns land on the music.
  // Endless: the interval ramps 600 -> 550 -> 500 -> 450 ms (floor) per
  // 30 s tier, and a few more targets stay alive as it ramps.
  const tier = isEndless() ? endlessTier(elapsed()) : 0;
  // Audit: endless late game went sparse and the score stalled. Density now
  // grows a full target per tier (cap +4) instead of +1 every two tiers,
  // and the spawn interval floor dropped 450 -> 400 ms (targets.js).
  const maxAlive = isEndless()
    ? MAX_ALIVE + Math.min(4, tier)
    : (surgeOn ? MAX_ALIVE_SURGE : MAX_ALIVE);
  const stepBeats = isEndless()
    ? endlessSpawnIntervalMs(tier) / 500
    : (surgeOn ? SPAWN_BEATS_SURGE : SPAWN_BEATS_NORMAL);
  let spawned = 0;
  while (rb >= nextSpawnBeat && targets.size < maxAlive && spawned < 2) {
    spawnTarget();
    nextSpawnBeat += stepBeats;
    spawned++;
  }
  if (rb >= nextSpawnBeat) nextSpawnBeat = rb + stepBeats; // never fall behind

  // special props on their own beat timer (every 7-11 s)
  maybeSpawnSpecial(false);

  // age + shrink + drift targets
  const rect = field.getBoundingClientRect();
  const floor = hudFloorPx(); // read once per frame; the drift clamp uses it below
  const frozen = buffActive('freeze');
  for (const rec of [...targets.values()]) {
    // Freeze buff: time stops for the targets — push their birth forward
    // so they neither shrink nor expire while frozen.
    if (frozen) rec.bornAt += 16;
    const ageFrac = rec.lifetime === Infinity ? 0 : (t - rec.bornAt) / rec.lifetime;
    if (ageFrac >= 1) {
      // v5: in endless, a scoring target that expires unclicked breaks the
      // combo at once (bombs and props expiring do not — dodging a bomb is
      // good play, and props are optional pickups).
      if (isEndless() && (rec.kind === 'normal' || rec.kind === 'golden' || rec.kind === 'flick')) stats.combo = 0;
      removeTarget(rec); continue;
    }
    // v5 boss phases: the core gets faster and smaller as it loses HP,
    // and flashes red at 10 hits left. Velocity scales from the spawn
    // velocity; the visual scale is applied in the transform below.
    let bossScale = 1;
    if (rec.kind === 'boss') {
      const ph = bossPhase(bossHitsLeft, bossHitsMax);
      rec.vx = (rec.bvx || 0) * ph.speedFactor;
      rec.vy = (rec.bvy || 0) * ph.speedFactor;
      rec.el.classList.toggle('boss-low', ph.lowHp);
      bossScale = ph.scale;
      rec.bossScale = bossScale;
    }
    // endless boss countdown ring above the boss's head
    if (rec.kind === 'boss' && isEndless() && bossDeadline) {
      const ring = rec.el.querySelector('.boss-timer');
      if (ring) {
        const leftMs = Math.max(0, bossDeadline - t);
        const frac = Math.max(0, leftMs / (rec.bossDurationMs || 1));
        ring.style.background = `conic-gradient(#ffc857 ${frac * 360}deg, rgba(255,255,255,0.15) 0deg)`;
        ring.firstChild.textContent = String(Math.ceil(leftMs / 1000));
      }
    }
    // surge targets (and the boss) drift slowly across the sky
    if (rec.vx || rec.vy) {
      rec.x += (rec.vx * 16) / 1000;
      rec.y += (rec.vy * 16) / 1000;
      const m = rec.diameter / 2 + 8;
      // Never drift under the HUD: the floor is the HUD's bottom edge
      // plus the target's own radius. The boss countdown ring sticks
      // 44px above the core, so the boss gets the full ring height.
      const minY = floor > 0 ? floor + (rec.kind === 'boss' ? 122 : m) : m;
      const maxX = rect.width - SAFE_RIGHT_PX - m; // never drift into the right strip
      if (rec.x < m || rec.x > maxX) rec.vx *= -1;
      if (rec.y < minY || rec.y > rect.height - m) rec.vy *= -1;
      rec.x = Math.max(m, Math.min(maxX, rec.x));
      rec.y = Math.max(minY, Math.min(rect.height - m, rec.y));
      rec.el.style.left = `${rec.x}px`;
      rec.el.style.top = `${rec.y}px`;
    }
    const scale = rec.kind === 'boss' ? bossScale * (1 + 0.05 * Math.sin(t / 300)) : 1 - 0.55 * ageFrac;
    rec.el.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(3)})`;
    rec.el.style.opacity = ageFrac > 0.8 ? String(1 - (ageFrac - 0.8) * 4) : '1';
  }

  // Drift can carry two targets into each other — gently push them apart.
  separateTargets();

  updateHud();
  if (rem <= 0) { endRound(); return; }
  rafId = requestAnimationFrame(frame);
}

/** One special-prop roll, on the frame's beat timer. During the v5
 * breather a bomb roll is skipped (no bomb spawns, the timer still
 * advances). `force` runs one roll immediately (test hook). Returns the
 * kind spawned, 'skipped-bomb', or null. */
function maybeSpawnSpecial(force = false) {
  const t = now();
  const rb = roundBeat();
  const tier = isEndless() ? endlessTier(elapsed()) : 0;
  const maxAlive = isEndless()
    ? MAX_ALIVE + Math.min(4, tier)
    : (surgeOn ? MAX_ALIVE_SURGE : MAX_ALIVE);
  if (!force && (rb < nextSpecialBeat || targets.size >= maxAlive)) return null;
  const kind = nextSpecial({ surge: surgeOn, clocksUsed: stats.clocks, endless: isEndless(), shieldUp, tier }, rng);
  nextSpecialBeat = rb + SPECIAL_EVERY_BEATS_MIN + Math.floor(rng() * SPECIAL_EVERY_BEATS_SPREAD);
  if (breatherUntil > t && kind === 'bomb') return 'skipped-bomb';
  spawnTarget(kind);
  return kind;
}

// ---------- round flow ----------
function startCountdown() {
  sound.unlock(); // every round-start path unlocks audio (button, key, driver)
  state = 'countdown';
  stopDemo();
  clearBanner();
  hide(attractEl);
  hide(resultsEl);
  hide(boardOverlay);
  hide($('#tutorial'));
  show(countdownEl);
  show(hud);
  // Portrait / Douyin: the 3-2-1 is kept but fast — 4 steps x 240 ms =
  // 960 ms total, inside the 1 s budget.
  const steps = ['3', '2', '1', '开打！'];
  let i = 0;
  const step = () => {
    if (state !== 'countdown') return;
    countNum.textContent = steps[i];
    countNum.style.animation = 'none';
    void countNum.offsetWidth; // restart the zoom animation
    countNum.style.animation = '';
    sound.count(i === steps.length - 1);
    i++;
    if (i < steps.length) setTimeout(step, 240);
    else setTimeout(() => { if (state === 'countdown') startRound(); }, 240);
  };
  step();
}

function startRound() {
  hide(countdownEl);
  stopDemo();
  clearBanner();
  show(hud); // every round-start path shows the HUD (not just the countdown path)
  pauseBtn.innerHTML = '&#9208;'; // a fresh round is never paused
  stats = freshStats();
  targets.clear();
  field.querySelectorAll('.target, .miss-ripple').forEach((el) => el.remove());
  $('#bolts').innerHTML = '';
  popups.innerHTML = '';
  spawnCount = 0;
  spawnStats = { golden: 0, flick: 0 };
  surgeOn = false;
  lastTickSecond = -1;
  clockOffset = 0;
  startAt = performance.now();
  roundStartPerf = performance.now();
  roundStartBeat = sound.beatsElapsed();
  nextSpawnBeat = 0;
  nextSpecialBeat = SPECIAL_EVERY_BEATS_MIN;
  bonusSeconds = 0;
  buffs = { double: 0, freeze: 0, frenzy: 0 };
  bossSpawned = false;
  bossRec = null;
  bossHitsLeft = 0;
  bossHitsMax = BOSS_HITS;
  surpriseDone = false;
  surpriseFires = 0;
  chainsFired = new Set();
  beatHits = new Set();
  lastRankTier = 0;
  // endless state
  lives = ENDLESS_LIVES_START;
  shieldUp = false;
  scoreMult = 1;
  bossKills = 0;
  bossCount = 0;
  bossDeadline = 0;
  nextBossAt = ENDLESS_BOSS_EVERY_SEC;
  nextSurpriseAt = ENDLESS_SURPRISE_MIN_SEC + rng() * ENDLESS_SURPRISE_SPREAD_SEC;
  deathCause = null;
  // v5 state
  bossTutorialShown = false;
  bossTutorialText = '';
  bossTutorialCount = 0;
  breatherUntil = 0;
  lastHeartbeatAt = 0;
  heartbeatCount = 0;
  lastHit = null;
  resultsData = null;
  lastShareCard = null;
  endDurationSec = 0;
  sound.setBpm(120); // a new round always starts at 120 BPM (endless climbs from there)
  sound.setIntensity(0);
  arena.classList.remove('surge');
  state = 'playing';
  updateHud();
  // The sky is never empty at GO: two targets are already waiting.
  spawnTarget();
  spawnTarget();
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(frame);
}

function dailyBestKey() {
  const d = new Date();
  return `cloudburst-daily-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}
function getDailyBest() {
  try {
    const raw = localStorage.getItem(dailyBestKey());
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function saveDailyBest(score, tier) {
  const prev = getDailyBest();
  if (!prev || score > prev.score) {
    try { localStorage.setItem(dailyBestKey(), JSON.stringify({ score, tier, date: dailyLabel() })); } catch { /* ignore */ }
    return true;
  }
  return false;
}

function endRound(cause = null) {
  if (state === 'dying') return; // already dying
  cancelAnimationFrame(rafId);
  deathCause = cause;
  // Freeze the survival time at death: the 0.5 s slow-mo beat below must
  // not inflate it.
  endDurationSec = isEndless()
    ? Math.round(elapsed())
    : Math.round((ROUND_SECONDS + bonusSeconds) - Math.max(0, remaining()));
  if (isEndless()) {
    // v5: GAME OVER gets a 0.5 s slow-motion beat first — the frame
    // freezes, the arena dims and zooms, the GAME OVER banner lands,
    // then the results panel shows. Not a physics time-scale: the game
    // clock is already stopped; this is the dramatic beat before the panel.
    state = 'dying';
    hide(hud);
    arena.classList.add('dying');
    banner('游戏结束', 'gameover');
    sound.gameOver();
    haptic('gameOver');
    setTimeout(() => { arena.classList.remove('dying'); showResults(cause); }, 500);
    return;
  }
  showResults(cause);
}

function showResults(cause = null) {
  state = 'results';
  clearTargets();
  arena.classList.remove('surge');
  hide(hud);
  sound.fanfare();

  const acc = stats.shots ? (stats.hits / stats.shots) * 100 : 0;
  const totalBeats = Math.max(1, Math.floor(roundBeat()));
  // Duration is game-clock time, not wall time: the timer freezes while
  // paused, so a pause must not inflate the clear line. At a natural round
  // end remaining() is ~0 and this equals ROUND_SECONDS + bonusSeconds.
  // Endless has no timer: duration is the survival time (frozen at death
  // in endDurationSec, so the slow-mo beat does not inflate it).
  const durationSec = endDurationSec;
  const ranks = ranksForMode();
  const { tier, dropped } = rankFor(stats.score, acc, ranks);
  const gap = pointsToNext(stats.score, tier, ranks);
  const sps = Math.round(stats.score / Math.max(1, durationSec));
  const resultsTitle = $('#results-title');
  resultsTitle.textContent = isEndless() ? '游戏结束' : '时间到！';
  resultsTitle.classList.toggle('gameover', isEndless());
  $('#final-score').textContent = stats.score.toLocaleString();
  $('#results-tier').textContent = ranks[tier].name;
  $('#results-clear').textContent = isEndless()
    ? `死因：${cause === 'bomb' ? '点到炸弹' : '生命耗尽'} · 存活 ${fmtDuration(durationSec)} · ${ranks[tier].name}`
    : `${durationSec} 秒 ${ranks[tier].name}通关`;
  $('#stat-hits').textContent = `${stats.hits} / ${stats.shots}`;
  $('#stat-acc').textContent = `${Math.round(acc)}%`;
  $('#stat-combo').textContent = `x${comboMultiplier(stats.maxCombo).toFixed(1)}`;
  $('#stat-flick').textContent = stats.bestFlickMs !== null
    ? `${stats.bestFlickMs} ms (${stats.bestFlickPx} px)` : '—';
  $('#stat-gold').textContent = String(stats.gold);
  $('#stat-sps').textContent = String(sps);
  $('#stat-bombs').textContent = String(stats.bombs);
  $('#stat-buffs').textContent = String(stats.buffs);
  $('#stat-jackpots').textContent = String(stats.jackpots);
  $('#stat-chains').textContent = String(stats.chains);
  $('#stat-boss').textContent = isEndless()
    ? (bossKills > 0 ? `击碎 ×${bossKills}` : '—')
    : (stats.bossBroken ? '击碎' : stats.bossHits ? `${stats.bossHits}/5` : '—');
  $('#stat-time').textContent = stats.timeGained ? `+${stats.timeGained}秒` : '—';
  $('#stat-beats').textContent = `${beatHits.size} / ${totalBeats}`;
  $('#stat-survived').textContent = isEndless() ? fmtDuration(durationSec) : '—';
  $('#stat-mult').textContent = isEndless() ? `×${scoreMult.toFixed(1)}` : '—';
  $('#stat-bosskills').textContent = String(bossKills);
  $('#stat-shields').textContent = String(stats.shields);
  $('#stat-perfects').textContent = String(stats.perfects);

  // Share-card payload (v5): everything the card draws, frozen here.
  resultsData = {
    score: stats.score, tier: ranks[tier].name, tierEn: ranks[tier].en,
    durationSec, maxCombo: stats.maxCombo, bossKills,
    acc: Math.round(acc), mode, scoreMult,
  };

  // Rank line: tier, gap to the next tier, and the accuracy rule.
  const resultsRankEl = $('#results-rank');
  let rankLine;
  if (tier >= ranks.length - 1) rankLine = '最高段位 · 雷霆大师';
  else rankLine = `离${ranks[tier + 1].name}还差 ${gap.toLocaleString()} 分`;
  if (dropped) rankLine += ' (命中率低于 80%，降了一级)';
  const board = getBoard();
  const beaten = board.filter((e) => stats.score > e.score).length;
  if (board.length) rankLine += ` · 超越了本机 ${Math.round((beaten / board.length) * 100)}% 的玩家`;
  resultsRankEl.textContent = rankLine;

  // Daily mode: record the day's best.
  let dailyLine = '';
  if (mode === 'daily') {
    const isBest = saveDailyBest(stats.score, tier);
    const best = getDailyBest();
    dailyLine = isBest
      ? `今日最佳! ${stats.score.toLocaleString()} 分`
      : `今日最佳 ${best.score.toLocaleString()} 分，还差 ${(best.score - stats.score).toLocaleString()} 分`;
    $('#stat-daily').textContent = best ? best.score.toLocaleString() : '—';
  } else {
    $('#stat-daily').textContent = '—';
  }
  if (dailyLine) resultsRankEl.textContent += ` · ${dailyLine}`;

  // Endless keeps its own best line, but the score ALSO counts on the
  // shared board now (audit: endless scores must count for the board and
  // the best score). Board rows are tagged 无尽 / 每日 so modes stay
  // distinguishable.
  if (isEndless()) {
    const isBest = saveEndlessBest(stats.score, tier);
    const best = getEndlessBest();
    resultsRankEl.textContent += isBest
      ? ` · 无尽新纪录！${stats.score.toLocaleString()} 分`
      : best ? ` · 无尽最佳 ${best.score.toLocaleString()} 分` : '';
  }
  $('#results-board').innerHTML = `<h3>本机排行榜</h3>${boardHTML(stats.score)}`;

  // A new machine record is any positive score above the previous best
  // (bestScore() is 0 on an empty board, so the first score is a record).
  const isRecord = stats.score > 0 && stats.score > bestScore();
  const madeBoard = qualifies(stats.score);
  if (isRecord) { resultsRankEl.textContent += ' · 新纪录！'; sound.record(); }

  const initialsRow = $('#initials-row');
  if (madeBoard) {
    show(initialsRow);
    const input = $('#initials');
    input.value = '';
    // Focus only after the 1.5 s input lock lifts — focusing at 300 ms
    // would pop the keyboard up while the player's hand is still tapping.
    setTimeout(() => { if (state === 'results') input.focus(); }, 1600);
  } else hide(initialsRow);

  show(resultsEl);

  // Arm the 1.5 s input lock: buttons + initials input ignore taps until
  // it lifts (see the .locked CSS rule and the resultsLocked() guards on
  // the four button handlers).
  resultsLockedUntil = Date.now() + 1500;
  resultsEl.classList.add('locked');
  const initialsInput = $('#initials');
  initialsInput.disabled = true;
  clearTimeout(resultsLockTimer);
  resultsLockTimer = setTimeout(() => {
    resultsEl.classList.remove('locked');
    initialsInput.disabled = false;
  }, 1500);

  updateHud();

  // booth behavior: drift back to the attract screen if nobody touches it
  clearTimeout(autoResetTimer);
  autoResetAt = Date.now() + 5000;
  const note = $('#auto-reset-note');
  const tickNote = () => {
    if (state !== 'results') return;
    const left = Math.max(0, Math.ceil((autoResetAt - Date.now()) / 1000));
    note.textContent = `${left} 秒后回到主菜单，也可以点“再来一局”。`;
    if (left <= 0) { toAttract(); return; }
    autoResetTimer = setTimeout(tickNote, 500);
  };
  tickNote();
}

/** v5 share card: a 1280x720 PNG drawn on canvas, fully offline.
 * Fields: score, survival/round duration, tier, max combo, boss kills.
 * Returns a data URL; the button handler triggers the download. */
function buildShareCard() {
  if (!resultsData) return null;
  const d = resultsData;
  const c = document.createElement('canvas');
  c.width = 1280; c.height = 720;
  const g = c.getContext('2d');
  const bg = g.createLinearGradient(0, 0, 0, 720);
  bg.addColorStop(0, '#06121a');
  bg.addColorStop(1, '#0a2a3a');
  g.fillStyle = bg;
  g.fillRect(0, 0, 1280, 720);
  g.strokeStyle = '#ffc857';
  g.lineWidth = 6;
  g.strokeRect(14, 14, 1252, 692);
  g.textAlign = 'center';
  g.fillStyle = '#ffc857';
  g.font = '900 64px system-ui, sans-serif';
  g.fillText('CLOUDBURST', 640, 110);
  g.fillStyle = '#bfefff';
  g.font = '700 34px system-ui, sans-serif';
  const modeLabel = d.mode === 'endless' ? '无尽模式' : d.mode === 'daily' ? '每日挑战' : '90 秒局';
  g.fillText(modeLabel, 640, 168);
  g.fillStyle = '#ffffff';
  g.font = '900 150px system-ui, sans-serif';
  g.fillText(d.score.toLocaleString(), 640, 330);
  g.fillStyle = '#ffc857';
  g.font = '900 52px system-ui, sans-serif';
  g.fillText(d.tier, 640, 410);
  // Challenge line: the card is the only thing that leaves the game, so
  // it carries the dare. Daily mode adds its own date line (local date).
  g.fillStyle = '#ffffff';
  g.font = '700 40px system-ui, sans-serif';
  g.fillText(`我打了 ${d.score.toLocaleString()} 分 · ${d.tier}，你行你上`, 640, 462);
  const isDailyCard = d.mode === 'daily';
  if (isDailyCard) {
    g.fillStyle = '#8fb8c8';
    g.font = '600 32px system-ui, sans-serif';
    g.fillText(`每日挑战 ${dailyLabel()}`, 640, 498);
  }
  const durLabel = d.mode === 'endless' ? '存活' : '局时长';
  const statsRow = [
    [durLabel, d.mode === 'endless' ? fmtDuration(d.durationSec) : `${d.durationSec}秒`],
    ['最高连击', `x${comboMultiplier(d.maxCombo).toFixed(1)}`],
    ['核心击杀', d.bossKills > 0 ? `×${d.bossKills}` : '—'],
  ];
  // Daily cards carry one extra line, so the stat rows move down to keep
  // every row clear of the one above (labels 548 / values 618).
  const labelY = isDailyCard ? 548 : 500;
  const valueY = isDailyCard ? 618 : 570;
  g.font = '700 34px system-ui, sans-serif';
  g.fillStyle = '#8fb8c8';
  statsRow.forEach(([label], i) => { g.fillText(label, 280 + i * 360, labelY); });
  g.fillStyle = '#ffffff';
  g.font = '900 56px system-ui, sans-serif';
  statsRow.forEach(([, value], i) => { g.fillText(value, 280 + i * 360, valueY); });
  g.fillStyle = '#8fb8c8';
  g.font = '600 26px system-ui, sans-serif';
  g.fillText(`CLOUDBURST · Cloud9 x JetBrains · ${new Date().toLocaleDateString()}`, 640, 670);
  lastShareCard = {
    score: d.score, tier: d.tier, combo: d.maxCombo, bossKills: d.bossKills,
    durationSec: d.durationSec, mode: d.mode, w: 1280, h: 720,
  };
  return c.toDataURL('image/png');
}

function toAttract() {
  clearTimeout(autoResetTimer);
  cancelAnimationFrame(rafId);
  state = 'attract';
  clearTargets();
  clearBanner();
  hide(resultsEl);
  hide(boardOverlay);
  hide(countdownEl);
  hide($('#tutorial'));
  hide(hud);
  arena.classList.remove('surge');
  sound.setBpm(120); // back to the base tempo on the menu
  const best = getDailyBest();
  $('#daily-best').textContent = best
    ? `今日最佳：${best.score.toLocaleString()} 分（${RANKS[best.tier].name}）`
    : `今日还没有人打过 — 来拿今日最佳`;
  const eb = getEndlessBest();
  $('#endless-best').textContent = eb
    ? `无尽最佳：${eb.score.toLocaleString()} 分（${ENDLESS_RANKS[eb.tier].name}）`
    : `无尽模式还没有人打过 — 3 条命，别点炸弹`;
  // Attract hook: machine best, read from the existing board key
  // (cloudburst-board-v1, top entry). Tier recomputed the same way the
  // results screen does it, so the name always matches the score.
  const board0 = getBoard()[0];
  $('#attract-best').textContent = board0
    ? `你的最佳：${board0.score.toLocaleString()} 分 · ${RANKS[rankFor(board0.score, board0.acc || 100).tier].name}`
    : '你的最佳：还没有分数，来打第一局';
  $('#attract-board').innerHTML = getBoard().length
    ? `<h3>本机排行榜</h3>${boardHTML()}`
    : '';
  show(attractEl);
  updateHud();
  startDemo(); // the attract screen is a live arena, not a still image
}

function togglePause() {
  if (state === 'playing') {
    state = 'paused';
    pauseStart = performance.now();
    cancelAnimationFrame(rafId);
    sound.setMusicPaused(true);
    syncPauseSoundBtn();
    show($('#pause-veil'));
    pauseBtn.innerHTML = '&#9654;'; // ▶ resume
  } else if (state === 'paused') {
    clockOffset += performance.now() - pauseStart;
    hide($('#pause-veil'));
    state = 'playing';
    sound.setMusicPaused(false);
    rafId = requestAnimationFrame(frame);
    pauseBtn.innerHTML = '&#9208;'; // ⏸ pause
  }
}

/** Pause-menu sound label, kept in sync with the real mute state. */
function syncPauseSoundBtn() {
  const b = $('#pause-sound-btn');
  if (b) b.textContent = sound.isMuted() ? '声音：关' : '声音：开';
}

// ---------- first-time tutorial ----------
// Shown once, before the very first round: three steps (tap to score,
// golden 5x / never tap a bomb, beat + combo). No "Mouse only", no
// keyboard anywhere in the copy — this build is fingers only.
const TUTORIAL_KEY = 'cloudburst-tutorial-v1';
function tutorialSeen() {
  try { return localStorage.getItem(TUTORIAL_KEY) === '1'; } catch { return true; }
}
function markTutorialSeen() {
  try { localStorage.setItem(TUTORIAL_KEY, '1'); } catch { /* ignore */ }
}
/** Enter a mode: first-timers get the 3-step guide, everyone else goes
 * straight to the fast countdown. `mode` is set before the guide shows,
 * so the guide's start button resumes into the mode the player picked. */
function beginMode(m) {
  sound.unlock(); sound.click();
  mode = m;
  if (m === 'daily') {
    dailySeed = seedFromDate();
    rng = mulberry32(dailySeed);
  } else {
    rng = Math.random;
  }
  if (!tutorialSeen()) { show($('#tutorial')); return; }
  startCountdown();
}

// ---------- input ----------
field.addEventListener('pointerdown', (ev) => {
  if (state !== 'playing') return;
  sound.unlock();
  const rect = field.getBoundingClientRect();
  const x = ev.clientX - rect.left;
  const y = ev.clientY - rect.top;
  const targetEl = ev.target.closest ? ev.target.closest('.target') : null;
  if (targetEl && targets.has(Number(targetEl.dataset.id))) {
    hitTarget(targets.get(Number(targetEl.dataset.id)));
  } else {
    missAt(x, y);
  }
});

// buttons — all tap, no keyboard anywhere in this build
$('#play-btn').addEventListener('click', () => beginMode('random'));
$('#daily-btn').addEventListener('click', () => beginMode('daily'));
$('#endless-btn').addEventListener('click', () => beginMode('endless'));
$('#tutorial-go-btn').addEventListener('click', () => {
  sound.click();
  markTutorialSeen();
  hide($('#tutorial'));
  startCountdown();
});
$('#again-btn').addEventListener('click', () => { if (resultsLocked()) return; sound.click(); clearTimeout(autoResetTimer); startCountdown(); });
$('#menu-btn').addEventListener('click', () => { if (resultsLocked()) return; sound.click(); toAttract(); });
$('#resume-btn').addEventListener('click', () => { sound.click(); togglePause(); });
// Pause menu must never be a dead end (audit): resume, restart, menu,
// and a sound switch all live here.
$('#restart-btn').addEventListener('click', () => {
  sound.click();
  hide($('#pause-veil'));
  clearTimeout(autoResetTimer);
  startCountdown();
});
$('#pause-menu-btn').addEventListener('click', () => {
  sound.click();
  hide($('#pause-veil'));
  toAttract();
});
$('#pause-sound-btn').addEventListener('click', () => {
  toggleMute();
  syncPauseSoundBtn();
  sound.click();
});
pauseBtn.addEventListener('click', () => { sound.click(); togglePause(); });
$('#board-btn').addEventListener('click', () => {
  sound.click();
  $('#board-list').innerHTML = `<h3>本机排行榜</h3>${boardHTML()}`;
  show(boardOverlay);
});
$('#board-close-btn').addEventListener('click', () => { sound.click(); hide(boardOverlay); });
$('#save-score-btn').addEventListener('click', () => {
  if (resultsLocked()) return;
  const input = $('#initials');
  const name = (input.value.trim() || '我').toUpperCase().slice(0, 3);
  const rank = addEntry({
    name, score: stats.score, hits: stats.hits,
    acc: stats.shots ? (stats.hits / stats.shots) * 100 : 0,
    flick: stats.bestFlickMs,
    mode,
  });
  hide($('#initials-row'));
  $('#results-rank').textContent = rank > 0 ? `已记入本机第 ${rank} 名。` : '已保存到排行榜。';
  $('#results-board').innerHTML = `<h3>本机排行榜</h3>${boardHTML(stats.score)}`;
  sound.record();
  updateHud();
});

// Share card: the tap must always answer (audit) — a visible toast on
// success AND on failure, never silence.
$('#share-btn').addEventListener('click', () => {
  if (resultsLocked()) return;
  sound.click();
  let url = null;
  try { url = buildShareCard(); } catch { url = null; }
  if (!url) { toast('成绩卡生成失败，请再试一次'); return; }
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = `cloudburst-score-${resultsData ? resultsData.score : 0}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('成绩卡已保存');
  } catch {
    toast('保存失败，请再试一次');
  }
});

// v5: haptics toggle (vibrate + screen shake), next to the sound button.
const vibrateBtn = $('#vibrate-btn');
if (vibrateBtn) {
  vibrateBtn.setAttribute('aria-pressed', String(hapticsOn));
  vibrateBtn.classList.toggle('off', !hapticsOn);
  vibrateBtn.addEventListener('click', () => {
    setHaptics(!hapticsOn);
    sound.click();
  });
}

// any touch on the results screen stops the auto-reset countdown
resultsEl.addEventListener('pointerdown', () => {
  clearTimeout(autoResetTimer);
  $('#auto-reset-note').textContent = '';
});

// No keyboard in this build: Douyin is fingers only. Space / R / P / M
// are gone on purpose — every action above is a tap target.

function toggleMute() {
  sound.setMuted(!sound.isMuted());
  soundBtn.setAttribute('aria-pressed', String(sound.isMuted()));
  soundBtn.innerHTML = sound.isMuted() ? '&#128263;' : '&#128266;';
}
soundBtn.addEventListener('click', toggleMute);

// auto-pause when the tab is hidden mid-round (booth safety)
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state === 'playing') togglePause();
});

// ---------- boot ----------
(function boot() {
  soundBtn.setAttribute('aria-pressed', String(sound.isMuted()));
  soundBtn.innerHTML = sound.isMuted() ? '&#128263;' : '&#128266;';
  syncPauseSoundBtn();
  // Narrow screens: fold the how-to into its "玩法详情" disclosure at boot
  // (and whenever the breakpoint is crossed), so the three mode buttons
  // sit on the first screen. Desktop keeps the text open, as before.
  const howtoDetails = document.getElementById('howto-details');
  const narrowMq = window.matchMedia('(max-width: 720px)');
  const syncHowto = () => { if (howtoDetails) howtoDetails.open = !narrowMq.matches; };
  narrowMq.addEventListener('change', syncHowto);
  syncHowto();
  toAttract();
})();

// ---------- test hooks (public API for the CDP play-test driver) ----------
// These properties are intentionally exposed: the automated play-test reads
// state/stats/targets and drives startNow/endNow/spawn/pause through them.
// They are not dead code — see docs/methodology.md.
window.__cloudburst = {
  get state() { return state; },
  get resultsLocked() { return resultsLocked(); },
  get stats() { return stats; },
  get targets() { return [...targets.values()].map((t) => ({ id: t.id, kind: t.kind, x: t.x, y: t.y, d: t.diameter, life: t.lifetime })); },
  get spawnStats() { return { ...spawnStats }; },
  get buffs() {
    const t = now();
    return {
      double: Math.max(0, buffs.double - t),
      freeze: Math.max(0, buffs.freeze - t),
      frenzy: Math.max(0, buffs.frenzy - t),
    };
  },
  get boss() { return bossRec ? { hitsLeft: bossHitsLeft, hitsMax: bossHitsMax, x: bossRec.x, y: bossRec.y, vx: bossRec.vx, vy: bossRec.vy, scale: bossRec.bossScale ?? 1, lowHp: bossHitsLeft <= 10 } : null; },
  get mode() { return mode; },
  get dailySeed() { return dailySeed; },
  get bonusSeconds() { return bonusSeconds; },
  get beatHits() { return beatHits.size; },
  // v4 (endless) state
  get lives() { return lives; },
  get shield() { return shieldUp; },
  get scoreMult() { return scoreMult; },
  get bossKills() { return bossKills; },
  get bossCount() { return bossCount; },
  get bossTimeLeft() { return bossRec && bossDeadline ? Math.max(0, (bossDeadline - now()) / 1000) : null; },
  get survivalSec() { return elapsed(); },
  get difficultyTier() { return isEndless() ? endlessTier(elapsed()) : 0; },
  get spawnIntervalMs() { return isEndless() ? endlessSpawnIntervalMs(endlessTier(elapsed())) : null; },
  get surpriseFires() { return surpriseFires; },
  get endlessBest() { return getEndlessBest(); },
  get deathCause() { return deathCause; },
  get lastHit() { return lastHit ? { ...lastHit } : null; },
  get perfects() { return stats.perfects; },
  // v5 state
  get bossTutorial() { return { shown: bossTutorialShown, text: bossTutorialText, count: bossTutorialCount }; },
  breatherActive: () => breatherUntil > now(),
  breatherLeftMs: () => Math.max(0, breatherUntil - now()),
  get heartbeatCount() { return heartbeatCount; },
  get haptics() { return { on: hapticsOn, vibrateSupported: vibrateSupported(), screenShake: screenShakeOn, reducedMotion: prefersReducedMotion }; },
  hapticLog: () => hapticLog.slice(),
  get lastShareCard() { return lastShareCard ? { ...lastShareCard } : null; },
  shareCardDataURL: () => buildShareCard(),
  perfectAt: (beatPos) => {
    // Deterministic PERFECT math probe: offset of a synthetic beat
    // position, using the live beat length (BPM-aware).
    const beatS = sound.beatInfo().bpm ? 60 / sound.beatInfo().bpm : 0.5;
    const offsetMs = (beatPos - Math.round(beatPos)) * beatS * 1000;
    return { offsetMs, perfect: Math.abs(offsetMs) <= PERFECT_WINDOW_MS, windowMs: PERFECT_WINDOW_MS };
  },
  perfectOffsetMs: () => sound.perfectOffsetMs(),
  rollSpecial: () => maybeSpawnSpecial(true),
  get rank() {
    const acc = stats.shots ? (stats.hits / stats.shots) * 100 : 100;
    return rankFor(stats.score, acc, ranksForMode());
  },
  soundCheck: () => sound.soundCheck(),
  musicCheck: () => sound.musicCheck(),
  sfxCheck: (name) => sound.sfxCheck(name),
  musicPlaying: () => sound.isMusicPlaying(),
  noteLog: () => sound.noteLog(),
  quantizeStats: () => sound.quantizeStats(),
  testNote: (deg) => sound.testNote(deg),
  clockAnchor: () => sound.clockAnchor(),
  beatInfo: () => sound.beatInfo(),
  beatsElapsed: () => sound.beatsElapsed(),
  roundBeat: () => roundBeat(),
  startCapture: () => sound.startCapture(),
  stopCapture: () => sound.stopCapture(),
  get remaining() { return remaining(); },
  start: () => { if (state === 'attract' || state === 'results') { mode = 'random'; startCountdown(); } },
  startNow: () => {
    sound.unlock();
    if (state === 'attract' || state === 'results' || state === 'countdown') {
      mode = 'random'; // same as the Play button — a fresh 90s round, not
      // whatever mode the previous round ran in
      hide(attractEl); hide(resultsEl); hide(countdownEl); startRound();
    }
  },
  startDailyNow: () => {
    sound.unlock();
    if (state === 'attract' || state === 'results' || state === 'countdown') {
      mode = 'daily';
      dailySeed = seedFromDate();
      rng = mulberry32(dailySeed);
      hide(attractEl); hide(resultsEl); hide(countdownEl); startRound();
    }
  },
  startEndlessNow: () => {
    sound.unlock();
    if (state === 'attract' || state === 'results' || state === 'countdown') {
      mode = 'endless';
      rng = Math.random;
      hide(attractEl); hide(resultsEl); hide(countdownEl); startRound();
    }
  },
  // Test-only time travel: shifts the game clock forward so boss spawns,
  // difficulty tiers and surprise timing can be verified without waiting
  // out real minutes. The music clock is untouched (spawns keep their
  // beat grid); only elapsed()-driven logic jumps.
  skipTime: (sec) => { if (state === 'playing') startAt -= sec * 1000; },
  setBossTimeLeft: (sec) => { if (bossRec) bossDeadline = now() + sec * 1000; },
  endNow: () => { if (state === 'playing') endRound(); },
  spawn: () => spawnTarget(),
  spawnFresh: () => { const r = spawnTarget(); return { id: r.id, kind: r.kind, life: r.lifetime }; },
  spawnSpecial: (kind) => spawnTarget(kind),
  spawnBoss: () => { if (state === 'playing' && !bossRec) { bossSpawned = true; const rec = spawnTarget('boss'); announceBoss(rec); return rec; } return null; },
  triggerSurprise: () => { if (state === 'playing' && !surpriseDone) fireSurprise(); },
  pause: () => togglePause(),
  toAttract: () => toAttract(),
  resetTutorial: () => { try { localStorage.removeItem(TUTORIAL_KEY); } catch { /* ignore */ } },
  tutorialSeen: () => tutorialSeen(),
  version: '5.0.0-portrait-douyin',
};
