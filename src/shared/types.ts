export type ProviderMode = "relay" | "official";
export type QuotaMeterKind = "balance" | "quota" | "spend";
export type OfficialProviderCategory = "api" | "plan";
export type ProviderStatus = "ok" | "error" | "unconfigured" | "unavailable" | "pending";
export type AlertSeverity = "warning" | "critical";
export type AlertState = "none" | "warning" | "critical";
export type AlertCode = "low_balance" | "low_remaining" | "refresh_failed";
export type FloatingDensity = "expanded" | "compact";
export type FloatingDockEdge = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export interface QuotaMeter {
  id: string;
  label: string;
  kind: QuotaMeterKind;
  remaining: number | null;
  used: number | null;
  limit: number | null;
  unit: string;
  resetAt: string | null;
  remainingPercent: number | null;
  aggregate: boolean;
}

export interface QuotaSnapshot {
  primaryMeterId: string;
  meters: QuotaMeter[];
}

export interface SecondaryCredentialSummary {
  key: string;
  label: string;
  placeholder: string;
  help: string;
  required: boolean;
  sensitive: boolean;
}

export interface OfficialProviderPresetSummary {
  id: string;
  name: string;
  category: OfficialProviderCategory;
  categoryLabel: string;
  credentialLabel: string;
  credentialPlaceholder: string;
  credentialHelp: string;
  credentialFieldCount: 1 | 2;
  secondaryCredential: SecondaryCredentialSummary | null;
  defaultUnit: string;
  supportsManualLimit: boolean;
  supportsCurrencyOverride: boolean;
}

export interface RelayProviderPresetSummary {
  id: string;
  name: string;
  description: string;
  credentialLabel: string;
  credentialPlaceholder: string;
  credentialHelp: string;
  credentialFieldCount: 1 | 2;
  secondaryCredential: SecondaryCredentialSummary | null;
  defaultUnit: string;
  supportsManualLimit: boolean;
  supportsCurrencyOverride: boolean;
  supportsPriceMultiplier: boolean;
}

export interface MeterAlertThreshold {
  remainingPercentBelow: number | null;
  remainingBelow: number | null;
  criticalPercentBelow: number | null;
  criticalRemainingBelow: number | null;
}

export interface ProviderAlertConfig {
  enabled: boolean;
  notify: boolean;
  cooldownMinutes: number | null;
  alertOnError: boolean;
  defaultRule: MeterAlertThreshold;
  meterRules: Record<string, MeterAlertThreshold>;
}

export interface ProviderAlertEvaluation {
  providerId: string;
  providerName: string;
  code: AlertCode;
  severity: AlertSeverity;
  meterId: string | null;
  meterLabel: string | null;
  remaining: number | null;
  remainingPercent: number | null;
  unit: string | null;
  threshold: number | null;
  resetAt: string | null;
  snoozedUntil: string | null;
  message: string;
}

export interface QuietHoursConfig {
  enabled: boolean;
  start: string;
  end: string;
}

export interface GlobalAlertSettings {
  enabled: boolean;
  notify: boolean;
  defaultRemainingPercentBelow: number;
  defaultCooldownMinutes: number;
  batchAggregate: boolean;
  quietHours: QuietHoursConfig;
  dynamicFeaturesEnabled: boolean;
  backgroundScheduleEnabled: boolean;
  backgroundScheduleCron: string;
}

export interface UsageTrend {
  delta24h: number | null;
  delta7d: number | null;
  dailyBurnRate: number | null;
  estimatedRunwayDays: number | null;
  unit: string;
  sampleCount: number;
  updatedAt: string;
}

export interface UsageHistorySample {
  t: number;
  r: number | null;
  u: number | null;
  l: number | null;
  rst: string | null;
}

export interface FocusIntent {
  providerId: string | null;
  filter: string | null;
  triggerRefresh: boolean;
  source: string;
  createdAt: number;
}

export interface FloatingPrefs {
  x: number | null;
  y: number | null;
  displayId: number | string | null;
  density: FloatingDensity;
  opacity: number;
  alwaysOnTop: boolean;
  sortAlertsFirst: boolean;
  onlyAlerts: boolean;
}

export interface FloatingLayoutMetrics {
  contentHeight: number;
  availableHeight?: number;
  availableTop?: number;
  density?: FloatingDensity;
}

export interface OpenMainPanelOptions {
  focusProviderId?: string;
  providerId?: string;
  filter?: string;
  triggerRefresh?: boolean;
}

export interface SubInputDetails {
  text: string;
}

