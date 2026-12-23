import { LIBRARY, wordCount, estMinutes } from './speeches.js';
import { analyze, tokenizeScript, trackPosition } from './analysis.js';
import { createRecorder, ensurePermissions, recordingUrl, deleteRecording, isNative } from './native.js';
import { load, save } from './storage.js';

const app = document.getElementById('app');
const MAX_HISTORY = 100;

const state = {
  view: 'library',
  tab: 'library',
  params: {},
  filter: 'All',
  mine: [],
  history: [],
  settings: { fontSize: 30, follow: true, locale: 'en-GB' }
};

// ---------- icons ----------
const I = {
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v4M8 21h8"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5V5a2 2 0 0 1 2-2h14v16H6a2 2 0 0 0-2 2.5zM20 19v3H6"/></svg>',
  pen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18M7 15l4-4 3 3 6-7"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  bulb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/></svg>',
  wave: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M2 12c2-6 4-6 6 0s4 6 6 0 4-6 6 0"/></svg>',
  gauge: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 14l4-4M3.3 17a10 10 0 1 1 17.4 0"/></svg>',
  flow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 7h12a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h12"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M9 5v14M15 5v14"/></svg>',
  vol: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5L6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6"/></svg>',
  paste: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>',
  retry: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 4v6h6M3.5 15a9 9 0 1 0 2.1-9.4L1 10"/></svg>'
};

const CATS = {
  expression: { name: 'Expression', sub: 'Pitch variety – the monotone check', icon: I.wave },
  pace: { name: 'Pace', sub: 'Speed and steadiness', icon: I.gauge },
  flow: { name: 'Flow', sub: 'Fillers, stumbles and hesitations', icon: I.flow },
  pauses: { name: 'Pauses', sub: 'Breathing at the full stops', icon: I.pause },
  volume: { name: 'Volume', sub: 'Projection, emphasis, trailing off', icon: I.vol },
  accuracy: { name: 'Accuracy', sub: 'Words read as written', icon: I.check }
};

const MARKS = {
  hesitation: { label: '…', name: 'Hesitation' },
  'no-pause': { label: '↵', name: 'No pause at full stop' },
  'trailing-off': { label: '↘', name: 'Trailed off' },
  filler: { label: 'um', name: 'Filler word' },
  stumble: { label: '↺', name: 'Stumble / repeat' },
  rushing: { label: '»', name: 'Rushing' }
};

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const colour = (s) => (s >= 75 ? 'var(--good)' : s >= 50 ? 'var(--ok)' : 'var(--bad)');
const verdict = (s) => (s >= 85 ? 'Excellent delivery' : s >= 70 ? 'Good speech' : s >= 50 ? 'Getting there' : 'Keep practising');
const fmtTime = (secs) => `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}`;
const fmtDate = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

