// Persistent storage: Capacitor Preferences on device (survives iOS storage clean-up), localStorage in a browser.
const Prefs = window.Capacitor?.isNativePlatform?.() ? window.Capacitor.Plugins?.Preferences : null;

export async function load(key, fallback) {
  try {
    const raw = Prefs ? (await Prefs.get({ key })).value : localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export async function save(key, value) {
  const raw = JSON.stringify(value);
  if (Prefs) await Prefs.set({ key, value: raw });
  else localStorage.setItem(key, raw);
}
