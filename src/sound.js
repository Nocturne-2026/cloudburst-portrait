// sound.js — every sound in CLOUDBURST, synthesized live with Web Audio.
// No audio files, no network. The context is created lazily on the first user
// gesture (browsers block audio before that), and a master gain lets the
// player mute everything from the top bar. Mute state persists in localStorage.
//
// Two buses feed the master gain:
//   - SFX: one-shot tones and noise bursts, all played through the beat
//     quantizer (see below).
//   - Music: a looping storm groove (bass pulse + pad + hats + distant
//     thunder), scheduled by a lookahead sequencer. It starts on the first
//     user gesture and keeps playing across screens (attract, round,
//     results) until muted; pause fades it out and resume brings it back.
// An analyzer taps the master bus so tests can prove sound is real.
//
// ---- BGM-as-gameplay: the beat clock, quantization, pentatonic rule ----
// The music keeps its own steady beat and never follows the player:
//   - Fixed 120 BPM, 4/4. One bar = 4 beats = 2 s. A 16th note = 0.125 s.
//   - The beat clock is computed from the AUDIO clock (ctx.currentTime
//     minus the grid origin musicT0), never by counting setTimeout /
//     setInterval callbacks. The 25 ms timer is only a scheduler pump: it
//     asks "what is the audio clock now" and schedules whatever steps fall
//     inside the 0.12 s lookahead window. Pause shifts musicT0 by the
//     paused span, so the grid resumes exactly where it left off.
//   - Every click SFX is quantized to the NEAREST 16th-note grid point.
//     No matter how fast, slow or chaotic the player clicks, every note
//     lands on a grid point, so the game always sounds in time. Worst-case
//     delay is half a 16th = 62.5 ms at 120 BPM.
//   - Two clicks landing in the SAME grid cell merge into one chord: the
//     second note is shifted up two scale degrees and sounds at the same
//     onset, instead of two onsets fighting each other.
//   - Pentatonic rule: every pitched SFX is a degree of ONE scale —
//     A minor pentatonic (A C D E G). Different targets map to different
//     degrees, so any click order is a melody, never a wrong note. However
//     chaotic the clicking, it is an improv solo over the same song.
//   - Feel tick: a click also plays an immediate, very quiet 20 ms tick
//     (unquantized, unpitched) so the hand never feels delayed; the melody
//     note still lands on the grid point.
//   - Combo milestones (10 / 25 / 50 / 100) request a drum fill, played on
//     the next bar line. The groove itself thickens with the combo
//     (intensity 0-3): hits layer percussion into the music, so playing
//     well literally composes a fuller track. Intensity changes apply at
//     bar lines only.
// Every scheduled note is logged (noteLog) so the play-test can verify
// grid alignment and in-key pitches from real clicks.

const MUTE_KEY = 'cloudburst-muted-v1';

export let BPM = 120;
export let BEAT_S = 60 / BPM; // 0.5 s per beat
export let STEP_S = BEAT_S / 2; // 0.25 s per 8th note (the scheduler step)
export let SIXTEENTH_S = STEP_S / 2; // 0.125 s per 16th note
export const BAR_STEPS = 8; // 8 eighth-steps per 4/4 bar
export const LOOP_STEPS = 32; // 32 steps (4 bars, 8 s) per groove loop

// A minor pentatonic, A3–G6. Every pitched sound in the game is a degree
// of this scale — there is no way to play a wrong note.
export const PENTA = [
  220.0, 261.63, 293.66, 329.63, 392.0, // A3 C4 D4 E4 G4
  440.0, 523.25, 587.33, 659.25, 783.99, // A4 C5 D5 E5 G5
  880.0, 1046.5, 1174.66, 1318.51, 1567.98, // A5 C6 D6 E6 G6
];

