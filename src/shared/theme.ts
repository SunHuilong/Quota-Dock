export type ThemeMode = "system" | "light" | "dark";

const THEME_STORAGE_KEY = "quota-dock/theme-mode";
const THEME_CHANNEL_NAME = "quota-dock/theme-mode";
const systemDarkMode = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<(mode: ThemeMode) => void>();

let themeMode = readStoredThemeMode();
let initialized = false;
let themeChannel: BroadcastChannel | null = null;

function normalizeThemeMode(value: string | null | undefined): ThemeMode {
  return value === "light" || value === "dark" || value === "system" ? value : "system";
}

function readStoredThemeMode(): ThemeMode {
  try {
    return normalizeThemeMode(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}

function isSystemDark(): boolean {
  try {
    const utoolsApi = (window as { utools?: { isDarkColors?: () => boolean } }).utools;
    if (utoolsApi && typeof utoolsApi.isDarkColors === "function") {
      return Boolean(utoolsApi.isDarkColors());
    }
  } catch {
    // Fallback to prefers-color-scheme media query.
  }
  return Boolean(systemDarkMode.matches);
}

function effectiveTheme(mode: ThemeMode): "light" | "dark" {
  return mode === "system" ? (isSystemDark() ? "dark" : "light") : mode;
}

function applyTheme() {
  const theme = effectiveTheme(themeMode);
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.themeMode = themeMode;
  document.documentElement.style.colorScheme = theme;
}

function notifyThemeMode() {
  for (const listener of listeners) {
    listener(themeMode);
  }
}

function syncExternalThemeMode(rawMode: string | null | undefined) {
  const nextMode = normalizeThemeMode(rawMode);
  if (nextMode === themeMode) {
    applyTheme();
    return;
  }

  themeMode = nextMode;
  applyTheme();
  notifyThemeMode();
}

function handleSystemThemeChange() {
  if (themeMode === "system") {
    applyTheme();
  }
}

function handleThemeStorage(event: StorageEvent) {
  if (event.key !== null && event.key !== THEME_STORAGE_KEY) {
    return;
  }
  syncExternalThemeMode(event.newValue ?? readStoredThemeMode());
}

function handleWindowFocusOrVisibility() {
  syncExternalThemeMode(readStoredThemeMode());
}

export function initializeTheme() {
  applyTheme();

  if (initialized) {
    return;
  }

  initialized = true;
  systemDarkMode.addEventListener("change", handleSystemThemeChange);
  window.addEventListener("storage", handleThemeStorage);
  window.addEventListener("focus", handleWindowFocusOrVisibility);

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        handleWindowFocusOrVisibility();
      }
    });
  }

  if (typeof BroadcastChannel === "function") {
    try {
      themeChannel = new BroadcastChannel(THEME_CHANNEL_NAME);
      themeChannel.addEventListener("message", (event: MessageEvent<{ mode?: string }>) => {
        if (event.data && typeof event.data.mode === "string") {
          syncExternalThemeMode(event.data.mode);
        }
      });
    } catch {
      themeChannel = null;
    }
  }
}

export function getThemeMode() {
  return themeMode;
}

export function setThemeMode(nextMode: ThemeMode) {
  if (nextMode === themeMode) {
    applyTheme();
    return;
  }

  themeMode = nextMode;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, nextMode);
  } catch {
    // The current window still receives the selected theme when storage is unavailable.
  }
  try {
    themeChannel?.postMessage({ mode: nextMode });
  } catch {
    // Ignore broadcast failure.
  }
  applyTheme();
  notifyThemeMode();
}

export function subscribeThemeMode(listener: (mode: ThemeMode) => void) {
  listeners.add(listener);
  listener(themeMode);
  return () => listeners.delete(listener);
}
