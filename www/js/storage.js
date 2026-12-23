// Persistent storage: Capacitor Preferences on device (survives iOS storage clean-up), localStorage in a browser.
const Prefs = window.Capacitor?.isNativePlatform?.() && window.Capacitor.registerPlugin
  ? window.Capacitor.registerPlugin('Preferences')
  : null;

const withTimeout = (p, ms = 2500) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('storage timeout')), ms))]);

export async function load(key, fallback) {
  try {
    const raw = Prefs ? (await withTimeout(Prefs.get({ key }))).value : localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export async function save(key, value) {
  const raw = JSON.stringify(value);
  try {
    if (Prefs) await withTimeout(Prefs.set({ key, value: raw }));
    else localStorage.setItem(key, raw);
  } catch {
    try { localStorage.setItem(key, raw); } catch {}
  }
}