export interface QuotaProvider {
  id: string;
  mode: ProviderMode;
  name: string;
  officialPresetId: string | null;
  officialPresetName: string | null;
  officialPresetAvailable: boolean;
  officialPresetUnavailableReason: string | null;
  relayPresetId: string | null;
  relayPresetName: string | null;
  relayPresetAvailable: boolean;
  relayPresetUnavailableReason: string | null;
  baseUrl: string;
  allowInsecureHttp: boolean;
  manualLimit: number | null;
  currencyOverride: string;
  defaultUnit: string;
  priceMultiplier: number;
  refreshIntervalMinutes: number;
  showInFloatingWindow: boolean;
  sortOrder: number | null;
  group: string;
  alertConfig: ProviderAlertConfig;
  snapshot: QuotaSnapshot | null;
  status: ProviderStatus;
  lastCheckedAt: string | null;
  lastError: string;
  createdAt: string;
  updatedAt: string;
  hasApiKey: boolean;
  hasSecondaryCredential: boolean;
  credentialConfigured: boolean;
  alerts: ProviderAlertEvaluation[];
  alertState: AlertState;
  activeAlertCount: number;
  usageTrend: UsageTrend | null;
}

interface ProviderInputBase {
  id?: string;
  mode: ProviderMode;
  name: string;
  apiKey?: string;
  secondaryCredential?: string;
  clearSecondaryCredential?: boolean;
  manualLimit: number | null;
  refreshIntervalMinutes: number;
  alertConfig?: ProviderAlertConfig;
  sortOrder?: number | null;
  group?: string;
}

export interface RelayProviderInput extends ProviderInputBase {
  mode: "relay";
  relayPresetId: string;
  baseUrl: string;
  allowInsecureHttp?: boolean;
  currencyOverride: string;
  priceMultiplier: number;
}

export interface RelayTestInput extends RelayProviderInput {
  confirmedTarget: string;
}

export interface OfficialProviderInput extends ProviderInputBase {
  mode: "official";
  officialPresetId: string;
  currencyOverride: string;
}

export type ProviderInput = RelayProviderInput | OfficialProviderInput;

export interface SyncState {
  state: number | null;
  label: string;
}

export interface QuotaBridge {
  getSyncState(): Promise<SyncState>;
  listOfficialProviderPresets(): Promise<OfficialProviderPresetSummary[]>;
  listRelayProviderPresets(): Promise<RelayProviderPresetSummary[]>;
  listProviders(): Promise<QuotaProvider[]>;
  saveProvider(input: ProviderInput): Promise<QuotaProvider>;
  setProviderFloatingVisibility(id: string, visible: boolean): Promise<QuotaProvider>;
  testRelayProvider(input: RelayTestInput): Promise<QuotaSnapshot>;
  testOfficialProvider(input: OfficialProviderInput): Promise<QuotaSnapshot>;
  deleteProvider(id: string): Promise<boolean>;
  refreshProvider(id: string): Promise<QuotaProvider>;
  refreshDueProviders(): Promise<QuotaProvider[]>;
  refreshAll(): Promise<QuotaProvider[]>;
  openFloatingWindow(options?: { density?: FloatingDensity }): Promise<boolean>;
  closeFloatingWindow(): Promise<boolean>;
  getAlertSettings(): Promise<GlobalAlertSettings>;
  saveAlertSettings(patch: Partial<GlobalAlertSettings>): Promise<GlobalAlertSettings>;
  updateProviderAlertConfig(id: string, alertConfig: ProviderAlertConfig): Promise<QuotaProvider>;
  snoozeProviderAlert(id: string, hours?: number): Promise<QuotaProvider>;
  clearProviderAlertSnooze(id: string): Promise<QuotaProvider>;
  getUsageHistory(id: string): Promise<UsageHistorySample[]>;
  isBackgroundScheduleSupported(): boolean;
  getFocusIntent(): FocusIntent | null;
  consumeFocusIntent(): FocusIntent | null;
  setSubInput(onChange: (details: SubInputDetails) => void, placeholder?: string, isFocus?: boolean): boolean;
  removeSubInput(): boolean;
  setSubInputValue(text: string): boolean;
  redirectHotKeySetting(cmdLabel: string): void;
  onProvidersUpdated(listener: () => void): () => void;
  onFocusIntent(listener: (intent: FocusIntent) => void): () => void;
}

export interface FloatingBridge {
  getFloatingPrefs(): FloatingPrefs;
  updateFloatingPrefs(patch: Partial<FloatingPrefs>): FloatingPrefs;
  reportFloatingLayout(metrics: FloatingLayoutMetrics): boolean;
  openMainPanel(options?: OpenMainPanelOptions): boolean;
  setFloatingAlwaysOnTop(flag: boolean): FloatingPrefs;
  dockFloatingWindow(edge: FloatingDockEdge): FloatingPrefs;
  notifyProvidersUpdated(): boolean;
  closeFloatingWindow(): boolean | Promise<boolean>;
  onFloatingPrefsUpdated(listener: (prefs: FloatingPrefs) => void): () => void;
  onFloatingSyncRequested(listener: () => void): () => void;
}

declare global {
  interface Window {
    floatingBridge?: FloatingBridge;
    utools?: {
      isDarkColors?: () => boolean;
    };
  }
}
