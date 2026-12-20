import type {
  FloatingBridge,
  FloatingDockEdge,
  FloatingLayoutMetrics,
  FloatingPrefs,
  FocusIntent,
  GlobalAlertSettings,
  MeterAlertThreshold,
  OfficialProviderInput,
  OfficialProviderPresetSummary,
  OpenMainPanelOptions,
  ProviderAlertConfig,
  ProviderInput,
  QuotaBridge,
  QuotaProvider,
  QuotaSnapshot,
  RelayProviderPresetSummary,
  RelayTestInput,
  SubInputDetails,
  SyncState,
  UsageHistorySample
} from "./types";

const UNAVAILABLE_MESSAGE = "未检测到 uTools preload，请在 uTools 开发者工具中加载 dist 目录";
const FALLBACK_FLOATING_PREFS_KEY = "quota-dock/floating-prefs-fallback";

export function createDefaultMeterAlertThreshold(): MeterAlertThreshold {
  return {
    remainingPercentBelow: null,
    remainingBelow: null,
    criticalPercentBelow: null,
    criticalRemainingBelow: null
  };
}

export function createDefaultProviderAlertConfig(): ProviderAlertConfig {
  return {
    enabled: false,
    notify: true,
    cooldownMinutes: null,
    alertOnError: false,
    defaultRule: createDefaultMeterAlertThreshold(),
    meterRules: {}
  };
}

export function createDefaultGlobalAlertSettings(): GlobalAlertSettings {
  return {
    enabled: false,
    notify: true,
    defaultRemainingPercentBelow: 20,
    defaultCooldownMinutes: 240,
    batchAggregate: true,
    quietHours: {
      enabled: false,
      start: "23:00",
      end: "08:00"
    },
    dynamicFeaturesEnabled: true,
    backgroundScheduleEnabled: false,
    backgroundScheduleCron: "*/30 * * * *"
  };
}

export function createDefaultFloatingPrefs(): FloatingPrefs {
  return {
    x: null,
    y: null,
    displayId: null,
    density: "expanded",
    opacity: 0.94,
    alwaysOnTop: true,
    sortAlertsFirst: true,
    onlyAlerts: false
  };
}

function getUnavailableMessage() {
  if (window.__quotaPreloadError?.message) {
    return `preload 加载失败：${window.__quotaPreloadError.message}`;
  }

  return UNAVAILABLE_MESSAGE;
}

function createUnavailableBridge(): QuotaBridge {
  const fail = async <T>(): Promise<T> => {
    throw new Error(getUnavailableMessage());
  };

  return {
    async getSyncState(): Promise<SyncState> {
      return {
        state: null,
        label: window.__quotaPreloadError ? "preload 加载失败" : "preload 未连接"
      };
    },
    listOfficialProviderPresets(): Promise<OfficialProviderPresetSummary[]> {
      return fail();
    },
    listRelayProviderPresets(): Promise<RelayProviderPresetSummary[]> {
      return fail();
    },
    listProviders(): Promise<QuotaProvider[]> {
      return fail();
    },
    saveProvider(_input: ProviderInput): Promise<QuotaProvider> {
      return fail();
    },
    setProviderFloatingVisibility(_id: string, _visible: boolean): Promise<QuotaProvider> {
      return fail();
    },
    testRelayProvider(_input: RelayTestInput): Promise<QuotaSnapshot> {
      return fail();
    },
    testOfficialProvider(_input: OfficialProviderInput): Promise<QuotaSnapshot> {
      return fail();
    },
    deleteProvider(_id: string): Promise<boolean> {
      return fail();
    },
    refreshProvider(_id: string): Promise<QuotaProvider> {
      return fail();
    },
    refreshDueProviders(): Promise<QuotaProvider[]> {
      return fail();
    },
    refreshAll(): Promise<QuotaProvider[]> {
      return fail();
    },
    openFloatingWindow(): Promise<boolean> {
      return fail();
    },
    closeFloatingWindow(): Promise<boolean> {
      return fail();
    },
    async getAlertSettings(): Promise<GlobalAlertSettings> {
      return createDefaultGlobalAlertSettings();
    },
    saveAlertSettings(_patch: Partial<GlobalAlertSettings>): Promise<GlobalAlertSettings> {
      return fail();
    },
    updateProviderAlertConfig(_id: string, _alertConfig: ProviderAlertConfig): Promise<QuotaProvider> {
      return fail();
    },
    snoozeProviderAlert(_id: string, _hours?: number): Promise<QuotaProvider> {
      return fail();
    },
    clearProviderAlertSnooze(_id: string): Promise<QuotaProvider> {
      return fail();
    },
    async getUsageHistory(_id: string): Promise<UsageHistorySample[]> {
      return [];
    },
    isBackgroundScheduleSupported(): boolean {
      return false;
    },
    getFocusIntent(): FocusIntent | null {
      return null;
    },
    consumeFocusIntent(): FocusIntent | null {
      return null;
    },
    setSubInput(_onChange: (details: SubInputDetails) => void, _placeholder?: string, _isFocus?: boolean): boolean {
      return false;
    },
    removeSubInput(): boolean {
      return false;
    },
    setSubInputValue(_text: string): boolean {
      return false;
    },
    redirectHotKeySetting(_cmdLabel: string): void {
      // No-op outside uTools.
    },
    onProvidersUpdated(_listener: () => void): () => void {
      return () => {};
    },
    onFocusIntent(_listener: (intent: FocusIntent) => void): () => void {
      return () => {};
    }
  };
}

