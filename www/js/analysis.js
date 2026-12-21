// Mainstage speech analysis engine.
// Pure functions: works in the app (WKWebView) and in Node for tests.
//
// analyze({ script, segments, samples, sampleRate, duration }) -> report
//   script     : the text the user was reading
//   segments   : [{ text, start, duration, confidence }] word timings from iOS speech recognition
//   samples    : Float32Array mono audio (optional – pitch & volume need it)
//   sampleRate : sample rate of `samples`

export const FILLERS_ALWAYS = new Set(['um', 'umm', 'uh', 'uhh', 'er', 'erm', 'ah', 'uhm', 'hmm', 'mm', 'eh']);
export const FILLERS_IF_UNSCRIPTED = new Set(['like', 'basically', 'actually', 'literally', 'so', 'right', 'okay', 'ok', 'well']);
const FILLER_PHRASES = [['you', 'know'], ['i', 'mean'], ['sort', 'of'], ['kind', 'of']];

export const IDEAL_WPM = [130, 165];

// ---------- helpers ----------
const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
const sd = (a) => {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1));
};
const median = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const percentile = (a, p) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))))];
};
// Map value to a 0–100 score: `bad` scores 0, `good` scores 100, linear between.
const ramp = (v, bad, good) => clamp(((v - bad) / (good - bad)) * 100);

export function normWord(w) {
  return w
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9'\u00C0-\u024F]+/g, '')
    .replace(/^'+|'+$/g, '');
}