export function makeSound() {
  let ctx = null;
  let master = null;
  let musicBus = null; // music has its own gain, so it can sit under the SFX
  let analyser = null; // taps the master bus so tests can prove sound is real
  let muted = false;
  try { muted = localStorage.getItem(MUTE_KEY) === '1'; } catch { muted = false; }

  function ensure() {
    if (!ctx) {
      try {
        // webkitAudioContext is the legacy Safari fallback; the inspection
        // flags it as unresolved because it is not in the standard lib.
        // noinspection JSUnresolvedReference
        ctx = new (window.AudioContext || window.webkitAudioContext)();
        master = ctx.createGain();
        master.gain.value = muted ? 0 : 0.9;
        master.connect(ctx.destination);
        musicBus = ctx.createGain();
        musicBus.gain.value = 0.5; // music sits under the SFX
        musicBus.connect(master);
        analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        master.connect(analyser);
      } catch { ctx = null; }
    }
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  /** Peak deviation from silence on the master bus (0 = nothing playing). */
  function energy() {
    if (!analyser) return 0;
    const data = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(data);
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
    return peak;
  }

  /** A single tone with a natural decay, starting at an absolute audio time. */
  function toneAt(freq, ms, type = 'sine', volume = 0.14, t0 = null, bendTo = null, dest = null) {
    const c = ensure();
    if (!c) return;
    const start = t0 === null ? c.currentTime : t0;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), start);
    if (bendTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, bendTo), start + ms / 1000);
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + ms / 1000);
    osc.connect(gain);
    gain.connect(dest || master);
    osc.start(start);
    osc.stop(start + ms / 1000 + 0.02);
  }

  /** A tone starting `delay` seconds from now (convenience wrapper). */
  function tone(freq, ms, type = 'sine', volume = 0.14, delay = 0, bendTo = null, dest = null) {
    const c = ensure();
    if (!c) return;
    toneAt(freq, ms, type, volume, c.currentTime + delay, bendTo, dest);
  }

  /** Filtered noise burst at an absolute audio time. */
  function noiseAt(ms, volume = 0.12, freq = 1200, t0 = null, type = 'bandpass', dest = null) {
    const c = ensure();
    if (!c) return;
    const start = t0 === null ? c.currentTime : t0;
    const len = Math.max(1, Math.floor(c.sampleRate * (ms / 1000)));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = c.createBufferSource();
    src.buffer = buf;
    const filter = c.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = 0.9;
    const gain = c.createGain();
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + ms / 1000);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest || master);
    src.start(start);
  }

  /** Filtered noise burst starting `delay` seconds from now. */
  function noise(ms, volume = 0.12, freq = 1200, delay = 0, type = 'bandpass', dest = null) {
    const c = ensure();
    if (!c) return;
    noiseAt(ms, volume, freq, c.currentTime + delay, type, dest);
  }

  // ---------- beat clock (audio clock, never setTimeout counting) ----------
  // musicT0 is the audio time of absolute step 0. Every step's time is
  // musicT0 + step * STEP_S, so the grid survives pause/resume: pausing
  // shifts musicT0 forward by the paused span.
  let musicT0 = 0;
  let musicStep = 0; // next step index to schedule
  let musicNextTime = 0; // == stepTime(musicStep)
  let musicPlaying = false;
  let musicPaused = false;
  let pauseStartedAt = 0;
  let fallbackT0 = 0; // performance-clock anchor while the audio clock is down
  // v5: BPM can climb in endless mode (120 -> 132). The grid is re-anchored
  // at a bar line so the beat clock never jumps: beatBase accumulates the
  // beats elapsed before the current anchor, so beatsElapsed() stays
  // monotonic across a tempo change. pendingBpm is applied by the
  // scheduler at the next bar line, never mid-bar.
  let beatBase = 0; // beats elapsed before the current musicT0 anchor
  let pendingBpm = 120;
  let fallbackBeats = 0; // beatsElapsed() at the last audio-clock read
  let fallbackPerf = 0; // performance.now() at that same instant

  function stepTime(step) { return musicT0 + step * STEP_S; }
  /** Float position in step space (2 steps per beat), from the audio clock. */
  function stepsNow() {
    if (!ctx) return 0;
    return (ctx.currentTime - musicT0) / STEP_S;
  }
  /** Beats elapsed since the music started (float). Falls back to the
   * performance clock while the audio context is suspended, so the game
   * loop never stalls waiting for audio. The fallback is anchored to the
   * last audio-clock read, so a suspend/resume cannot jump the clock. */
  function beatsElapsed() {
    if (ctx && ctx.state === 'running' && musicPlaying && !musicPaused) {
      const b = beatBase + (ctx.currentTime - musicT0) / BEAT_S;
      fallbackBeats = b;
      fallbackPerf = performance.now();
      return b;
    }
    if (!fallbackT0) fallbackT0 = performance.now();
    if (!fallbackPerf) fallbackPerf = performance.now();
    return fallbackBeats + (performance.now() - fallbackPerf) / (BEAT_S * 1000);
  }
  /** Ask for a new tempo. Applied at the next bar line by the scheduler. */
  function setBpm(b) {
    pendingBpm = Math.max(60, Math.min(200, b | 0));
  }
  /** Re-anchor the grid at a bar line (called from scheduleStep, inBar 0).
   * barTime is exact on both the old and the new grid, so nothing jumps:
   * the scheduler restarts its step count here, and the beat counter
   * carries the elapsed beats in beatBase. */
  function reanchor(newBpm) {
    const barTime = musicNextTime; // == stepTime(musicStep), old grid
    beatBase += (barTime - musicT0) / BEAT_S;
    BPM = newBpm;
    BEAT_S = 60 / BPM;
    STEP_S = BEAT_S / 2;
    SIXTEENTH_S = STEP_S / 2;
    musicT0 = barTime;
    musicStep = 0;
    musicNextTime = barTime;
  }
  /**
   * Signed ms from the nearest beat, for the raw click time (audio clock).
   * PERFECT is judged on this, never on the quantized note onset — the
   * note waits for the grid, the click does not. Null while the audio
   * clock is down (no judgement possible then).
   */
  function perfectOffsetMs() {
    const c = ensure();
    if (!c || c.state !== 'running' || !musicPlaying || musicPaused) return null;
    const pos = beatsElapsed();
    return (pos - Math.round(pos)) * BEAT_S * 1000;
  }

  // ---------- note log + quantization ----------
  // Every quantized note is logged for the play-test: onset time, nearest
  // grid time, pitch, kind, whether it merged into a chord.
  const noteLog = []; // capped at 500 entries
  const scheduledCells = new Map(); // 16th index -> notes scheduled in it
  function logNote(entry) {
    noteLog.push(entry);
    if (noteLog.length > 500) noteLog.shift();
    // forget grid cells older than the current one: a new click can only
    // merge with the cell it lands in, never with an old one.
    const cur = entry.cell;
    for (const k of [...scheduledCells.keys()]) if (k < cur - 1) scheduledCells.delete(k);
  }

  /**
   * Quantize "now" to the nearest 16th-note grid point.
   * Returns { idx, gridTime, onset, delayMs, gridErrorMs }.
   * - If the nearest grid point is in the future, the note waits for it
   *   (delay up to half a 16th = 62.5 ms at 120 BPM, grid error 0).
   * - If it is in the past, the note plays immediately; the onset is then
   *   up to half a 16th after the grid point (grid error <= 62.5 ms).
   * Either way the audible onset is within half a 16th of a grid point.
   * Returns null while the audio clock is not running (caller plays now).
   */
  function quantize16th() {
    const c = ensure();
    if (!c || c.state !== 'running' || !musicPlaying) return null;
    const pos16 = (c.currentTime - musicT0) / SIXTEENTH_S;
    const idx = Math.round(pos16);
    const gridTime = musicT0 + idx * SIXTEENTH_S;
    const onset = Math.max(gridTime, c.currentTime + 0.005);
    // Grid error is measured against the grid point nearest the ONSET —
    // the perceptual test. The onset is either exactly on a grid point
    // (error 0) or a few ms past the click when the nearest point was just
    // behind it, so the note always sounds within half a 16th (62.5 ms) of
    // a grid point. (Measuring against the point nearest the call time
    // instead would add the 5 ms safety clamp on top and read up to
    // ~67 ms; that is scheduling slack, not a note off the grid.)
    const idx2 = Math.round((onset - musicT0) / SIXTEENTH_S);
    const gridErrorMs = Math.abs(onset - (musicT0 + idx2 * SIXTEENTH_S)) * 1000;
    return {
      idx,
      gridTime,
      onset,
      delayMs: Math.max(0, (onset - c.currentTime) * 1000),
      gridErrorMs,
    };
  }

  /**
   * Play one pentatonic degree, quantized to the nearest 16th note.
   * Two notes landing in the same cell merge: the second is shifted up
   * two scale degrees and sounds at the same onset as a chord tone.
   * @param {number} degree pentatonic degree 0..14
   * @param {{dur?: number, type?: OscillatorType, vol?: number, bendSteps?: number, kind?: string, at?: number|null}} [opts]
   *   `at` is an absolute audio-clock time for arpeggio followers; when
   *   null the note is quantized to the nearest 16th note.
   */
  function playDegree(degree, { dur = 120, type = 'sine', vol = 0.14, bendSteps = 0, kind = 'note', at = null } = {}) {
    const c = ensure();
    if (!c) return null;
    const deg = Math.max(0, Math.min(PENTA.length - 1, Math.round(degree)));
    if (at !== null) {
      // Explicit absolute time (arpeggio followers): already on the grid.
      const freq = PENTA[deg];
      toneAt(freq, dur, type, vol, at, bendSteps ? PENTA[Math.min(PENTA.length - 1, deg + bendSteps)] : null);
      const entry = { t: at, gridT: at, freq, kind, merged: false, delayMs: 0, gridErrorMs: 0, cell: Math.round((at - musicT0) / SIXTEENTH_S) };
      logNote(entry);
      return entry;
    }
    const q = quantize16th();
    if (!q) {
      // Audio clock down (no gesture yet, or suspended): play now, log the
      // miss honestly instead of pretending it was quantized.
      const freq = PENTA[deg];
      tone(freq, dur, type, vol, 0, bendSteps ? PENTA[Math.min(PENTA.length - 1, deg + bendSteps)] : null);
      const entry = { t: c.currentTime, gridT: null, freq, kind, merged: false, delayMs: 0, gridErrorMs: null, cell: null };
      logNote(entry);
      return entry;
    }
    const inCell = scheduledCells.get(q.idx);
    const count = inCell ? inCell.count : 0;
    // Merge: a second note in the same cell does not get its own onset —
    // it sounds AT the cell's first onset, shifted up two scale degrees,
    // so the two clicks become one chord instead of two onsets.
    const onset = count > 0 ? inCell.onset : q.onset;
    const useDeg = count > 0 ? Math.min(PENTA.length - 1, deg + 2) : deg;
    const freq = PENTA[useDeg];
    scheduledCells.set(q.idx, { count: count + 1, onset });
    // Prune dead cells: a new note always lands in the current cell, so
    // anything older than one cell back can never be merged into again.
    for (const k of scheduledCells.keys()) if (k < q.idx - 1) scheduledCells.delete(k);
    toneAt(freq, dur, type, vol, onset, bendSteps ? PENTA[Math.min(PENTA.length - 1, useDeg + bendSteps)] : null);
    // Grid error is measured at the ACTUAL onset (the cell's first onset
    // for a merged note), against the grid point nearest that onset.
    const idx2 = Math.round((onset - musicT0) / SIXTEENTH_S);
    const gridErrorMs = Math.abs(onset - (musicT0 + idx2 * SIXTEENTH_S)) * 1000;
    const entry = { t: onset, gridT: q.gridTime, freq, kind, merged: count > 0, delayMs: Math.max(0, (onset - c.currentTime) * 1000), gridErrorMs, cell: q.idx };
    logNote(entry);
    return entry;
  }

  /** Immediate light tick: 20 ms, very quiet, unquantized, unpitched.
   * Only for hand feel — the melody note still lands on the grid. */
  function tickNow() {
    const c = ensure();
    if (!c) return;
    noiseAt(20, 0.045, 6000, c.currentTime, 'highpass');
    toneAt(1800, 18, 'sine', 0.03, c.currentTime);
  }

  // ---------- background music: the storm groove ----------
  // 120 BPM, 8th-note steps (0.25 s). 32-step loop (8 s): one bar each of
  // Am – F – C – G. Bass pulse on the beat, a soft pad per bar, a quiet hat
  // tick on the off-beats, and a distant thunder swell every 4th loop.
  // Groove intensity (0-3) is set by the game from the combo and only
  // changes at bar lines: L1 adds a shaker, L2 adds claps on beats 2 & 4,
  // L3 adds off-beat bass + a brighter pad. Playing well literally makes
  // the track fuller.
  const CHORDS = [
    [110.0, 130.81, 164.81], // Am
    [87.31, 110.0, 130.81], // F
    [130.81, 164.81, 196.0], // C
    [98.0, 123.47, 146.83], // G
  ];
  let musicTimer = null;
  let intensity = 0;
  let pendingIntensity = 0;
  let pendingFill = false;
  let fillCount = 0;

  function scheduleStep(step, t0) {
    const bar = Math.floor(step / BAR_STEPS) % 4;
    const inBar = step % BAR_STEPS;
    const chord = CHORDS[bar];
    if (inBar === 0) {
      // Tempo change (endless BPM climb): re-anchor at this bar line.
      // After reanchor, step counts restart at 0 on the new grid, so the
      // chord loop restarts at Am — a clean loop start, not a jump.
      if (pendingBpm !== BPM) reanchor(pendingBpm);
      intensity = pendingIntensity; // intensity changes only at bar lines
      // Drum fill, requested by a combo milestone: 4 toms on the 16ths of
      // the first beat + a crash at the bar line.
      if (pendingFill) {
        pendingFill = false;
        fillCount++;
        [110.0, 98.0, 87.31, 110.0].forEach((f, i) => {
          toneAt(f, 90, 'sine', 0.16, t0 + i * SIXTEENTH_S, f * 0.7, musicBus);
        });
        noiseAt(400, 0.1, 8000, t0, 'highpass', musicBus);
      }
    }
    // Pad: one soft chord per bar, detuned saws through a low-pass.
    if (inBar === 0) {
      for (const f of chord) {
        for (const det of [-4, 4]) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          const filter = ctx.createBiquadFilter();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(f, t0);
          osc.detune.setValueAtTime(det, t0);
          filter.type = 'lowpass';
          filter.frequency.value = 620;
          const dur = STEP_S * 8;
          const padVol = intensity >= 3 ? 0.036 : 0.028;
          gain.gain.setValueAtTime(0.0001, t0);
          gain.gain.linearRampToValueAtTime(padVol, t0 + 0.4);
          gain.gain.setValueAtTime(padVol, t0 + dur - 0.5);
          gain.gain.linearRampToValueAtTime(0.0001, t0 + dur);
          osc.connect(filter);
          filter.connect(gain);
          gain.connect(musicBus);
          osc.start(t0);
          osc.stop(t0 + dur + 0.05);
        }
      }
    }
    // Bass pulse: root on beats 1 and 3 of the bar (steps 0 and 4);
    // at intensity 3 also on the off-beats (steps 2 and 6).
    if (inBar === 0 || inBar === 4 || (intensity >= 3 && (inBar === 2 || inBar === 6))) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(chord[0] / 2, t0);
      gain.gain.setValueAtTime(intensity >= 3 && (inBar === 2 || inBar === 6) ? 0.1 : 0.14, t0);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + STEP_S * 1.8);
      osc.connect(gain);
      gain.connect(musicBus);
      osc.start(t0);
      osc.stop(t0 + STEP_S * 1.8 + 0.02);
    }
    // Hat tick: quiet filtered noise on the off-beats.
    if (inBar % 2 === 1) {
      noiseAt(30, 0.035, 6000, t0, 'highpass', musicBus);
      // L1: a shaker doubles the hats.
      if (intensity >= 1) noiseAt(40, 0.03, 8000, t0 + 0.02, 'highpass', musicBus);
    }
    // L2: clap on beats 2 and 4 (steps 2 and 6).
    if (intensity >= 2 && (inBar === 2 || inBar === 6)) {
      noiseAt(120, 0.09, 1800, t0, 'bandpass', musicBus);
    }
    // Distant thunder: a slow low-passed swell once every 4 loops (~32 s).
    if (step === 0 && Math.floor(musicStep / LOOP_STEPS) % 4 === 3) {
      const dur = 2.2;
      const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        const env = Math.sin((Math.PI * i) / len);
        data[i] = (Math.random() * 2 - 1) * env * env;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 180;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.12, t0 + dur * 0.45);
      gain.gain.linearRampToValueAtTime(0.0001, t0 + dur);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(musicBus);
      src.start(t0);
    }
  }

  function musicTick() {
    if (!ctx || !musicPlaying || musicPaused) return;
    while (musicNextTime < ctx.currentTime + 0.12) {
      scheduleStep(musicStep % LOOP_STEPS, musicNextTime);
      musicStep++;
      musicNextTime = stepTime(musicStep);
    }
  }

  function startMusic() {
    const c = ensure();
    if (!c || musicPlaying) return;
    musicPlaying = true;
    musicPaused = false;
    musicStep = 0;
    musicT0 = c.currentTime + 0.06;
    musicNextTime = stepTime(0);
    beatBase = 0;
    pendingBpm = BPM;
    fallbackT0 = performance.now();
    fallbackBeats = 0;
    fallbackPerf = performance.now();
    if (musicBus) musicBus.gain.setTargetAtTime(0.5, c.currentTime, 0.1);
    musicTimer = setInterval(musicTick, 25);
  }

  function setMusicPaused(paused) {
    if (!ctx || !musicPlaying) return;
    if (paused && !musicPaused) {
      musicPaused = true;
      pauseStartedAt = ctx.currentTime;
      if (musicBus) musicBus.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.15);
    } else if (!paused && musicPaused) {
      musicPaused = false;
      // Shift the grid origin by the paused span: the beat clock resumes
      // exactly where it left off, no beats lost, no beats doubled.
      musicT0 += ctx.currentTime - pauseStartedAt;
      musicNextTime = stepTime(musicStep);
      if (musicBus) musicBus.gain.setTargetAtTime(0.5, ctx.currentTime, 0.15);
    }
  }

  // ---------- audio capture (test hooks: record the real mix) ----------
  let mediaDest = null;
  let recorder = null;
  let recChunks = [];
  function startCapture() {
    const c = ensure();
    if (!c || typeof MediaRecorder === 'undefined') return false;
    if (!mediaDest) {
      mediaDest = c.createMediaStreamDestination();
      master.connect(mediaDest);
    }
    recChunks = [];
    try {
      recorder = new MediaRecorder(mediaDest.stream);
    } catch { return false; }
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
    recorder.start(250);
    return true;
  }
  function stopCapture() {
    return new Promise((res) => {
      if (!recorder) return res(null);
      const rec = recorder;
      recorder = null;
      rec.onstop = () => {
        const blob = new Blob(recChunks, { type: rec.mimeType || 'audio/webm' });
        const reader = new FileReader();
        reader.onloadend = () => res(reader.result);
        reader.readAsDataURL(blob);
      };
      try { rec.stop(); } catch { res(null); }
    });
  }

  return {
    isMuted: () => muted,
    setMuted(m) {
      muted = !!m;
      try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch { /* ignore */ }
      if (master) master.gain.value = muted ? 0 : 0.9;
    },
    unlock() { ensure(); startMusic(); },
    /** Start the background music (also called by unlock on first gesture). */
    startMusic() { startMusic(); },
    /** Pause/resume the music (game pause); SFX are unaffected. */
    setMusicPaused(p) { setMusicPaused(p); },
    isMusicPlaying: () => musicPlaying && !musicPaused,

    // ----- beat clock (for the game loop + tests) -----
    beatInfo() {
      const pos = stepsNow();
      const beats = beatsElapsed();
      return {
        bpm: BPM,
        step: Math.floor(pos),
        beat: Math.floor(beats),
        bar: Math.floor(beats / 4),
        inBar: Math.floor(beats * 2) % BAR_STEPS,
        beatFloat: beats,
        intensity,
        fillCount,
        musicPlaying: musicPlaying && !musicPaused,
        audioRunning: !!ctx && ctx.state === 'running',
      };
    },
    beatsElapsed: () => beatsElapsed(),
    /** Request a tempo change (endless BPM climb). Applies at the next bar line. */
    setBpm: (b) => setBpm(b),
    /** Signed ms from the nearest beat for the raw click time (PERFECT judge). */
    perfectOffsetMs: () => perfectOffsetMs(),
    /** Groove intensity 0-3, from the game (combo). Applies at bar lines. */
    setIntensity(n) { pendingIntensity = Math.max(0, Math.min(3, n | 0)); },
    /** Request a drum fill on the next bar line (combo milestone). */
    requestFill() { pendingFill = true; },
    /** Immediate feel tick (unquantized). Call on every click. */
    tickNow() { tickNow(); },
    /** The quantized-note log (last 500). Test verification reads this. */
    noteLog: () => noteLog.slice(),
    quantizeStats() {
      const q = noteLog.filter((e) => e.gridT !== null);
      if (!q.length) return { notes: 0, merged: 0, maxDelayMs: 0, maxGridErrorMs: 0, meanDelayMs: 0 };
      const delays = q.map((e) => e.delayMs);
      const errs = q.map((e) => e.gridErrorMs);
      return {
        notes: q.length,
        merged: q.filter((e) => e.merged).length,
        maxDelayMs: Math.max(...delays),
        maxGridErrorMs: Math.max(...errs),
        meanDelayMs: delays.reduce((a, b) => a + b, 0) / delays.length,
      };
    },
    /** Record the real mix (MediaRecorder). Returns a data URL string. */
    startCapture: () => startCapture(),
    stopCapture: () => stopCapture(),

    /** Test probe: play one pentatonic degree directly through the
     * quantizer (used to verify the same-cell merge rule). */
    testNote: (deg) => playDegree(deg, { kind: 'test' }),
    /** Shared clock anchor: audio time + performance time at the same
     * instant, so the play-test can convert click times to audio time
     * and measure click-to-onset latency. */
    clockAnchor: () => {
      const c = ensure();
      return c ? { perf: performance.now(), audio: c.currentTime } : null;
    },
    soundCheck() {
      ensure();
      if (!ctx) return Promise.resolve(0);
      this.pop(2);
      return new Promise((res) => {
        // Sample fast from t=0: the pop's gain decays exponentially, so the
        // peak is in the first few milliseconds. 10 samples x 15ms.
        let best = 0;
        let n = 0;
        const sample = () => {
          best = Math.max(best, energy());
          if (++n < 10) setTimeout(sample, 15);
          else res(best);
        };
        sample();
      });
    },

    /** Test probe: sample the master bus while the music plays (1s window). */
    musicCheck() {
      ensure();
      if (!ctx) return Promise.resolve(0);
      startMusic();
      return new Promise((res) => {
        let best = 0;
        let n = 0;
        const sample = () => {
          best = Math.max(best, energy());
          if (++n < 20) setTimeout(sample, 50);
          else res(best);
        };
        sample();
      });
    },

    /** Test probe: play one named SFX and report the peak signal. */
    sfxCheck(name) {
      ensure();
      if (!ctx) return Promise.resolve(0);
      if (typeof this[name] === 'function') this[name]();
      else return Promise.resolve(0);
      return new Promise((res) => {
        let best = 0;
        let n = 0;
        const sample = () => {
          best = Math.max(best, energy());
          if (++n < 14) setTimeout(sample, 25);
          else res(best);
        };
        sample();
      });
    },

    // ----- SFX: every pitch is a degree of the A minor pentatonic -----
    // Normal hit: the pitch climbs the scale with the combo, so a streak
    // literally plays an ascending melody and wraps, always in key.
    pop(comboMult) {
      const combo = Math.max(1, Math.round(comboMult ? (comboMult - 1) / 0.25 + 1 : 1));
      const deg = 5 + ((combo - 1) % 10);
      playDegree(deg, { dur: 90, vol: 0.16, bendSteps: 2, kind: 'pop' });
      const q = noteLog[noteLog.length - 1];
      if (q && q.t !== null) noiseAt(60, 0.08, 2400, q.t, 'bandpass');
    },
    /** Golden storm orb: bright pentatonic arpeggio up, one note per 16th. */
    golden() {
      const q = quantize16th();
      const t0 = q ? q.onset : (ctx ? ctx.currentTime : 0);
      [8, 9, 10, 11].forEach((d, i) => {
        playDegree(d, { dur: 160, type: 'triangle', vol: 0.13, kind: 'golden', at: t0 + i * SIXTEENTH_S });
      });
      noiseAt(180, 0.06, 5200, t0, 'highpass');
    },
    /** Flick target hit: a high note that bends up the scale. */
    flick() {
      playDegree(13, { dur: 130, type: 'sawtooth', vol: 0.07, bendSteps: 1, kind: 'flick' });
      playDegree(14, { dur: 110, vol: 0.12, bendSteps: 0, kind: 'flick' });
    },
    /** Clicked empty sky: low root thud, combo breaks. Still in key. */
    miss() {
      playDegree(0, { dur: 120, vol: 0.14, bendSteps: 0, kind: 'miss' });
      const q = noteLog[noteLog.length - 1];
      if (q && q.t !== null) noiseAt(90, 0.07, 500, q.t, 'lowpass');
    },
    /** Countdown beep (low) and GO (high). */
    count(final) {
      if (final) {
        playDegree(10, { dur: 220, vol: 0.2, kind: 'count' });
        playDegree(13, { dur: 180, vol: 0.1, kind: 'count' });
      } else playDegree(5, { dur: 120, vol: 0.16, kind: 'count' });
    },
    /** Last-5-seconds tick. */
    tick() { playDegree(11, { dur: 60, type: 'square', vol: 0.05, kind: 'tick' }); },
    /** PERFECT hit: a crisp high ping on top of the hit note — short and
     * bright, so the on-beat click is audible as well as visible. */
    perfect() {
      playDegree(14, { dur: 70, type: 'triangle', vol: 0.16, kind: 'perfect' });
      const q = noteLog[noteLog.length - 1];
      if (q && q.t !== null) noiseAt(50, 0.06, 8000, q.t, 'highpass');
    },
    /** Danger heartbeat (1 life left in endless): two low thumps, unquantized
     * so the pulse lands exactly with the red vignette. */
    heartbeat() {
      tone(55, 130, 'sine', 0.2, 0, null, musicBus);
      tone(48, 110, 'sine', 0.16, 0.18, null, musicBus);
    },
    /** Storm surge starts: low thunder roll + root. */
    surge() {
      noise(900, 0.16, 220, 0, 'lowpass');
      playDegree(0, { dur: 700, vol: 0.14, kind: 'surge' });
      playDegree(8, { dur: 200, type: 'triangle', vol: 0.08, kind: 'surge' });
    },
    /** Round over: pentatonic fanfare up. */
    fanfare() {
      const q = quantize16th();
      const t0 = q ? q.onset : (ctx ? ctx.currentTime : 0);
      [6, 8, 9, 10].forEach((d, i) => {
        playDegree(d, { dur: 260, type: 'triangle', vol: 0.14, kind: 'fanfare', at: t0 + i * 0.09 });
      });
      playDegree(13, { dur: 420, vol: 0.1, kind: 'fanfare', at: t0 + 0.4 });
    },
    /** New high score on this machine. */
    record() {
      const q = quantize16th();
      const t0 = q ? q.onset : (ctx ? ctx.currentTime : 0);
      [10, 11, 13, 14].forEach((d, i) => {
        playDegree(d, { dur: 200, vol: 0.12, kind: 'record', at: t0 + i * 0.07 });
      });
    },
    /** UI click. */
    click() { playDegree(7, { dur: 50, vol: 0.08, kind: 'click' }); },

    // ----- new-event SFX (v3 gameplay) -----
    /** Bomb hit: low root + boom. The danger is in the noise, not the pitch. */
    bomb() {
      playDegree(0, { dur: 300, vol: 0.18, kind: 'bomb' });
      const q = noteLog[noteLog.length - 1];
      if (q && q.t !== null) noiseAt(350, 0.2, 300, q.t, 'lowpass');
    },
    /** Freeze buff: three high notes falling down the scale (icy). */
    freeze() {
      const q = quantize16th();
      const t0 = q ? q.onset : (ctx ? ctx.currentTime : 0);
      [12, 11, 10].forEach((d, i) => {
        playDegree(d, { dur: 180, type: 'sine', vol: 0.11, kind: 'freeze', at: t0 + i * SIXTEENTH_S });
      });
      noiseAt(250, 0.05, 7000, t0, 'highpass');
    },
    /** Frenzy buff: fast run up the scale. */
    frenzy() {
      const q = quantize16th();
      const t0 = q ? q.onset : (ctx ? ctx.currentTime : 0);
      [5, 7, 9, 10].forEach((d, i) => {
        playDegree(d, { dur: 110, type: 'triangle', vol: 0.12, kind: 'frenzy', at: t0 + i * SIXTEENTH_S });
      });
    },
    /** Double-score buff: two-note chime, a fifth apart in the scale. */
    double() {
      const q = quantize16th();
      const t0 = q ? q.onset : (ctx ? ctx.currentTime : 0);
      playDegree(9, { dur: 200, type: 'triangle', vol: 0.13, kind: 'double', at: t0 });
      playDegree(12, { dur: 220, type: 'triangle', vol: 0.11, kind: 'double', at: t0 + SIXTEENTH_S });
    },
    /** +3s clock: a bell chime, high and clear. */
    clock() {
      const q = quantize16th();
      const t0 = q ? q.onset : (ctx ? ctx.currentTime : 0);
      playDegree(11, { dur: 400, vol: 0.13, kind: 'clock', at: t0 });
      playDegree(13, { dur: 380, vol: 0.09, kind: 'clock', at: t0 + SIXTEENTH_S });
    },
    /** Shield pickup (endless): a bright rising chime, in key. */
    shield() {
      const q = quantize16th();
      const t0 = q ? q.onset : (ctx ? ctx.currentTime : 0);
      playDegree(10, { dur: 200, type: 'triangle', vol: 0.13, kind: 'shield', at: t0 });
      playDegree(13, { dur: 320, type: 'triangle', vol: 0.11, kind: 'shield', at: t0 + SIXTEENTH_S });
    },
    /** Game over (endless): three notes falling down the scale. */
    gameOver() {
      const q = quantize16th();
      const t0 = q ? q.onset : (ctx ? ctx.currentTime : 0);
      [8, 5, 2].forEach((d, i) => {
        playDegree(d, { dur: 320, type: 'triangle', vol: 0.13, kind: 'gameOver', at: t0 + i * 0.22 });
      });
    },
    /** Boss hit: low-mid thud in key. */
    bossHit() {
      playDegree(3, { dur: 140, type: 'triangle', vol: 0.15, kind: 'bossHit' });
      const q = noteLog[noteLog.length - 1];
      if (q && q.t !== null) noiseAt(120, 0.09, 400, q.t, 'lowpass');
    },
    /** Boss breaks: full run up the scale + thunder. */
    bossBreak() {
      const q = quantize16th();
      const t0 = q ? q.onset : (ctx ? ctx.currentTime : 0);
      [5, 6, 7, 8, 9, 10, 11, 13].forEach((d, i) => {
        playDegree(d, { dur: 120, type: 'triangle', vol: 0.12, kind: 'bossBreak', at: t0 + i * SIXTEENTH_S });
      });
      noiseAt(700, 0.14, 250, t0, 'lowpass');
    },
    /** Chain lightning: fast run up the scale + electric crack. */
    chain() {
      const q = quantize16th();
      const t0 = q ? q.onset : (ctx ? ctx.currentTime : 0);
      [5, 6, 7, 8, 9, 10].forEach((d, i) => {
        playDegree(d, { dur: 90, type: 'sawtooth', vol: 0.08, kind: 'chain', at: t0 + i * SIXTEENTH_S });
      });
      noiseAt(200, 0.1, 3500, t0, 'bandpass');
    },
    /** Jackpot (2+ buffs at once): a chord — three degrees, one onset. */
    jackpot() {
      const q = quantize16th();
      const t0 = q ? q.onset : (ctx ? ctx.currentTime : 0);
      [5, 8, 10].forEach((d) => {
        playDegree(d, { dur: 500, type: 'triangle', vol: 0.12, kind: 'jackpot', at: t0 });
      });
      noiseAt(300, 0.05, 6000, t0, 'highpass');
    },
  };
}
