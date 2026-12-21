import assert from 'node:assert/strict';
import { analyze, align, tokenizeScript, trackPosition, analyzeAudio, pitchStats, normWord } from '../www/js/analysis.js';

const SCRIPT = 'Good evening everyone. Thank you all for coming tonight, it means a great deal. ' +
  'We are here to celebrate a year of hard work, and to look ahead to what comes next. ' +
  'None of this would have been possible without you.';

// Build word timings from a list of words at a given pace, with pauses after punctuation
function fakeSegments(words, { wpm = 150, sentencePause = 0.5, commaPause = 0.2, gaps = {} } = {}) {
  const per = 60 / wpm;
  let t = 0.5;
  return words.map((w, i) => {
    const seg = { text: w.replace(/[.,]/g, ''), start: t, duration: per * 0.8, confidence: 0.9 };
    t += per;
    if (/\.$/.test(w)) t += sentencePause;
    else if (/,$/.test(w)) t += commaPause;
    if (gaps[i]) t += gaps[i];
    return seg;
  });
}

// Synthesize a voiced signal with a pitch contour; `variety` in semitones
function synth(seconds, sampleRate, variety) {
  const out = new Float32Array(seconds * sampleRate);
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sampleRate;
    const st = variety * Math.sin(2 * Math.PI * 0.35 * t) + variety * 0.5 * Math.sin(2 * Math.PI * 1.1 * t);
    const f0 = 130 * 2 ** (st / 12);
    phase += (2 * Math.PI * f0) / sampleRate;
    // harmonic-rich "voice" with syllable-ish amplitude envelope and gaps
    const env = 0.5 + 0.5 * Math.sin(2 * Math.PI * 3 * t);
    const voiced = (t % 2) < 1.7 ? 1 : 0.01;
    out[i] = 0.3 * env * voiced * (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.3 * Math.sin(3 * phase));
  }
  return out;
}

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('✓', name); };

test('tokenizer marks sentence and comma pauses', () => {
  const t = tokenizeScript(SCRIPT);
  assert.equal(t[2].norm, 'everyone');
  assert.equal(t[2].pauseAfter, 'strong');
  assert.equal(t.find((x) => x.norm === 'tonight').pauseAfter, 'light');
  assert.equal(normWord('“Don’t,'), "don't");
});

test('alignment finds skipped and extra words', () => {
  const ops = align(['we', 'are', 'here', 'today'], ['um', 'we', 'are', 'today']);
  const types = ops.map((o) => o.type).join(',');
  assert.equal(types, 'ins,match,match,del,match');
});

test('perfect read at good pace scores highly', () => {
  const words = SCRIPT.split(' ');
  const r = analyze({ script: SCRIPT, segments: fakeSegments(words) });
  assert.equal(r.metrics.accuracyPct, 100);
  assert.ok(r.metrics.wpm >= 120 && r.metrics.wpm <= 165, `wpm ${r.metrics.wpm}`);
  assert.equal(r.scores.flow, 100);
  assert.ok(r.scores.pauses >= 90, `pauses ${r.scores.pauses}`);
  assert.equal(r.scores.accuracy, 100);
});

test('fillers, stumbles, skips and rushing are penalised', () => {
  const words = SCRIPT.split(' ');
  const messy = [...words];
  messy.splice(3, 0, 'um');          // filler
  messy.splice(8, 0, 'for');         // repeated "for for"
  messy.splice(20, 1);               // skipped word
  messy.splice(25, 0, 'like');       // unscripted "like"
  const r = analyze({ script: SCRIPT, segments: fakeSegments(messy, { wpm: 210, sentencePause: 0.05, commaPause: 0.02, gaps: { 17: 1.8 } }) });
  assert.ok(r.metrics.fillers >= 2, `fillers ${r.metrics.fillers}`);
  assert.ok(r.metrics.stumbles >= 1, `stumbles ${r.metrics.stumbles}`);
  assert.equal(r.metrics.skipped, 1);
  assert.equal(r.metrics.hesitations, 1);
  console.log('   messy wpm', r.metrics.wpm, 'pace', r.scores.pace); assert.ok(r.scores.pace < 80);
  assert.ok(r.scores.flow < 70, `flow ${r.scores.flow}`);
  assert.ok(r.scores.pauses < 50, `pauses ${r.scores.pauses}`);
  assert.ok(r.words.some((w) => w.status === 'skipped'));
});

test('stopping early only judges the part reached', () => {
  const words = SCRIPT.split(' ').slice(0, 12);
  const r = analyze({ script: SCRIPT, segments: fakeSegments(words) });
  assert.equal(r.metrics.accuracyPct, 100);
  assert.ok(r.metrics.coveragePct < 40);
  assert.equal(r.words.at(-1).status, 'not-reached');
});

test('pitch tracker finds 130 Hz and tells flat from expressive', () => {
  const sr = 48000;
  const flat = pitchStats(analyzeAudio(synth(8, sr, 0.3), sr).frames);
  const lively = pitchStats(analyzeAudio(synth(8, sr, 4), sr).frames);
  assert.ok(Math.abs(flat.medianHz - 130) < 6, `median ${flat.medianHz}`);
  assert.ok(flat.sdSemitones < 1, `flat sd ${flat.sdSemitones}`);
  assert.ok(lively.sdSemitones > 2.5, `lively sd ${lively.sdSemitones}`);
});

test('expression score separates monotone from lively delivery', () => {
  const sr = 48000;
  const segs = fakeSegments(SCRIPT.split(' '));
  const secs = Math.ceil(segs.at(-1).start + 1);
  const mono = analyze({ script: SCRIPT, segments: segs, samples: synth(secs, sr, 0.3), sampleRate: sr });
  const live = analyze({ script: SCRIPT, segments: segs, samples: synth(secs, sr, 4), sampleRate: sr });
  assert.ok(mono.scores.expression < 30, `mono ${mono.scores.expression}`);
  assert.ok(live.scores.expression > 85, `live ${live.scores.expression}`);
  assert.ok(live.overall > mono.overall);
  assert.ok(mono.tips.some((t) => t.area === 'expression' && /flat/.test(t.text)));
});

test('teleprompter tracking follows the reader', () => {
  const norms = tokenizeScript(SCRIPT).map((t) => t.norm);
  let pos = 0;
  pos = trackPosition(norms, 'good evening everyone thank you all', pos);
  assert.equal(pos, 5);
  pos = trackPosition(norms, 'good evening everyone thank you all for coming tonight it means', pos);
  assert.equal(pos, 10);
  // recogniser mishears a word – still tracks
  pos = trackPosition(norms, 'good evening everyone thank you all for coming tonight it means a great deel we are', pos);
  assert.equal(pos, 15);
});

test('long speech analyses quickly', () => {
  const long = Array(40).fill(SCRIPT).join(' ');
  const words = long.split(' ');
  const sr = 48000;
  const segs = fakeSegments(words);
  const secs = Math.ceil(segs.at(-1).start + 1);
  const audio = synth(secs, sr, 3);
  const t0 = Date.now();
  const r = analyze({ script: long, segments: segs, samples: audio, sampleRate: sr });
  const ms = Date.now() - t0;
  console.log(`   ${words.length} words, ${secs}s audio analysed in ${ms} ms`);
  assert.equal(r.metrics.accuracyPct, 100);
  assert.ok(ms < 4000);
});

console.log(`\n${passed} tests passed`);
