// Bridge to the native SpeechCoach plugin, with a browser fallback for previewing.
const Cap = window.Capacitor;
export const isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
const Coach = isNative ? Cap.registerPlugin('SpeechCoach') : null;

export async function ensurePermissions() {
  if (isNative) return Coach.ensurePermissions();
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    return { microphone: true, speech: !!(window.SpeechRecognition || window.webkitSpeechRecognition) };
  } catch {
    return { microphone: false, speech: false };
  }
}

export async function recordingUrl(recordingId) {
  if (!isNative || !recordingId) return null;
  const { path, exists } = await Coach.getRecordingPath({ id: recordingId });
  return exists ? Cap.convertFileSrc(path) : null;
}

export async function deleteRecording(recordingId) {
  if (isNative && recordingId) await Coach.deleteRecording({ id: recordingId });
}

async function decode(url) {
  const buf = await (await fetch(url)).arrayBuffer();
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  try {
    const audio = await ctx.decodeAudioData(buf);
    return { samples: audio.getChannelData(0), sampleRate: audio.sampleRate };
  } finally {
    ctx.close?.();
  }
}

// ---------- native recorder ----------
function nativeRecorder({ onPartial, onLevel, locale }) {
  const handles = [];
  let id = null;
  return {
    async start() {
      handles.push(await Coach.addListener('partial', (e) => onPartial?.(e.text || '')));
      handles.push(await Coach.addListener('level', (e) => onLevel?.(e.db)));
      const res = await Coach.start({ locale });
      id = res.id;
      return res;
    },
    async stop() {
      const res = await Coach.stop();
      handles.forEach((h) => h.remove());
      const audioUrl = await recordingUrl(res.id);
      let samples = null, sampleRate = 48000;
      if (audioUrl) ({ samples, sampleRate } = await decode(audioUrl));
      return { ...res, recordingId: res.id, audioUrl, samples, sampleRate };
    },
    async cancel() {
      handles.forEach((h) => h.remove());
      await Coach.cancel();
      id = null;
    }
  };
}

// ---------- browser fallback (preview only: no per-word timings) ----------
function webRecorder({ onPartial, onLevel, locale }) {
  let stream, ctx, proc, src, rec, t0, levelTimer;
  const chunks = [];
  let finalText = '', interim = '';
  return {
    async start() {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const Ctx = window.AudioContext || window.webkitAudioContext;
      ctx = new Ctx();
      src = ctx.createMediaStreamSource(stream);
      proc = ctx.createScriptProcessor(4096, 1, 1);
      let lastDb = -90;
      proc.onaudioprocess = (e) => {
        const d = e.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(d));
        let s = 0;
        for (let i = 0; i < d.length; i++) s += d[i] * d[i];
        lastDb = 20 * Math.log10(Math.max(Math.sqrt(s / d.length), 1e-6));
      };
      levelTimer = setInterval(() => onLevel?.(lastDb), 80);
      src.connect(proc);
      proc.connect(ctx.destination);
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (SR) {
        rec = new SR();
        rec.lang = locale;
        rec.continuous = true;
        rec.interimResults = true;
        rec.onresult = (e) => {
          interim = '';
          for (let i = e.resultIndex; i < e.results.length; i++) {
            if (e.results[i].isFinal) finalText += ' ' + e.results[i][0].transcript;
            else interim += ' ' + e.results[i][0].transcript;
          }
          onPartial?.((finalText + interim).trim());
        };
        rec.onend = () => { if (rec) try { rec.start(); } catch {} };
        rec.start();
      }
      t0 = performance.now();
      return { id: null, onDevice: false };
    },
    async stop() {
      const duration = (performance.now() - t0) / 1000;
      const r = rec; rec = null; r?.stop();
      clearInterval(levelTimer);
      proc.disconnect(); src.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      const total = chunks.reduce((n, c) => n + c.length, 0);
      const samples = new Float32Array(total);
      let o = 0;
      for (const c of chunks) { samples.set(c, o); o += c.length; }
      const sampleRate = ctx.sampleRate;
      ctx.close();
      const text = (finalText + interim).trim();
      const segments = text ? text.split(/\s+/).map((w) => ({ text: w, start: 0, duration: 0, confidence: 1 })) : [];
      return {
        duration, segments, transcript: text, samples, sampleRate,
        recordingId: null,
        audioUrl: URL.createObjectURL(encodeWav(samples, sampleRate)),
        warning: 'Browser preview: word timings unavailable, so pace and pause scores are estimates.'
      };
    },
    async cancel() {
      const r = rec; rec = null; r?.abort?.();
      clearInterval(levelTimer);
      try { proc.disconnect(); src.disconnect(); } catch {}
      stream?.getTracks().forEach((t) => t.stop());
      ctx?.close();
    }
  };
}

function encodeWav(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  return new Blob([buf], { type: 'audio/wav' });
}

export function createRecorder(opts) {
  return isNative ? nativeRecorder(opts) : webRecorder(opts);
}