function toast(msg, ms = 3200) {
  document.querySelector('.toast')?.remove();
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

const getSpeech = (id) => LIBRARY.find((s) => s.id === id) || state.mine.find((s) => s.id === id);
const attempts = (id) => state.history.filter((h) => h.speechId === id);
const bestFor = (id) => { const a = attempts(id); return a.length ? Math.max(...a.map((h) => h.report.overall)) : null; };

function go(view, params = {}) {
  state.view = view;
  state.params = params;
  if (['library', 'mine', 'history'].includes(view)) state.tab = view;
  render();
  window.scrollTo(0, 0);
}

function tabbar() {
  const t = (id, icon, label) => `<button class="tab ${state.tab === id ? 'on' : ''}" data-act="tab" data-id="${id}">${icon}<span>${label}</span></button>`;
  return `<nav class="tabbar">${t('library', I.book, 'Library')}${t('mine', I.pen, 'My Speeches')}${t('history', I.chart, 'Progress')}</nav>`;
}

// ---------- views ----------
function viewLibrary() {
  const cats = ['All', ...new Set(LIBRARY.map((s) => s.category))];
  const list = LIBRARY.filter((s) => state.filter === 'All' || s.category === state.filter);
  const total = state.history.length;
  const last = state.history[0]?.report.overall;
  const best = total ? Math.max(...state.history.map((h) => h.report.overall)) : null;
  return `<div class="screen">
    <div class="top"><div class="brand"><div class="brand-mark">${I.mic}</div><h1>Mainstage</h1></div></div>
    <p class="sub">Read a speech aloud and get scored on expression, pace, flow and more.</p>
    <div class="stats">
      <div class="stat"><b>${total}</b><span>Sessions</span></div>
      <div class="stat"><b style="color:${last != null ? colour(last) : 'inherit'}">${last ?? '–'}</b><span>Last score</span></div>
      <div class="stat"><b style="color:${best != null ? colour(best) : 'inherit'}">${best ?? '–'}</b><span>Best score</span></div>
    </div>
    <div class="chips">${cats.map((c) => `<button class="chip ${state.filter === c ? 'on' : ''}" data-act="filter" data-id="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    ${list.map(speechCard).join('')}
  </div>${tabbar()}`;
}

function speechCard(s) {
  const best = bestFor(s.id);
  return `<button class="card" data-act="open" data-id="${s.id}">
    ${best != null ? `<span class="best" style="color:${colour(best)}">${best}</span>` : ''}
    <h3>${esc(s.title)}</h3>
    <p>${esc(s.focus || s.text.slice(0, 90) + '…')}</p>
    <div class="meta">
      ${s.level ? `<span class="tag ${s.level.toLowerCase()}">${s.level}</span>` : ''}
      ${s.category ? `<span class="tag">${esc(s.category)}</span>` : ''}
      <span class="tag">${wordCount(s.text)} words · ~${estMinutes(s.text)} min</span>
    </div>
  </button>`;
}

function viewMine() {
  return `<div class="screen">
    <div class="top"><h1>My Speeches</h1><button class="icon-btn" data-act="new">${I.plus}</button></div>
    <p class="sub">Paste or import your own speech, then practise it as often as you like.</p>
    ${state.mine.length ? state.mine.map(speechCard).join('') : `
      <div class="empty">${I.pen}<p>No speeches yet.</p></div>
      <button class="btn primary" data-act="new">${I.plus} Add your speech</button>`}
  </div>${tabbar()}`;
}

function viewHistory() {
  const h = state.history;
  if (!h.length) {
    return `<div class="screen"><div class="top"><h1>Progress</h1></div>
      <div class="empty">${I.chart}<p>Your scores will appear here after your first practice.</p></div></div>${tabbar()}`;
  }
  const recent = [...h].slice(0, 20).reverse();
  const avg = (k) => {
    const v = h.slice(0, 5).map((x) => x.report.scores[k]).filter((x) => x != null);
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
  };
  return `<div class="screen">
    <div class="top"><h1>Progress</h1></div>
    <div class="card" style="cursor:default">
      <h3>Overall score</h3><p>Your last ${recent.length} session${recent.length > 1 ? 's' : ''}</p>
      ${lineChart(recent.map((x, i) => ({ x: i, y: x.report.overall })), { yMin: 0, yMax: 100, dots: true })}
    </div>
    <div class="card" style="cursor:default">
      <h3>Average of your last 5</h3>
      ${Object.entries(CATS).map(([k, c]) => scoreRow(k, avg(k), c.sub)).join('')}
    </div>
    <div class="section-title">Sessions</div>
    ${h.map((x) => `<button class="card hist" data-act="result" data-id="${x.id}">
      <div class="score" style="background:${colour(x.report.overall)}22;color:${colour(x.report.overall)}">${x.report.overall}</div>
      <div class="info"><h3>${esc(x.title)}</h3><p>${fmtDate(x.date)} · ${fmtTime(x.duration || 0)} · ${x.report.metrics.wpm} wpm</p></div>
    </button>`).join('')}
  </div>${tabbar()}`;
}

function viewDetail() {
  const s = getSpeech(state.params.id);
  if (!s) return go(state.tab);
  const mine = !!state.mine.find((m) => m.id === s.id);
  const tries = attempts(s.id);
  const st = state.settings;
  return `<div class="screen">
    <div class="top">
      <button class="icon-btn" data-act="tab" data-id="${state.tab}">${I.back}</button>
      <h2>${esc(s.title)}</h2>
      ${mine ? `<button class="icon-btn" data-act="edit" data-id="${s.id}">${I.pen}</button>` : '<span style="width:40px"></span>'}
    </div>
    ${s.focus ? `<div class="focus">${I.bulb}<div><b>Focus:</b> ${esc(s.focus)}</div></div>` : ''}
    <div class="preview">${esc(s.text)}</div>
    ${s.credit ? `<p class="sub" style="margin-top:-6px">${esc(s.credit)}</p>` : ''}
    <button class="btn primary" data-act="practise" data-id="${s.id}">${I.mic} Start practice</button>
    <div class="section-title">Teleprompter</div>
    <div class="card" style="cursor:default;padding:4px 16px">
      <div class="setting"><span>Text size</span><input type="range" min="22" max="46" value="${st.fontSize}" data-set="fontSize"></div>
      <div class="setting"><span>Follow my voice<br><small style="color:var(--muted)">Highlights and scrolls as you read</small></span><button class="toggle ${st.follow ? 'on' : ''}" data-act="toggle-follow"></button></div>
      <div class="setting"><span>Accent</span><select class="seg" data-set="locale">
        ${[['en-GB', 'English (UK)'], ['en-US', 'English (US)'], ['en-IE', 'English (Ireland)'], ['en-AU', 'English (Australia)']]
          .map(([v, l]) => `<option value="${v}" ${st.locale === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select></div>
    </div>
    ${tries.length ? `<div class="section-title">Your attempts</div>
      ${tries.map((x) => `<button class="card hist" data-act="result" data-id="${x.id}">
        <div class="score" style="background:${colour(x.report.overall)}22;color:${colour(x.report.overall)}">${x.report.overall}</div>
        <div class="info"><h3>${verdict(x.report.overall)}</h3><p>${fmtDate(x.date)} · ${x.report.metrics.wpm} wpm</p></div>
      </button>`).join('')}` : ''}
  </div>`;
}

function viewEdit() {
  const s = state.params.id ? state.mine.find((m) => m.id === state.params.id) : null;
  const text = s?.text || '';
  return `<div class="screen">
    <div class="top">
      <button class="icon-btn" data-act="${s ? 'open' : 'tab'}" data-id="${s ? s.id : 'mine'}">${I.back}</button>
      <h2>${s ? 'Edit speech' : 'New speech'}</h2>
      <span style="width:40px"></span>
    </div>
    <input class="field" id="f-title" placeholder="Title, e.g. Wedding toast" value="${esc(s?.title || '')}" maxlength="80">
    <div class="btn-row" style="margin-bottom:12px">
      <button class="btn" data-act="paste">${I.paste} Paste</button>
      <label class="btn">${I.file} Import .txt<input type="file" id="f-file" accept=".txt,text/plain" hidden></label>
    </div>
    <textarea class="field" id="f-text" placeholder="Type or paste your speech here…">${esc(text)}</textarea>
    <div class="hint"><span id="f-count">${wordCount(text)} words</span><span id="f-mins">~${estMinutes(text || 'x')} min</span></div>
    <button class="btn primary" data-act="save-speech" data-id="${s?.id || ''}">${I.check} Save speech</button>
    ${s ? `<div style="height:10px"></div><button class="btn danger" data-act="delete-speech" data-id="${s.id}">${I.trash} Delete speech</button>` : ''}
  </div>`;
}

function scoreRow(key, score, sub) {
  const c = CATS[key];
  if (score == null) return `<div class="score-row">${c.icon}<div class="name">${c.name}<small>Not measured this time</small></div><b style="color:var(--muted)">–</b></div>`;
  return `<div class="score-row">${c.icon}
    <div class="name">${c.name}<small>${esc(sub ?? c.sub)}</small><div class="bar"><i style="width:${score}%;background:${colour(score)}"></i></div></div>
    <b style="color:${colour(score)}">${score}</b></div>`;
}

function ring(score) {
  const r = 52, C = 2 * Math.PI * r;
  return `<div class="ring"><svg viewBox="0 0 120 120">
    <circle cx="60" cy="60" r="${r}" fill="none" stroke="var(--card2)" stroke-width="12"/>
    <circle cx="60" cy="60" r="${r}" fill="none" stroke="${colour(score)}" stroke-width="12" stroke-linecap="round"
      stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - score / 100)}"/>
  </svg><b>${score}</b></div>`;
}

function lineChart(points, { yMin, yMax, band, dots, xLabel } = {}) {
  if (points.length < 2) return '<p class="chart-cap">Not enough data yet.</p>';
  const W = 320, H = 120, P = 6;
  const xs = points.map((p) => p.x);
  const x0 = Math.min(...xs), x1 = Math.max(...xs) || 1;
  const lo = yMin ?? Math.min(...points.map((p) => p.y));
  const hi = yMax ?? Math.max(...points.map((p) => p.y));
  const X = (x) => P + ((x - x0) / (x1 - x0 || 1)) * (W - 2 * P);
  const Y = (y) => H - P - ((Math.max(lo, Math.min(hi, y)) - lo) / (hi - lo || 1)) * (H - 2 * P);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join('');
  const bandRect = band ? `<rect x="0" y="${Y(band[1])}" width="${W}" height="${Y(band[0]) - Y(band[1])}" fill="#4fd1a51c"/>` : '';
  const grid = [0.25, 0.5, 0.75].map((f) => `<line x1="0" x2="${W}" y1="${P + f * (H - 2 * P)}" y2="${P + f * (H - 2 * P)}" stroke="#2a3555" stroke-dasharray="3 4"/>`).join('');
  const circles = dots ? points.map((p) => `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="3.5" fill="${colour(p.y)}"/>`).join('') : '';
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${grid}${bandRect}
    <path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>${circles}</svg>
    ${xLabel ? `<div class="chart-cap">${xLabel}</div>` : ''}`;
}

function scriptHtml(words, cls) {
  // words: [{word, status?, notes?, paraAfter?}]
  let html = '<p>';
  words.forEach((w, i) => {
    const marks = (w.notes || []).filter((n, k, a) => a.indexOf(n) === k).map((n) => `<span class="mk ${n}">${MARKS[n]?.label || ''}</span>`).join('');
    html += `<span class="${cls} ${w.status || ''}" data-i="${i}">${esc(w.word)}</span>${marks} `;
    if (w.paraAfter) html += '</p><p>';
  });
  return html + '</p>';
}

function viewResult() {
  const e = state.history.find((h) => h.id === state.params.id);
  if (!e) return go('history');
  const r = e.report, m = r.metrics;
  const subs = {
    expression: m.pitchSD != null ? `Pitch varied ±${m.pitchSD} semitones` : null,
    pace: `${m.wpm} words per minute`,
    flow: [[m.fillers, 'filler'], [m.stumbles, 'stumble'], [m.hesitations, 'hesitation']].map(([n, w]) => `${n} ${w}${n === 1 ? '' : 's'}`).join(' · '),
    pauses: m.sentenceEnds ? `Paused at ${m.sentencePauses} of ${m.sentenceEnds} full stops` : null,
    volume: m.sentencesChecked ? `${m.trailingSentences} of ${m.sentencesChecked} sentences trailed off` : null,
    accuracy: `${m.accuracyPct}% correct · ${m.coveragePct}% of script read`
  };
  const tips = [...r.tips].sort((a, b) => a.score - b.score);
  const tokens = tokenizeScript(getSpeech(e.speechId)?.text || e.script || '');
  const words = r.words.map((w, i) => ({ ...w, paraAfter: tokens[i]?.paraAfter }));
  const usedMarks = [...new Set(r.words.flatMap((w) => w.notes))];
  return `<div class="screen full">
    <div class="top">
      <button class="icon-btn" data-act="back-from-result">${I.back}</button>
      <h2>${esc(e.title)}</h2><span style="width:40px"></span>
    </div>
    ${e.warning ? `<div class="warn">${esc(e.warning)}</div>` : ''}
    <div class="hero">${ring(r.overall)}<div><h3>${verdict(r.overall)}</h3><p>${fmtDate(e.date)}</p></div></div>
    <div class="kpis">
      <div class="kpi"><b>${m.wpm}</b><span>wpm</span></div>
      <div class="kpi"><b>${fmtTime(e.duration || m.speakingSecs)}</b><span>time</span></div>
      <div class="kpi"><b>${m.fillers}</b><span>fillers</span></div>
      <div class="kpi"><b>${m.coveragePct}%</b><span>read</span></div>
    </div>
    <div class="card" style="cursor:default">${Object.keys(CATS).map((k) => scoreRow(k, r.scores[k], subs[k])).join('')}</div>
    <div class="section-title">Coaching</div>
    <div class="card" style="cursor:default;padding:4px 16px">
      ${tips.map((t) => `<div class="tip"><span class="dot" style="background:${colour(t.score)}"></span><div>${esc(t.text)}</div></div>`).join('')}
    </div>
    ${r.pitchTrack.length ? `<div class="section-title">Your pitch</div>
      <div class="card" style="cursor:default">${lineChart(r.pitchTrack.map((p) => ({ x: p.t, y: p.st })), { yMin: -8, yMax: 8, band: [-2, 2], xLabel: 'A line that hugs the green band = monotone. Peaks and dips = expression.' })}</div>` : ''}
    ${r.paceTrack.length > 2 ? `<div class="section-title">Your pace</div>
      <div class="card" style="cursor:default">${lineChart(r.paceTrack.map((p) => ({ x: p.t, y: p.wpm })), { yMin: 60, yMax: 240, band: [130, 165], xLabel: 'Words per minute through the speech. Green band = ideal 130–165.' })}</div>` : ''}
    <div class="section-title">Listen back</div>
    <div class="card" style="cursor:default"><audio id="playback" controls preload="metadata"></audio><p id="no-audio" class="chart-cap" hidden>Recording not available.</p></div>
    <div class="section-title">Script review</div>
    <div class="card" style="cursor:default">
      <div class="legend">
        <span><span class="rw skipped">skipped</span></span><span><span class="rw misread">misread</span></span>
        ${usedMarks.map((n) => `<span><span class="mk ${n}">${MARKS[n].label}</span>${MARKS[n].name}</span>`).join('')}
      </div>
      <div class="review">${scriptHtml(words, 'rw')}</div>
    </div>
    <div class="btn-row" style="margin-top:6px">
      <button class="btn" data-act="delete-result" data-id="${e.id}">${I.trash} Delete</button>
      <button class="btn primary" data-act="practise" data-id="${e.speechId}">${I.retry} Try again</button>
    </div>
  </div>`;
}

async function attachPlayback() {
  const e = state.history.find((h) => h.id === state.params.id);
  const audio = document.getElementById('playback');
  if (!audio || !e) return;
  const url = e.audioUrl || (await recordingUrl(e.recordingId));
  if (url) audio.src = url;
  else { audio.hidden = true; document.getElementById('no-audio').hidden = false; }
}

function render() {
  const views = { library: viewLibrary, mine: viewMine, history: viewHistory, detail: viewDetail, edit: viewEdit, result: viewResult };
  const html = views[state.view]?.();
  if (typeof html === 'string') { app.innerHTML = html; app.dataset.ok = '1'; }
  if (state.view === 'edit') bindEditor();
  if (state.view === 'result') attachPlayback();
}

// ---------- editor ----------
function bindEditor() {
  const ta = document.getElementById('f-text');
  const upd = () => {
    document.getElementById('f-count').textContent = `${wordCount(ta.value)} words`;
    document.getElementById('f-mins').textContent = `~${estMinutes(ta.value || 'x')} min`;
  };
  ta.addEventListener('input', upd);
  document.getElementById('f-file').addEventListener('change', async (ev) => {
    const f = ev.target.files[0];
    if (!f) return;
    ta.value = (await f.text()).replace(/\r\n?/g, '\n').trim();
    const title = document.getElementById('f-title');
    if (!title.value) title.value = f.name.replace(/\.[^.]+$/, '');
    upd();
  });
}

// ---------- practice / teleprompter ----------
let session = null;

async function practise(id) {
  const speech = getSpeech(id);
  if (!speech) return;
  const perm = await ensurePermissions().catch(() => ({}));
  if (!perm.microphone) return toast('Mainstage needs the microphone. Turn it on in Settings › Mainstage.', 5000);
  if (!perm.speech) return toast('Mainstage needs Speech Recognition. Turn it on in Settings › Mainstage.', 5000);

  const tokens = tokenizeScript(speech.text);
  const norms = tokens.map((t) => t.norm);
  const follow = state.settings.follow;

  const el = document.createElement('div');
  el.className = 'prompter';
  el.innerHTML = `
    <div class="prompter-head"><span class="rec-dot"></span><span class="timer" id="p-time">0:00</span><span class="live-wpm" id="p-wpm"></span></div>
    <div class="meter"><i id="p-meter"></i></div>
    <div class="prompter-text ${follow ? '' : 'nofollow'}" id="p-text" style="font-size:${state.settings.fontSize}px;line-height:1.45">${scriptHtml(tokens, 'w')}</div>
    <div class="prompter-foot">
      <button class="btn" id="p-cancel" style="flex:0 0 34%">Cancel</button>
      <button class="btn primary" id="p-stop">${I.stop} Finish &amp; score</button>
    </div>
    <div class="countdown" id="p-count">3</div>`;
  document.body.appendChild(el);

  const textEl = el.querySelector('#p-text');
  const spans = [...textEl.querySelectorAll('.w')];
  let pos = -1, t0 = 0, spokenWords = 0, timer = null, closed = false;

  const highlight = () => {
    spans.forEach((s, i) => { s.classList.toggle('read', i <= pos); s.classList.toggle('cur', i === pos + 1); });
    const cur = spans[Math.min(pos + 1, spans.length - 1)];
    if (cur) {
      const target = cur.offsetTop - textEl.clientHeight * 0.35;
      if (Math.abs(textEl.scrollTop - target) > 24) textEl.scrollTo({ top: target, behavior: 'smooth' });
    }
  };

  const recorder = createRecorder({
    locale: state.settings.locale,
    onPartial: (text) => {
      spokenWords = text.split(/\s+/).filter(Boolean).length;
      if (!follow) return;
      const next = trackPosition(norms, text, Math.max(pos, 0));
      if (next !== pos) { pos = next; highlight(); }
    },
    onLevel: (db) => {
      const pct = Math.max(0, Math.min(100, ((db + 60) / 50) * 100));
      el.querySelector('#p-meter').style.width = pct + '%';
    }
  });

  const close = () => { closed = true; clearInterval(timer); el.remove(); };

  el.querySelector('#p-cancel').onclick = async () => {
    close();
    try { await recorder.cancel(); } catch {}
  };

  el.querySelector('#p-stop').onclick = async () => {
    if (!t0) return;
    clearInterval(timer);
    const overlay = showAnalysing('Transcribing your speech…');
    let res;
    try {
      res = await recorder.stop();
    } catch (err) {
      overlay.remove(); close();
      return toast('Something went wrong: ' + (err.message || err), 5000);
    }
    close();
    overlay.querySelector('p').textContent = 'Analysing your delivery…';
    await new Promise((r) => setTimeout(r, 50)); // let the message paint
    if (!res.segments?.length) {
      overlay.remove();
      if (res.recordingId) deleteRecording(res.recordingId);
      return toast(res.warning ? `No speech picked up (${res.warning}). Try again a little closer to the phone.` : 'No speech picked up – try again a little closer to the phone.', 5000);
    }
    const report = analyze({ script: speech.text, segments: res.segments, samples: res.samples, sampleRate: res.sampleRate, duration: res.duration });
    let warning = res.warning || '';
    if (isNative && !res.onDevice) warning = 'On-device speech recognition isn\'t available for this accent on your iPhone, so long speeches may be cut short. Try "English (US)" or a shorter speech.';
    const entry = {
      id: uid(), speechId: speech.id, title: speech.title, date: Date.now(),
      duration: res.duration, recordingId: res.recordingId || null,
      audioUrl: isNative ? null : res.audioUrl, // browser preview only (not persisted across reloads)
      warning, report
    };
    state.history.unshift(entry);
    for (const old of state.history.splice(MAX_HISTORY)) deleteRecording(old.recordingId);
    await save('history', state.history.map(({ audioUrl, ...rest }) => rest));
    overlay.remove();
    go('result', { id: entry.id, from: state.view === 'result' ? 'history' : state.view });
  };

  // countdown, then start recording
  const countEl = el.querySelector('#p-count');
  for (const n of [3, 2, 1]) {
    if (closed) return;
    countEl.textContent = n;
    await new Promise((r) => setTimeout(r, 800));
  }
  if (closed) return;
  try {
    await recorder.start();
  } catch (err) {
    close();
    return toast('Couldn\'t start recording: ' + (err.message || err), 5000);
  }
  countEl.remove();
  t0 = Date.now();
  if (follow) highlight();
  timer = setInterval(() => {
    const secs = (Date.now() - t0) / 1000;
    el.querySelector('#p-time').textContent = fmtTime(secs);
    if (secs > 5 && spokenWords) el.querySelector('#p-wpm').textContent = `${Math.round(spokenWords / (secs / 60))} wpm`;
  }, 250);
  session = { recorder };
}

function showAnalysing(msg) {
  const o = document.createElement('div');
  o.className = 'analysing';
  o.innerHTML = `<div class="spinner"></div><h3 style="margin:0">Scoring your speech</h3><p class="sub" style="margin:0">${esc(msg)}</p>`;
  document.body.appendChild(o);
  return o;
}

// ---------- events ----------
app.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const { act, id } = el.dataset;
  switch (act) {
    case 'tab': return go(id);
    case 'filter': state.filter = id; return render();
    case 'open': return go('detail', { id });
    case 'new': return go('edit', {});
    case 'edit': return go('edit', { id });
    case 'practise': return practise(id);
    case 'result': return go('result', { id, from: state.view === 'detail' ? 'detail' : 'history', speechId: state.params.id });
    case 'back-from-result': {
      const e = state.history.find((h) => h.id === state.params.id);
      return state.params.from === 'history' ? go('history') : go('detail', { id: e?.speechId });
    }
    case 'toggle-follow':
      state.settings.follow = !state.settings.follow;
      el.classList.toggle('on', state.settings.follow);
      return save('settings', state.settings);
    case 'paste':
      try {
        const t = await navigator.clipboard.readText();
        if (t) { const ta = document.getElementById('f-text'); ta.value = t.trim(); ta.dispatchEvent(new Event('input')); }
      } catch { toast('Couldn\'t read the clipboard – long-press in the box and choose Paste.'); }
      return;
    case 'save-speech': {
      const title = document.getElementById('f-title').value.trim() || 'Untitled speech';
      const text = document.getElementById('f-text').value.trim();
      if (wordCount(text) < 5) return toast('Add a few more words to your speech first.');
      if (id) Object.assign(state.mine.find((m) => m.id === id), { title, text });
      else state.mine.unshift({ id: 'my-' + uid(), title, text, category: 'Mine', created: Date.now() });
      await save('mine', state.mine);
      return go('detail', { id: id || state.mine[0].id });
    }
    case 'delete-speech':
      if (!confirm('Delete this speech? Your past scores for it will stay in Progress.')) return;
      state.mine = state.mine.filter((m) => m.id !== id);
      await save('mine', state.mine);
      return go('mine');
    case 'delete-result': {
      if (!confirm('Delete this result and its recording?')) return;
      const e = state.history.find((h) => h.id === id);
      state.history = state.history.filter((h) => h.id !== id);
      await deleteRecording(e?.recordingId);
      await save('history', state.history);
      return go('history');
    }
  }
});

app.addEventListener('input', (ev) => {
  const key = ev.target.dataset?.set;
  if (!key) return;
  state.settings[key] = key === 'fontSize' ? +ev.target.value : ev.target.value;
  save('settings', state.settings);
});

// ---------- start ----------
(async function init() {
  render(); // draw straight away, then fill in saved data
  state.mine = await load('mine', []);
  state.history = await load('history', []);
  Object.assign(state.settings, await load('settings', {}));
  render();
})();