// ---------- script tokenising ----------
// Returns [{ word, norm, index, pauseAfter: 'strong'|'light'|null, sentence }]
export function tokenizeScript(script) {
  const tokens = [];
  const raw = script.replace(/\s*\n+\s*/g, ' \u00B6 ').replace(/([—–]|--)/g, ' $1 ').replace(/\s+/g, ' ').trim().split(' ');
  let sentence = 0;
  for (const piece of raw) {
    if (piece === '\u00B6') {
      if (tokens.length) tokens[tokens.length - 1].paraAfter = true;
      continue;
    }
    const norm = normWord(piece);
    if (!norm) {
      // standalone punctuation such as " – " attaches to the previous word
      if (tokens.length && /[—–-]/.test(piece)) tokens[tokens.length - 1].pauseAfter ||= 'light';
      continue;
    }
    let pauseAfter = null;
    if (/[.!?…]["'”’)]*$/.test(piece)) pauseAfter = 'strong';
    else if (/[;:]["'”’)]*$/.test(piece)) pauseAfter = 'strong';
    else if (/[,—–]["'”’)]*$/.test(piece)) pauseAfter = 'light';
    tokens.push({ word: piece, norm, index: tokens.length, pauseAfter, sentence });
    if (pauseAfter === 'strong' && /[.!?…]/.test(piece)) sentence++;
  }
  return tokens;
}

// ---------- fuzzy word match ----------
function editDistance(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

export function wordsMatch(a, b) {
  if (a === b) return true;
  const strip = (s) => s.replace(/'/g, '');
  if (strip(a) === strip(b)) return true;
  const len = Math.max(a.length, b.length);
  if (len <= 3) return false;
  return editDistance(a, b) / len <= 0.25;
}

// ---------- alignment ----------
// Needleman–Wunsch style alignment of spoken words to script words.
// Returns ops: [{ type: 'match'|'sub'|'del'|'ins', s: scriptIdx|null, p: spokenIdx|null }]
export function align(scriptNorms, spokenNorms) {
  const m = scriptNorms.length, n = spokenNorms.length;
  const W = n + 1;
  const cost = new Int32Array((m + 1) * (n + 1));
  const back = new Uint8Array((m + 1) * (n + 1)); // 1 diag, 2 up(del), 3 left(ins)
  for (let i = 1; i <= m; i++) { cost[i * W] = i; back[i * W] = 2; }
  for (let j = 1; j <= n; j++) { cost[j] = j; back[j] = 3; }
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const same = wordsMatch(scriptNorms[i - 1], spokenNorms[j - 1]);
      const d = cost[(i - 1) * W + j - 1] + (same ? 0 : 1);
      const u = cost[(i - 1) * W + j] + 1;
      const l = cost[i * W + j - 1] + 1;
      let best = d, b = 1;
      if (u < best) { best = u; b = 2; }
      if (l < best) { best = l; b = 3; }
      cost[i * W + j] = best;
      back[i * W + j] = b;
    }
  }
  // Free end gap: the reader may stop before the end of the script, so pick
  // the best end point and treat the unread remainder as not-reached.
  let endI = m;
  for (let k = 0; k <= m; k++) if (cost[k * W + n] < cost[endI * W + n]) endI = k;
  const ops = [];
  for (let k = m; k > endI; k--) ops.push({ type: 'del', s: k - 1, p: null });
  let i = endI, j = n;
  while (i > 0 || j > 0) {
    const b = back[i * W + j];
    if (i > 0 && j > 0 && b === 1) {
      ops.push({ type: wordsMatch(scriptNorms[i - 1], spokenNorms[j - 1]) ? 'match' : 'sub', s: i - 1, p: j - 1 });
      i--; j--;
    } else if (i > 0 && (b === 2 || j === 0)) {
      ops.push({ type: 'del', s: i - 1, p: null });
      i--;
    } else {
      ops.push({ type: 'ins', s: null, p: j - 1 });
      j--;
    }
  }
  return ops.reverse();
}

// Live teleprompter tracking: given the partial transcript so far, return the
// script index the speaker has reached. Uses the tail of the transcript only,
// so it stays fast during long speeches.
export function trackPosition(scriptNorms, spokenText, lastIndex = 0) {
  const spoken = spokenText.split(/\s+/).map(normWord).filter(Boolean);
  if (!spoken.length) return lastIndex;
  const tail = spoken.slice(-8);
  const from = Math.max(0, lastIndex - 10);
  const to = Math.min(scriptNorms.length, lastIndex + 40);
  let bestIdx = lastIndex, bestScore = 0;
  for (let end = from; end < to; end++) {
    // score how well tail aligns ending at script word `end`
    let score = 0, si = end;
    for (let k = tail.length - 1; k >= 0 && si >= 0; k--) {
      if (wordsMatch(scriptNorms[si], tail[k])) { score += 1; si--; }
      else if (si > 0 && wordsMatch(scriptNorms[si - 1], tail[k])) { score += 0.6; si -= 2; }
      else { score -= 0.3; }
    }
    // gentle preference for moving forward rather than jumping back
    if (end < lastIndex) score -= 0.5;
    if (score > bestScore) { bestScore = score; bestIdx = end; }
  }
  return bestScore >= 1.5 ? Math.max(bestIdx, lastIndex - 3) : lastIndex;
}

// ---------- pitch (YIN) ----------
function decimate(samples, sampleRate, target = 8000) {
  const factor = Math.max(1, Math.round(sampleRate / target));
  if (factor === 1) return { data: samples, rate: sampleRate };
  const out = new Float32Array(Math.floor(samples.length / factor));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    const base = i * factor;
    for (let k = 0; k < factor; k++) s += samples[base + k];
    out[i] = s / factor;
  }
  return { data: out, rate: sampleRate / factor };
}

function yin(frame, rate, fmin = 70, fmax = 400, threshold = 0.15) {
  const tauMin = Math.floor(rate / fmax);
  const tauMax = Math.min(Math.floor(rate / fmin), frame.length >> 1);
  const W = frame.length - tauMax;
  const d = new Float32Array(tauMax + 1);
  for (let tau = 1; tau <= tauMax; tau++) {
    let s = 0;
    for (let i = 0; i < W; i++) {
      const diff = frame[i] - frame[i + tau];
      s += diff * diff;
    }
    d[tau] = s;
  }
  // cumulative mean normalised difference
  let running = 0;
  const cm = new Float32Array(tauMax + 1);
  cm[0] = 1;
  for (let tau = 1; tau <= tauMax; tau++) {
    running += d[tau];
    cm[tau] = running ? (d[tau] * tau) / running : 1;
  }
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (cm[t] < threshold) {
      while (t + 1 <= tauMax && cm[t + 1] < cm[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) return null;
  // parabolic interpolation
  let better = tau;
  if (tau > 1 && tau < tauMax) {
    const a = cm[tau - 1], b = cm[tau], c = cm[tau + 1];
    const denom = a - 2 * b + c;
    if (denom) better = tau + (a - c) / (2 * denom);
  }
  return { f0: rate / better, clarity: 1 - cm[tau] };
}

// Frame-level analysis: loudness (dBFS) for every frame, pitch for voiced frames.
export function analyzeAudio(samples, sampleRate) {
  const { data, rate } = decimate(samples, sampleRate, 8000);
  const frameLen = Math.round(rate * 0.04); // 40 ms
  const hop = Math.round(rate * 0.02); // 20 ms
  const frames = [];
  for (let start = 0; start + frameLen <= data.length; start += hop) {
    let s = 0;
    for (let i = start; i < start + frameLen; i++) s += data[i] * data[i];
    const rms = Math.sqrt(s / frameLen);
    frames.push({ t: (start + frameLen / 2) / rate, db: 20 * Math.log10(Math.max(rms, 1e-6)), f0: null });
  }
  if (!frames.length) return { frames, noiseFloor: -90, speechLevel: -90 };
  const dbs = frames.map((f) => f.db);
  const noiseFloor = percentile(dbs, 10);
  const loud = percentile(dbs, 95);
  const gate = Math.max(noiseFloor + 10, loud - 35);
  for (let k = 0; k < frames.length; k++) {
    const f = frames[k];
    if (f.db < gate) continue;
    const start = k * hop;
    const res = yin(data.subarray(start, start + frameLen), rate);
    if (res && res.clarity > 0.6) f.f0 = res.f0;
  }
  const voicedDb = frames.filter((f) => f.db >= gate).map((f) => f.db);
  return { frames, noiseFloor, speechLevel: median(voicedDb), gate };
}

// Pitch variation in semitones (octave errors removed).
export function pitchStats(frames) {
  const f0s = frames.filter((f) => f.f0).map((f) => f.f0);
  if (f0s.length < 20) return null;
  const med = median(f0s);
  const st = [];
  const track = [];
  for (const f of frames) {
    if (!f.f0) continue;
    const s = 12 * Math.log2(f.f0 / med);
    if (Math.abs(s) > 10) continue; // octave jump / tracking error
    st.push(s);
    track.push({ t: f.t, st: s });
  }
  // Light smoothing removes frame jitter that isn't real intonation
  const smooth = st.map((_, i) => mean(st.slice(Math.max(0, i - 2), i + 3)));
  const range = percentile(smooth, 90) - percentile(smooth, 10);
  return { medianHz: med, sdSemitones: sd(smooth), rangeSemitones: range, track };
}

// ---------- main ----------
export function analyze({ script, segments = [], samples = null, sampleRate = 48000, duration = 0 }) {
  const scriptTokens = tokenizeScript(script);
  const scriptNorms = scriptTokens.map((t) => t.norm);

  // Spoken words (some recogniser segments contain spaces, e.g. "you know")
  const spoken = [];
  for (const seg of segments) {
    const parts = String(seg.text).split(/\s+/).map(normWord).filter(Boolean);
    const per = parts.length ? (seg.duration || 0) / parts.length : 0;
    parts.forEach((norm, k) => {
      spoken.push({ norm, raw: seg.text, start: (seg.start || 0) + per * k, end: (seg.start || 0) + per * (k + 1), confidence: seg.confidence ?? 1 });
    });
  }

  const hasTimings = spoken.length > 1 && spoken.some((w) => w.start > 0);
  const ops = align(scriptNorms, spoken.map((w) => w.norm));

  // ----- map script words → spoken words -----
  const scriptToSpoken = new Array(scriptTokens.length).fill(null);
  const wordStatus = new Array(scriptTokens.length).fill('skipped');
  for (const op of ops) {
    if (op.type === 'match') { scriptToSpoken[op.s] = op.p; wordStatus[op.s] = 'ok'; }
    else if (op.type === 'sub') { scriptToSpoken[op.s] = op.p; wordStatus[op.s] = 'misread'; }
  }
  // Only judge the part of the script they actually reached
  let lastReached = -1;
  for (let i = 0; i < scriptTokens.length; i++) if (scriptToSpoken[i] !== null) lastReached = i;
  for (let i = lastReached + 1; i < scriptTokens.length; i++) wordStatus[i] = 'not-reached';

  // ----- fillers & stumbles -----
  const fillers = [];
  const stumbles = [];
  const insertedSpoken = new Set(ops.filter((o) => o.type === 'ins').map((o) => o.p));
  for (let p = 0; p < spoken.length; p++) {
    const w = spoken[p].norm;
    if (FILLERS_ALWAYS.has(w)) { fillers.push({ word: w, p, t: spoken[p].start }); continue; }
    if (!insertedSpoken.has(p)) continue;
    if (FILLERS_IF_UNSCRIPTED.has(w)) { fillers.push({ word: w, p, t: spoken[p].start }); continue; }
    const pair = FILLER_PHRASES.find(([a, b]) => w === a && spoken[p + 1]?.norm === b && insertedSpoken.has(p + 1));
    if (pair) { fillers.push({ word: pair.join(' '), p, t: spoken[p].start }); p++; continue; }
    // repeated word / restart: "the the", "we will we will"
    if ((p > 0 && spoken[p - 1].norm === w) || (spoken[p + 1] && spoken[p + 1].norm === w)) {
      stumbles.push({ word: w, p, t: spoken[p].start });
    }
  }

  // ----- timing -----
  const first = spoken[0];
  const last = spoken[spoken.length - 1];
  const speakingSecs = hasTimings ? Math.max(1, last.end - first.start) : Math.max(1, duration);
  const minutes = speakingSecs / 60;
  const contentWords = spoken.filter((w) => !FILLERS_ALWAYS.has(w.norm)).length;
  const wpm = contentWords / minutes;

  // Local pace in ~10 s windows to find rushing / dragging
  const paceWindows = [];
  if (hasTimings) {
    for (let t = first.start; t < last.end; t += 5) {
      const inWin = spoken.filter((w) => w.start >= t && w.start < t + 10 && !FILLERS_ALWAYS.has(w.norm));
      if (t + 10 > last.end + 2 && paceWindows.length) break;
      if (inWin.length >= 4) {
        const span = Math.max(3, Math.min(10, last.end - t));
        paceWindows.push({ t, wpm: (inWin.length / span) * 60 });
      }
    }
  }
  const paceCV = paceWindows.length > 2 ? sd(paceWindows.map((w) => w.wpm)) / Math.max(1, mean(paceWindows.map((w) => w.wpm))) : 0;

  // ----- pauses -----
  const gapAfter = (p) => (hasTimings && p !== null && spoken[p + 1] ? spoken[p + 1].start - spoken[p].end : null);
  let strongTotal = 0, strongPaused = 0, lightTotal = 0, lightPaused = 0;
  const missedPauses = [];
  const hesitations = [];
  const markers = {}; // scriptIdx -> list of notes
  const mark = (i, note) => { (markers[i] ||= []).push(note); };

  if (hasTimings) {
    for (let i = 0; i <= lastReached && i < scriptTokens.length - 1; i++) {
      const tok = scriptTokens[i];
      const p = scriptToSpoken[i];
      if (p === null) continue;
      const gap = gapAfter(p);
      if (gap === null) continue;
      if (tok.pauseAfter === 'strong') {
        strongTotal++;
        if (gap >= 0.3) strongPaused++;
        else { missedPauses.push({ i, gap }); mark(i, 'no-pause'); }
      } else if (tok.pauseAfter === 'light') {
        lightTotal++;
        if (gap >= 0.12) lightPaused++;
      }
    }
    for (let p = 0; p < spoken.length - 1; p++) {
      const gap = spoken[p + 1].start - spoken[p].end;
      if (gap < 1.0) continue;
      // Find script word this follows; is a pause expected there?
      const op = ops.find((o) => o.p === p && o.s !== null);
      const expected = op && scriptTokens[op.s].pauseAfter === 'strong';
      if (!expected || gap > 3) {
        hesitations.push({ p, gap, t: spoken[p].end });
        if (op) mark(op.s, 'hesitation');
      }
    }
  }

  // ----- audio: pitch & volume -----
  let pitch = null, volume = null, audio = null;
  if (samples && samples.length > sampleRate) {
    audio = analyzeAudio(samples, sampleRate);
    pitch = pitchStats(audio.frames);

    if (hasTimings) {
      // loudness per spoken word
      const fr = audio.frames;
      const hopT = fr.length > 1 ? fr[1].t - fr[0].t : 0.02;
      const frameDb = (a, b) => {
        let s = 0, c = 0;
        const from = Math.max(0, Math.floor((a - fr[0].t) / hopT));
        for (let k = from; k < fr.length && fr[k].t <= b; k++) {
          if (fr[k].t >= a && fr[k].db >= audio.gate) { s += fr[k].db; c++; }
        }
        return c ? s / c : null;
      };
      const wordDb = spoken.map((w) => frameDb(w.start, Math.max(w.end, w.start + 0.08)));
      const validDb = wordDb.filter((v) => v !== null);

      // trailing off: final two words of each sentence much quieter than its start
      const sentences = {};
      scriptTokens.forEach((t, i) => {
        const p = scriptToSpoken[i];
        if (p === null || wordDb[p] === null) return;
        (sentences[t.sentence] ||= []).push({ i, db: wordDb[p] });
      });
      let checked = 0, trailing = 0;
      for (const list of Object.values(sentences)) {
        if (list.length < 5) continue;
        checked++;
        const head = mean(list.slice(0, Math.ceil(list.length / 2)).map((x) => x.db));
        const tail = mean(list.slice(-2).map((x) => x.db));
        if (head - tail > 6) { trailing++; mark(list[list.length - 1].i, 'trailing-off'); }
      }
      volume = {
        speechLevel: audio.speechLevel,
        wordLoudnessSD: sd(validDb),
        trailingSentences: trailing,
        sentencesChecked: checked,
        tooQuiet: audio.speechLevel < -42
      };
    } else {
      volume = { speechLevel: audio.speechLevel, wordLoudnessSD: null, trailingSentences: 0, sentencesChecked: 0, tooQuiet: audio.speechLevel < -42 };
    }
  }

  // ----- accuracy / clarity -----
  const attempted = Math.max(1, lastReached + 1);
  const statusSlice = wordStatus.slice(0, attempted);
  const okCount = statusSlice.filter((s) => s === 'ok').length;
  const misread = statusSlice.filter((s) => s === 'misread').length;
  const skipped = statusSlice.filter((s) => s === 'skipped').length;
  const accuracyPct = (okCount / attempted) * 100;
  const coveragePct = scriptTokens.length ? (attempted / scriptTokens.length) * 100 : 0;
  const lowConfidence = spoken.filter((w) => w.confidence > 0 && w.confidence < 0.4).length;

  // ----- scores -----
  const perMin = (n) => n / Math.max(minutes, 0.25);
  const scores = {};

  // Expression (monotone): smoothed pitch SD in semitones
  if (pitch) {
    scores.expression = Math.round(ramp(pitch.sdSemitones, 0.8, 3.0));
  }

  // Pace
  const [lo, hi] = IDEAL_WPM;
  let pace;
  if (wpm < lo) pace = ramp(wpm, 70, lo);
  else if (wpm > hi) pace = 100 - ramp(wpm, hi, 210);
  else pace = 100;
  pace -= clamp((paceCV - 0.2) * 100, 0, 25); // lurching between fast and slow
  scores.pace = Math.round(clamp(pace));

  // Flow: fillers, stumbles, hesitations
  const flowPenalty = perMin(fillers.length) * 7 + perMin(stumbles.length) * 9 + perMin(hesitations.length) * 10;
  scores.flow = Math.round(clamp(100 - flowPenalty));

  // Pauses: breathe at full stops, don't stall mid-sentence
  if (hasTimings && strongTotal + lightTotal > 0) {
    const strongRate = strongTotal ? strongPaused / strongTotal : 1;
    const lightRate = lightTotal ? lightPaused / lightTotal : 1;
    scores.pauses = Math.round(clamp(strongRate * 75 + lightRate * 25 - perMin(hesitations.length) * 5));
  }

  // Volume & emphasis
  if (volume) {
    let v = 100;
    if (volume.sentencesChecked) v -= (volume.trailingSentences / volume.sentencesChecked) * 60;
    if (volume.wordLoudnessSD !== null) v -= clamp((2.5 - volume.wordLoudnessSD) * 15, 0, 30);
    if (volume.tooQuiet) v -= 20;
    scores.volume = Math.round(clamp(v));
  }

  // Accuracy
  scores.accuracy = Math.round(clamp(ramp(accuracyPct, 60, 97)));

  const weights = { expression: 20, pace: 15, flow: 20, pauses: 15, volume: 15, accuracy: 15 };
  let wSum = 0, sSum = 0;
  for (const [k, w] of Object.entries(weights)) if (scores[k] !== undefined) { wSum += w; sSum += w * scores[k]; }
  const overall = wSum ? Math.round(sSum / wSum) : 0;

  // Markers for script highlighting
  fillers.forEach((f) => { const op = nearestScriptBefore(ops, f.p); if (op !== null) mark(op, 'filler'); });
  stumbles.forEach((f) => { const op = nearestScriptBefore(ops, f.p); if (op !== null) mark(op, 'stumble'); });
  paceWindows.forEach((w) => {
    if (w.wpm > 200) {
      const p = spoken.findIndex((s) => s.start >= w.t);
      const op = nearestScriptBefore(ops, p);
      if (op !== null) mark(op, 'rushing');
    }
  });

  const metrics = {
    wpm: Math.round(wpm),
    speakingSecs: Math.round(speakingSecs),
    wordsSpoken: spoken.length,
    scriptWords: scriptTokens.length,
    coveragePct: Math.round(coveragePct),
    accuracyPct: Math.round(accuracyPct),
    misread, skipped,
    fillers: fillers.length,
    fillerWords: countBy(fillers.map((f) => f.word)),
    stumbles: stumbles.length,
    hesitations: hesitations.length,
    sentenceEnds: strongTotal,
    sentencePauses: strongPaused,
    paceVariation: Math.round(paceCV * 100),
    pitchSD: pitch ? +pitch.sdSemitones.toFixed(2) : null,
    pitchRange: pitch ? +pitch.rangeSemitones.toFixed(1) : null,
    medianHz: pitch ? Math.round(pitch.medianHz) : null,
    trailingSentences: volume?.trailingSentences ?? null,
    sentencesChecked: volume?.sentencesChecked ?? null,
    loudnessVariety: volume?.wordLoudnessSD != null ? +volume.wordLoudnessSD.toFixed(1) : null,
    lowConfidenceWords: lowConfidence,
    hasTimings
  };

  return {
    overall,
    scores,
    metrics,
    tips: buildTips(scores, metrics),
    words: scriptTokens.map((t, i) => ({ word: t.word, status: wordStatus[i], notes: markers[i] || [] })),
    pitchTrack: pitch ? thin(pitch.track, 300) : [],
    paceTrack: paceWindows.map((w) => ({ t: Math.round(w.t - (first?.start || 0)), wpm: Math.round(w.wpm) }))
  };
}

function nearestScriptBefore(ops, p) {
  let best = null;
  for (const o of ops) {
    if (o.p !== null && o.p > p) break;
    if (o.s !== null) best = o.s;
  }
  return best;
}

function countBy(list) {
  const out = {};
  for (const x of list) out[x] = (out[x] || 0) + 1;
  return out;
}

function thin(arr, max) {
  if (arr.length <= max) return arr.map((x) => ({ t: +x.t.toFixed(2), st: +x.st.toFixed(2) }));
  const step = arr.length / max;
  const out = [];
  for (let i = 0; i < max; i++) {
    const chunk = arr.slice(Math.floor(i * step), Math.floor((i + 1) * step));
    out.push({ t: +chunk[0].t.toFixed(2), st: +mean(chunk.map((c) => c.st)).toFixed(2) });
  }
  return out;
}

// ---------- coaching tips ----------
export function buildTips(scores, m) {
  const tips = [];
  const add = (area, score, text) => tips.push({ area, score, text });

  if (scores.expression !== undefined) {
    if (scores.expression < 45) add('expression', scores.expression, `Your voice stayed quite flat (pitch varied by about ${m.pitchSD} semitones). Lift your pitch on key words and let it fall at the end of statements – try exaggerating it in practice.`);
    else if (scores.expression < 75) add('expression', scores.expression, 'Some vocal variety, but it could be livelier. Pick 2–3 words per sentence to stress with a rise in pitch.');
    else add('expression', scores.expression, 'Good vocal variety – your pitch moved naturally and kept the speech interesting.');
  }

  if (m.wpm > IDEAL_WPM[1]) add('pace', scores.pace, `You spoke at ${m.wpm} words per minute – a bit fast. Aim for ${IDEAL_WPM[0]}–${IDEAL_WPM[1]}. Slow down at the start and at your key points.`);
  else if (m.wpm < IDEAL_WPM[0]) add('pace', scores.pace, `You spoke at ${m.wpm} words per minute – on the slow side. Aim for ${IDEAL_WPM[0]}–${IDEAL_WPM[1]} so the speech keeps its energy.`);
  else add('pace', scores.pace, `Nice pace at ${m.wpm} words per minute.`);
  if (m.paceVariation > 30) add('pace', scores.pace, 'Your speed jumped around a lot – watch for rushing through the parts you know well.');

  const fl = [];
  if (m.fillers) fl.push(`${m.fillers} filler word${m.fillers > 1 ? 's' : ''} (${Object.entries(m.fillerWords).map(([w, n]) => `"${w}" ×${n}`).join(', ')})`);
  if (m.stumbles) fl.push(`${m.stumbles} stumble${m.stumbles > 1 ? 's' : ''} or repeated word${m.stumbles > 1 ? 's' : ''}`);
  if (m.hesitations) fl.push(`${m.hesitations} long hesitation${m.hesitations > 1 ? 's' : ''} mid-sentence`);
  if (fl.length) add('flow', scores.flow, `Flow: ${fl.join(', ')}. Replace fillers with a silent pause – it sounds more confident.`);
  else add('flow', scores.flow, 'Smooth delivery – no fillers or stumbles picked up.');

  if (scores.pauses !== undefined) {
    if (m.sentenceEnds && m.sentencePauses / m.sentenceEnds < 0.6) add('pauses', scores.pauses, `You paused at only ${m.sentencePauses} of ${m.sentenceEnds} sentence endings. Take a breath at every full stop – it lets each point land.`);
    else add('pauses', scores.pauses, 'Good use of pauses at the ends of sentences.');
  }

  if (scores.volume !== undefined) {
    if (m.trailingSentences) add('volume', scores.volume, `Your voice trailed off at the end of ${m.trailingSentences} sentence${m.trailingSentences > 1 ? 's' : ''}. Keep your energy up through the last word.`);
    if (m.loudnessVariety !== null && m.loudnessVariety < 2) add('volume', scores.volume, 'Your volume was very even. Use a little more punch on important words.');
    if (scores.volume >= 75 && !m.trailingSentences && !(m.loudnessVariety !== null && m.loudnessVariety < 2)) add('volume', scores.volume, 'Strong, steady volume with good emphasis.');
  }

  if (m.coveragePct < 95) add('accuracy', scores.accuracy, `You covered ${m.coveragePct}% of the script.`);
  if (m.skipped + m.misread > 0) add('accuracy', scores.accuracy, `${m.skipped} word${m.skipped === 1 ? '' : 's'} skipped and ${m.misread} misread or unclear – they're highlighted in your script below.`);
  else add('accuracy', scores.accuracy, 'Every word of the script came through clearly.');

  return tips;
}