function clampOpacity(value: unknown, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.round(Math.min(1, Math.max(0.45, num)) * 100) / 100;
}

function normalizeFallbackPrefs(raw: unknown): FloatingPrefs {
  const defaults = createDefaultFloatingPrefs();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return defaults;
  }
  const source = raw as Partial<FloatingPrefs>;
  const rawDensity = String((raw as { density?: unknown }).density ?? "")
    .trim()
    .toLowerCase();
  const density: FloatingPrefs["density"] =
    rawDensity === "compact" || rawDensity === "collapsed"
      ? "compact"
      : rawDensity === "expanded"
        ? "expanded"
        : defaults.density;

  return {
    x: typeof source.x === "number" && Number.isFinite(source.x) ? source.x : null,
    y: typeof source.y === "number" && Number.isFinite(source.y) ? source.y : null,
    displayId: source.displayId ?? null,
    density,
    opacity: clampOpacity(source.opacity, defaults.opacity),
    alwaysOnTop: source.alwaysOnTop !== false,
    sortAlertsFirst: source.sortAlertsFirst !== false,
    onlyAlerts: Boolean(source.onlyAlerts)
  };
}

function createFallbackFloatingBridge(): FloatingBridge {
  const prefsListeners = new Set<(prefs: FloatingPrefs) => void>();
  const syncListeners = new Set<() => void>();

  function readPrefs(): FloatingPrefs {
    try {
      const raw = window.localStorage.getItem(FALLBACK_FLOATING_PREFS_KEY);
      return raw ? normalizeFallbackPrefs(JSON.parse(raw)) : createDefaultFloatingPrefs();
    } catch {
      return createDefaultFloatingPrefs();
    }
  }

  let currentPrefs = readPrefs();

  function writePrefs(next: FloatingPrefs): FloatingPrefs {
    currentPrefs = normalizeFallbackPrefs(next);
    try {
      window.localStorage.setItem(FALLBACK_FLOATING_PREFS_KEY, JSON.stringify(currentPrefs));
    } catch {
      // Keep in-memory state when localStorage is unavailable.
    }
    const snapshot = { ...currentPrefs };
    for (const listener of prefsListeners) {
      try {
        listener(snapshot);
      } catch {
        // Ignore listener errors in fallback bridge.
      }
    }
    return snapshot;
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("storage", (event: StorageEvent) => {
      if (event.key !== FALLBACK_FLOATING_PREFS_KEY) {
        return;
      }
      currentPrefs = readPrefs();
      const snapshot = { ...currentPrefs };
      for (const listener of prefsListeners) {
        try {
          listener(snapshot);
        } catch {
          // Ignore listener errors.
        }
      }
    });
  }

  return {
    getFloatingPrefs(): FloatingPrefs {
      currentPrefs = readPrefs();
      return { ...currentPrefs };
    },
    updateFloatingPrefs(patch: Partial<FloatingPrefs>): FloatingPrefs {
      return writePrefs({ ...currentPrefs, ...(patch || {}) });
    },
    reportFloatingLayout(_metrics: FloatingLayoutMetrics): boolean {
      return true;
    },
    openMainPanel(_options?: OpenMainPanelOptions): boolean {
      return false;
    },
    setFloatingAlwaysOnTop(flag: boolean): FloatingPrefs {
      return writePrefs({ ...currentPrefs, alwaysOnTop: Boolean(flag) });
    },
    dockFloatingWindow(_edge: FloatingDockEdge): FloatingPrefs {
      return { ...currentPrefs };
    },
    notifyProvidersUpdated(): boolean {
      for (const listener of syncListeners) {
        try {
          listener();
        } catch {
          // Ignore.
        }
      }
      return true;
    },
    closeFloatingWindow(): boolean {
      if (typeof window !== "undefined" && typeof window.close === "function") {
        window.close();
      }
      return true;
    },
    onFloatingPrefsUpdated(listener: (prefs: FloatingPrefs) => void): () => void {
      prefsListeners.add(listener);
      return () => {
        prefsListeners.delete(listener);
      };
    },
    onFloatingSyncRequested(listener: () => void): () => void {
      syncListeners.add(listener);
      return () => {
        syncListeners.delete(listener);
      };
    }
  };
}

let unavailableBridge: QuotaBridge | null = null;
let fallbackFloatingBridge: FloatingBridge | null = null;

export function getQuotaBridge(): QuotaBridge {
  if (window.quotaBridge) {
    return window.quotaBridge;
  }

  unavailableBridge ||= createUnavailableBridge();
  return unavailableBridge;
}

export function getFloatingBridge(): FloatingBridge {
  if (window.floatingBridge) {
    return window.floatingBridge;
  }

  fallbackFloatingBridge ||= createFallbackFloatingBridge();
  return fallbackFloatingBridge;
}
