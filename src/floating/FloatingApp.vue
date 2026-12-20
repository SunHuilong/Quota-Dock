<script setup lang="ts">
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock3,
  ExternalLink,
  Loader2,
  Maximize2,
  Minimize2,
  Pin,
  PinOff,
  RefreshCw,
  SlidersHorizontal,
  TrendingDown,
  WalletCards,
  X
} from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { getFloatingBridge, getQuotaBridge } from "../shared/bridge";
import {
  formatDateTime,
  formatMeterDisplayAmount,
  formatMeterUsage,
  formatQuotaValue,
  formatResetCountdown,
  formatRunwayDays,
  formatTime,
  formatUsageDelta,
  isNegativeBalanceMeter,
  isPercentUnit,
  isUsedOnlyMeter,
  meterAlertSeverity,
  meterRemainingPercent,
  primaryMeter,
  providerStatus,
  quotaRemainingPercent
} from "../shared/format";
import { useGlassPointer } from "../shared/glass-pointer";
import type {
  AlertState,
  FloatingDensity,
  FloatingDockEdge,
  FloatingPrefs,
  ProviderAlertEvaluation,
  QuotaMeter,
  QuotaProvider
} from "../shared/types";

const RESET_GRACE_MS = 15_000;

const DOCK_OPTIONS: ReadonlyArray<{ value: FloatingDockEdge; label: string }> = [
  { value: "top-left", label: "左上" },
  { value: "top-right", label: "右上" },
  { value: "bottom-left", label: "左下" },
  { value: "bottom-right", label: "右下" }
];

const bridge = getQuotaBridge();
const floatingBridge = getFloatingBridge();

const providers = ref<QuotaProvider[]>([]);
const prefs = ref<FloatingPrefs>(floatingBridge.getFloatingPrefs());

const loading = ref(true);
const refreshing = ref(false);
const backgroundRefreshing = ref(false);
const refreshingIds = ref<string[]>([]);
const expandedMeterIds = ref<string[]>([]);
const errorMessage = ref("");
const settingsOpen = ref(false);
const nowMs = ref(Date.now());

const shellRef = ref<HTMLElement | null>(null);
const listRef = ref<HTMLElement | null>(null);
const popoverRef = ref<HTMLElement | null>(null);
const settingsButtonRef = ref<HTMLElement | null>(null);

const listHasTopOverflow = ref(false);
const listHasBottomOverflow = ref(false);

let refreshTimer = 0;
let resetTickTimer = 0;
let layoutFrame = 0;
let opacityPersistTimer = 0;
let lastReportedHeight = 0;
let lastReportedDensity: FloatingDensity | null = null;
let stopGlassPointer: (() => void) | null = null;
let resizeObserver: ResizeObserver | null = null;
let unsubscribePrefs: (() => void) | null = null;
let unsubscribeSync: (() => void) | null = null;

const seenFutureResets = new Map<string, number>();
const triggeredResetKeys = new Set<string>();

function providerAlertSeverity(provider: QuotaProvider): AlertState {
  if (provider.alertState === "critical" || provider.alertState === "warning") {
    return provider.alertState;
  }
  if (Array.isArray(provider.alerts) && provider.alerts.length) {
    if (provider.alerts.some((item) => item.severity === "critical")) {
      return "critical";
    }
    if (provider.alerts.some((item) => item.severity === "warning")) {
      return "warning";
    }
  }
  return "none";
}

function alertSeverityRank(state: AlertState): number {
  if (state === "critical") return 2;
  if (state === "warning") return 1;
  return 0;
}

const isCompact = computed(() => prefs.value.density === "compact");
const isHeaderRefreshing = computed(() => refreshing.value || backgroundRefreshing.value);

const totalAlertCount = computed(() =>
  providers.value.reduce((total, provider) => {
    if (typeof provider.activeAlertCount === "number" && provider.activeAlertCount > 0) {
      return total + provider.activeAlertCount;
    }
    if (Array.isArray(provider.alerts) && provider.alerts.length > 0) {
      return total + provider.alerts.length;
    }
    const sev = providerAlertSeverity(provider);
    return sev === "none" ? total : total + 1;
  }, 0)
);

const highestAlertState = computed<AlertState>(() => {
  let highest: AlertState = "none";
  for (const provider of providers.value) {
    const sev = providerAlertSeverity(provider);
    if (sev === "critical") return "critical";
    if (sev === "warning") highest = "warning";
  }
  return totalAlertCount.value > 0 && highest === "none" ? "warning" : highest;
});

const displayedProviders = computed(() => {
  const indexed = providers.value.map((provider, index) => ({
    provider,
    index,
    rank: alertSeverityRank(providerAlertSeverity(provider))
  }));
  const filtered = prefs.value.onlyAlerts ? indexed.filter((item) => item.rank > 0) : indexed;
  if (prefs.value.sortAlertsFirst) {
    filtered.sort((a, b) => b.rank - a.rank || a.index - b.index);
  }
  return filtered.map((item) => item.provider);
});

const headerStatusText = computed(() => {
  if (!providers.value.length) {
    return "暂无站点";
  }
  if (prefs.value.onlyAlerts) {
    return `告警 ${displayedProviders.value.length}/${providers.value.length}`;
  }
  return `${providers.value.length} 站点`;
});

const headerStatusTooltip = computed(() => {
  if (!providers.value.length) {
    return "暂无浮窗站点";
  }
  if (prefs.value.onlyAlerts) {
    return `仅看告警：${displayedProviders.value.length}/${providers.value.length} 个站点`;
  }
  return `${providers.value.length} 个浮窗站点`;
});

const opacityPercent = computed(() => {
  const raw = Number.isFinite(prefs.value.opacity) ? prefs.value.opacity : 0.94;
  return Math.round(Math.min(1, Math.max(0.55, raw)) * 100);
});

const shellStyle = computed(() => ({
  "--floating-surface-opacity": String(Math.min(1, Math.max(0.55, Number(prefs.value.opacity) || 0.94)))
}));

const densityButtonTitle = computed(() =>
  prefs.value.density === "expanded" ? "切换为紧凑视图" : "切换为详细视图"
);

function setError(error: unknown, fallback: string) {
  errorMessage.value = error instanceof Error ? error.message : fallback;
}

function isRefreshingProvider(id: string): boolean {
  return refreshingIds.value.includes(id);
}

function setRefreshingProvider(id: string, value: boolean) {
  refreshingIds.value = value
    ? [...new Set([...refreshingIds.value, id])]
    : refreshingIds.value.filter((item) => item !== id);
}

function recordFutureResets(list: QuotaProvider[], referenceMs: number) {
  const activeProviderIds = new Set(list.map((item) => item.id));
  for (const key of seenFutureResets.keys()) {
    const providerId = key.split("::")[0];
    if (!activeProviderIds.has(providerId)) {
      seenFutureResets.delete(key);
    }
  }

  for (const provider of list) {
    if (!provider.officialPresetAvailable || !provider.relayPresetAvailable) {
      continue;
    }
    for (const meter of provider.snapshot?.meters || []) {
      if (!meter.resetAt) {
        continue;
      }
      const ts = Date.parse(meter.resetAt);
      if (!Number.isFinite(ts) || ts <= referenceMs) {
        continue;
      }
      const key = `${provider.id}::${meter.id}::${meter.resetAt}`;
      if (!triggeredResetKeys.has(key)) {
        seenFutureResets.set(key, ts);
      }
    }
  }
}

function checkResetBoundaries() {
  const currentNow = nowMs.value;
  const dueProviderIds = new Set<string>();

  for (const [key, resetTs] of seenFutureResets.entries()) {
    if (currentNow >= resetTs + RESET_GRACE_MS) {
      seenFutureResets.delete(key);
      triggeredResetKeys.add(key);
      const providerId = key.split("::")[0];
      if (providerId) {
        dueProviderIds.add(providerId);
      }
    }
  }

  for (const providerId of dueProviderIds) {
    const target = providers.value.find((item) => item.id === providerId);
    if (
      target &&
      target.officialPresetAvailable &&
      target.relayPresetAvailable &&
      !isRefreshingProvider(providerId)
    ) {
      void refreshSingleProvider(target);
    }
  }
}

async function applyProviders(nextProviders: QuotaProvider[]) {
  const visibleProviders = nextProviders.filter((provider) => provider.showInFloatingWindow !== false);
  providers.value = visibleProviders;
  recordFutureResets(visibleProviders, Date.now());
  await nextTick();
  scheduleLayoutReport(true);
  return visibleProviders.length;
}

function replaceProvider(updated: QuotaProvider) {
  const existingIndex = providers.value.findIndex((item) => item.id === updated.id);
  const next = [...providers.value];
  if (updated.showInFloatingWindow === false) {
    if (existingIndex >= 0) {
      next.splice(existingIndex, 1);
    }
  } else if (existingIndex >= 0) {
    next.splice(existingIndex, 1, updated);
  } else {
    next.push(updated);
  }
  providers.value = next;
  recordFutureResets(next, Date.now());
  void nextTick(() => scheduleLayoutReport(true));
}

function applyPrefs(nextPrefs: FloatingPrefs) {
  prefs.value = { ...nextPrefs };
  void nextTick(() => scheduleLayoutReport(true));
}

function updatePrefs(patch: Partial<FloatingPrefs>) {
  const updated = floatingBridge.updateFloatingPrefs(patch);
  applyPrefs(updated);
}

function toggleDensity() {
  updatePrefs({ density: prefs.value.density === "expanded" ? "compact" : "expanded" });
}

function toggleAlwaysOnTop() {
  const updated = floatingBridge.setFloatingAlwaysOnTop(!prefs.value.alwaysOnTop);
  applyPrefs(updated);
}

function toggleOnlyAlerts() {
  updatePrefs({ onlyAlerts: !prefs.value.onlyAlerts });
}

function clearOnlyAlerts() {
  updatePrefs({ onlyAlerts: false });
}

function dockTo(edge: FloatingDockEdge) {
  const updated = floatingBridge.dockFloatingWindow(edge);
  applyPrefs(updated);
}

function toggleSettingsPopover() {
  settingsOpen.value = !settingsOpen.value;
  void nextTick(() => scheduleLayoutReport(true));
}

function handleOpacityInput(event: Event) {
  const input = event.target as HTMLInputElement | null;
  const pct = Number(input?.value);
  if (!Number.isFinite(pct)) {
    return;
  }
  const clamped = Math.round(Math.min(100, Math.max(55, pct))) / 100;
  prefs.value = { ...prefs.value, opacity: clamped };

  if (opacityPersistTimer) {
    window.clearTimeout(opacityPersistTimer);
  }
  opacityPersistTimer = window.setTimeout(() => {
    opacityPersistTimer = 0;
    floatingBridge.updateFloatingPrefs({ opacity: clamped });
  }, 120);
}

function handleOpacityCommit(event: Event) {
  const input = event.target as HTMLInputElement | null;
  const pct = Number(input?.value);
  if (!Number.isFinite(pct)) {
    return;
  }
  const clamped = Math.round(Math.min(100, Math.max(55, pct))) / 100;
  if (opacityPersistTimer) {
    window.clearTimeout(opacityPersistTimer);
    opacityPersistTimer = 0;
  }
  updatePrefs({ opacity: clamped });
}

function openMainPanel() {
  floatingBridge.openMainPanel();
}

function openProviderInMain(provider: QuotaProvider) {
  floatingBridge.openMainPanel({ focusProviderId: provider.id, triggerRefresh: true });
}

async function syncProviders() {
  try {
    const count = await applyProviders(await bridge.listProviders());
    errorMessage.value = "";
    loading.value = false;
    return count;
  } catch (error) {
    loading.value = false;
    setError(error, "同步失败");
    return providers.value.length;
  }
}

async function loadDueBackground() {
  if (backgroundRefreshing.value || refreshing.value) {
    return;
  }
  backgroundRefreshing.value = true;
  try {
    await applyProviders(await bridge.refreshDueProviders());
    errorMessage.value = "";
  } catch (error) {
    setError(error, "自动刷新失败");
    if (!providers.value.length) {
      try {
        await applyProviders(await bridge.listProviders());
      } catch {
        await applyProviders([]);
      }
    }
  } finally {
    backgroundRefreshing.value = false;
  }
}

async function refreshAll() {
  if (refreshing.value || loading.value) {
    return;
  }
  refreshing.value = true;
  errorMessage.value = "";
  try {
    await applyProviders(await bridge.refreshAll());
    floatingBridge.notifyProvidersUpdated();
  } catch (error) {
    setError(error, "刷新失败");
  } finally {
    refreshing.value = false;
  }
}

async function refreshSingleProvider(provider: QuotaProvider) {
  if (!provider.officialPresetAvailable || !provider.relayPresetAvailable || isRefreshingProvider(provider.id)) {
    return;
  }
  setRefreshingProvider(provider.id, true);
  errorMessage.value = "";
  try {
    const updated = await bridge.refreshProvider(provider.id);
    replaceProvider(updated);
    floatingBridge.notifyProvidersUpdated();
  } catch (error) {
    setError(error, `刷新 ${provider.name} 失败`);
  } finally {
    setRefreshingProvider(provider.id, false);
  }
}

function closeWindow() {
  try {
    const result = floatingBridge.closeFloatingWindow();
    if (result === false) {
      window.close();
    }
  } catch {
    window.close();
  }
}

function additionalMeters(provider: QuotaProvider): QuotaMeter[] {
  const primaryId = primaryMeter(provider)?.id;
  return (provider.snapshot?.meters || []).filter((meter) => meter.id !== primaryId);
}

function isExtraMetersExpanded(providerId: string): boolean {
  return expandedMeterIds.value.includes(providerId);
}

function toggleExtraMeters(providerId: string) {
  expandedMeterIds.value = isExtraMetersExpanded(providerId)
    ? expandedMeterIds.value.filter((id) => id !== providerId)
    : [...expandedMeterIds.value, providerId];
  void nextTick(() => scheduleLayoutReport(true));
}

function visibleAdditionalMeters(provider: QuotaProvider): QuotaMeter[] {
  const meters = additionalMeters(provider);
  if (!meters.length || !isExtraMetersExpanded(provider.id)) {
    return [];
  }
  return meters;
}

function additionalMetersPreview(provider: QuotaProvider): string {
  const meters = additionalMeters(provider);
  if (!meters.length) {
    return "";
  }
  return meters
    .slice(0, 2)
    .map((meter) => {
      const shortLabel = meter.label
        .replace(/可用余额$/, "")
        .replace(/额度（([^）]+)）/, " $1")
        .trim();
      const val = formatMeterDisplayAmount(meter).text;
      const unit = String(meter.unit || "").trim().toUpperCase();
      if (!shortLabel || shortLabel.toUpperCase() === unit) {
        return val;
      }
      return `${shortLabel} ${val}`;
    })
    .join(" · ");
}

function primaryDisplayAmount(provider: QuotaProvider) {
  return formatMeterDisplayAmount(primaryMeter(provider), provider.defaultUnit || "USD");
}

function primaryMeterLabel(provider: QuotaProvider): string {
  const meter = primaryMeter(provider);
  const label = (meter?.label || "").trim();
  const unit = String(meter?.unit || provider.defaultUnit || "").trim().toUpperCase();
  if (label && unit && label.toUpperCase() === `${unit} 可用余额`) {
    return "可用余额";
  }
  if (label) {
    return label;
  }
  return provider.status === "pending" ? "待查询额度" : "可用额度";
}

function primaryUnit(provider: QuotaProvider): string {
  return String(primaryMeter(provider)?.unit || provider.defaultUnit || "USD").trim();
}

function showSpendBadge(meter: QuotaMeter | null): boolean {
  if (!isUsedOnlyMeter(meter)) {
    return false;
  }
  const label = String(meter?.label || "");
  return !label.includes("已用") && !label.includes("消费");
}

function meterBarClass(provider: QuotaProvider, meter: QuotaMeter | null): string {
  const sev = meterAlertSeverity(meter, provider.alerts);
  if (sev === "critical") return "bar-critical";
  if (sev === "warning") return "bar-warning";
  return "bar-normal";
}

function meterPercentToneClass(provider: QuotaProvider, meter: QuotaMeter | null): string {
  const sev = meterAlertSeverity(meter, provider.alerts);
  if (sev === "critical") return "tone-error";
  if (sev === "warning") return "tone-warn";
  return "";
}

function clampPercent(value: number | null): number {
  if (value === null || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

function topAlert(provider: QuotaProvider): ProviderAlertEvaluation | null {
  if (!Array.isArray(provider.alerts) || !provider.alerts.length) {
    return null;
  }
  const unsnoozed = provider.alerts.filter((item) => !item.snoozedUntil);
  const pool = unsnoozed.length ? unsnoozed : provider.alerts;
  return pool.find((item) => item.severity === "critical") || pool[0] || null;
}

function alertAccentClass(provider: QuotaProvider): string {
  const sev = providerAlertSeverity(provider);
  if (sev === "critical") return "alert-critical";
  if (sev === "warning") return "alert-warning";
  return "";
}

function compactDotClass(provider: QuotaProvider): string {
  const sev = providerAlertSeverity(provider);
  if (sev === "critical") return "dot-critical";
  if (sev === "warning") return "dot-warning";
  const tone = providerStatus(provider).tone;
  if (tone === "ok") return "dot-ok";
  if (tone === "error") return "dot-critical";
  if (tone === "warn") return "dot-warning";
  return "dot-idle";
}

function resetTitle(resetAt: string | null | undefined): string {
  if (!resetAt) return "";
  return `下次重置 ${formatDateTime(resetAt)}`;
}

function shortCountdown(resetAt: string | null | undefined): string {
  const text = formatResetCountdown(resetAt, nowMs.value);
  if (!text) return "";
  return text.replace(/后重置$/, "").replace(/\s+/g, "");
}

function trendSummaryText(provider: QuotaProvider): string {
  const trend = provider.usageTrend;
  if (!trend) {
    return "";
  }
  const parts: string[] = [];
  if (trend.delta24h !== null && Number.isFinite(trend.delta24h)) {
    const deltaText = formatUsageDelta(trend.delta24h, trend.unit);
    if (deltaText) {
      parts.push(`今日 ${deltaText}`);
    }
  } else if (
    trend.dailyBurnRate !== null &&
    Number.isFinite(trend.dailyBurnRate) &&
    trend.dailyBurnRate > 0
  ) {
    const rateText = formatUsageDelta(trend.dailyBurnRate, trend.unit);
    if (rateText) {
      parts.push(`日均 ${rateText}`);
    }
  }

  if (trend.estimatedRunwayDays !== null && Number.isFinite(trend.estimatedRunwayDays)) {
    const runwayText = formatRunwayDays(trend.estimatedRunwayDays);
    if (runwayText) {
      parts.push(runwayText);
    }
  }

  return parts.join(" · ");
}

function trendTooltip(provider: QuotaProvider): string {
  const trend = provider.usageTrend;
  if (!trend) {
    return "";
  }
  const parts: string[] = [];
  if (trend.delta24h !== null && Number.isFinite(trend.delta24h)) {
    parts.push(`近 24 小时：${formatUsageDelta(trend.delta24h, trend.unit)}`);
  }
  if (trend.delta7d !== null && Number.isFinite(trend.delta7d)) {
    parts.push(`近 7 天：${formatUsageDelta(trend.delta7d, trend.unit)}`);
  }
  if (trend.dailyBurnRate !== null && Number.isFinite(trend.dailyBurnRate) && trend.dailyBurnRate > 0) {
    parts.push(`日均消耗：${formatQuotaValue(trend.dailyBurnRate)} ${trend.unit}/天`);
  }
  if (trend.estimatedRunwayDays !== null && Number.isFinite(trend.estimatedRunwayDays)) {
    parts.push(formatRunwayDays(trend.estimatedRunwayDays));
  }
  return parts.join(" | ");
}

function compactRowTooltip(provider: QuotaProvider): string {
  const meter = primaryMeter(provider);
  const parts = [provider.name];
  if (meter?.label) {
    parts.push(`${meter.label}: ${formatMeterDisplayAmount(meter).text}`);
  }
  const alert = topAlert(provider);
  if (alert?.message) {
    parts.push(`告警: ${alert.message}`);
  }
  const trend = trendSummaryText(provider);
  if (trend) {
    parts.push(trend);
  }
  if (meter?.resetAt) {
    parts.push(resetTitle(meter.resetAt));
  }
  parts.push("点击在主面板查看");
  return parts.join("\n");
}

function updateListOverflowState() {
  const el = listRef.value;
  if (!el) {
    listHasTopOverflow.value = false;
    listHasBottomOverflow.value = false;
    return;
  }
  listHasTopOverflow.value = el.scrollTop > 4;
  listHasBottomOverflow.value = el.scrollHeight - el.clientHeight - el.scrollTop > 4;
}

function measureBoxMetrics(element: HTMLElement) {
  const style = window.getComputedStyle(element);
  const gap = Number.parseFloat(style.rowGap || style.gap) || 0;
  const padding =
    (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
  const border =
    (Number.parseFloat(style.borderTopWidth) || 0) +
    (Number.parseFloat(style.borderBottomWidth) || 0);
  return { gap, padding, border };
}

function measureNaturalStackHeight(element: HTMLElement): number {
  const children = Array.from(element.children).filter((child): child is HTMLElement => {
    if (!(child instanceof HTMLElement)) return false;
    const style = window.getComputedStyle(child);
    return style.display !== "none" && style.position !== "absolute" && style.position !== "fixed";
  });
  const { gap, padding, border } = measureBoxMetrics(element);
  const childHeight = children.reduce(
    (total, child) => total + child.getBoundingClientRect().height,
    0
  );
  return border + padding + childHeight + gap * Math.max(0, children.length - 1);
}

function measureFloatingContentHeight(): number | null {
  const shell = shellRef.value;
  if (!shell) {
    return null;
  }

  const flowChildren = Array.from(shell.children).filter((child): child is HTMLElement => {
    if (!(child instanceof HTMLElement)) return false;
    const style = window.getComputedStyle(child);
    return style.display !== "none" && style.position !== "absolute" && style.position !== "fixed";
  });

  const { gap, padding, border } = measureBoxMetrics(shell);
  const contentHeight = flowChildren.reduce((total, child) => {
    const isFlexibleStack =
      child.classList.contains("floating-list") || child.classList.contains("floating-empty");
    return total + (isFlexibleStack ? measureNaturalStackHeight(child) : child.getBoundingClientRect().height);
  }, 0);

  let measured = Math.ceil(border + padding + contentHeight + gap * Math.max(0, flowChildren.length - 1));

  if (settingsOpen.value && popoverRef.value) {
    const popoverHeight = Math.ceil(popoverRef.value.offsetTop + popoverRef.value.scrollHeight + 12);
    measured = Math.max(measured, popoverHeight);
  }

  return measured;
}

function scheduleLayoutReport(force = false) {
  if (layoutFrame) {
    window.cancelAnimationFrame(layoutFrame);
  }
  layoutFrame = window.requestAnimationFrame(() => {
    layoutFrame = 0;
    updateListOverflowState();
    const contentHeight = measureFloatingContentHeight();
    if (!contentHeight || contentHeight <= 0) {
      return;
    }
    if (
      !force &&
      Math.abs(contentHeight - lastReportedHeight) < 2 &&
      lastReportedDensity === prefs.value.density
    ) {
      return;
    }
    lastReportedHeight = contentHeight;
    lastReportedDensity = prefs.value.density;
    const screenInfo = window.screen as (Screen & { availTop?: number }) | undefined;
    floatingBridge.reportFloatingLayout({
      contentHeight,
      availableHeight: Number(screenInfo?.availHeight) || undefined,
      availableTop: Number.isFinite(Number(screenInfo?.availTop)) ? Number(screenInfo?.availTop) : undefined,
      density: prefs.value.density
    });
  });
}

function handleDocumentPointerDown(event: PointerEvent) {
  if (!settingsOpen.value) {
    return;
  }
  const target = event.target as Node | null;
  if (
    target &&
    (popoverRef.value?.contains(target) || settingsButtonRef.value?.contains(target))
  ) {
    return;
  }
  settingsOpen.value = false;
  void nextTick(() => scheduleLayoutReport(true));
}

function handleDocumentKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && settingsOpen.value) {
    event.preventDefault();
    settingsOpen.value = false;
    settingsButtonRef.value?.focus();
    void nextTick(() => scheduleLayoutReport(true));
  }
}

watch(
  [
    () => displayedProviders.value.length,
    loading,
    errorMessage,
    settingsOpen,
    () => prefs.value.density
  ],
  () => {
    void nextTick(() => scheduleLayoutReport(true));
  }
);

watch(listRef, (nextEl, prevEl) => {
  if (resizeObserver && prevEl) {
    resizeObserver.unobserve(prevEl);
  }
  if (resizeObserver && nextEl) {
    resizeObserver.observe(nextEl);
  }
  void nextTick(() => {
    updateListOverflowState();
    scheduleLayoutReport(true);
  });
});

onMounted(async () => {
  stopGlassPointer = useGlassPointer();
  window.__quotaSyncProviders = syncProviders;

  unsubscribePrefs = floatingBridge.onFloatingPrefsUpdated((nextPrefs) => {
    applyPrefs(nextPrefs);
  });
  unsubscribeSync = floatingBridge.onFloatingSyncRequested(() => {
    void syncProviders();
  });

  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => {
      scheduleLayoutReport(false);
    });
    if (shellRef.value) {
      resizeObserver.observe(shellRef.value);
    }
    if (listRef.value) {
      resizeObserver.observe(listRef.value);
    }
  }

  document.addEventListener("pointerdown", handleDocumentPointerDown);
  document.addEventListener("keydown", handleDocumentKeyDown);

  loading.value = true;
  let initialLoadFailed = false;
  try {
    await applyProviders(await bridge.listProviders());
    errorMessage.value = "";
  } catch (error) {
    initialLoadFailed = true;
    setError(error, "加载站点失败");
  } finally {
    loading.value = false;
  }

  await nextTick();
  scheduleLayoutReport(true);

  if (!initialLoadFailed) {
    void loadDueBackground();
  }

  refreshTimer = window.setInterval(() => {
    void loadDueBackground();
  }, 60 * 1000);

  resetTickTimer = window.setInterval(() => {
    nowMs.value = Date.now();
    checkResetBoundaries();
  }, 30 * 1000);
});

onBeforeUnmount(() => {
  stopGlassPointer?.();
  unsubscribePrefs?.();
  unsubscribeSync?.();
  resizeObserver?.disconnect();
  document.removeEventListener("pointerdown", handleDocumentPointerDown);
  document.removeEventListener("keydown", handleDocumentKeyDown);

  if (window.__quotaSyncProviders === syncProviders) {
    delete window.__quotaSyncProviders;
  }
  window.clearInterval(refreshTimer);
  window.clearInterval(resetTickTimer);
  if (layoutFrame) {
    window.cancelAnimationFrame(layoutFrame);
  }
  if (opacityPersistTimer) {
    window.clearTimeout(opacityPersistTimer);
  }
});
</script>

<template>
  <main
    ref="shellRef"
    class="floating-shell glass-surface"
    :class="{
      'is-settings-open': settingsOpen
    }"
    :data-density="prefs.density"
    :style="shellStyle"
    data-glass-reactive
  >
    <header class="floating-header">
      <div class="floating-title" :title="headerStatusTooltip">
        <span class="floating-status-label">{{ headerStatusText }}</span>
        <button
          v-if="totalAlertCount > 0 || prefs.onlyAlerts"
          class="floating-alert-pill no-drag"
          :class="[
            highestAlertState === 'critical' ? 'pill-critical' : 'pill-warning',
            { 'is-active': prefs.onlyAlerts }
          ]"
          type="button"
          :aria-pressed="prefs.onlyAlerts"
          :title="
            prefs.onlyAlerts
              ? '正在仅显示告警站点，点击恢复全部'
              : `存在 ${totalAlertCount} 条告警，点击仅看告警站点`
          "
          @click="toggleOnlyAlerts"
        >
          <Bell :size="11" />
          <span>{{ totalAlertCount }}</span>
        </button>
      </div>

      <div class="floating-actions no-drag">
        <button
          class="icon-button floating-icon-btn no-drag"
          :class="{ 'is-active': prefs.alwaysOnTop }"
          type="button"
          :aria-pressed="prefs.alwaysOnTop"
          :title="prefs.alwaysOnTop ? '已置顶（点击取消置顶）' : '未置顶（点击开启置顶）'"
          :aria-label="prefs.alwaysOnTop ? '取消置顶' : '开启置顶'"
          @click="toggleAlwaysOnTop"
        >
          <Pin v-if="prefs.alwaysOnTop" :size="14" />
          <PinOff v-else :size="14" />
        </button>
        <button
          class="icon-button floating-icon-btn no-drag"
          type="button"
          :title="densityButtonTitle"
          :aria-label="densityButtonTitle"
          @click="toggleDensity"
        >
          <Minimize2 v-if="prefs.density === 'expanded'" :size="14" />
          <Maximize2 v-else :size="14" />
        </button>
        <button
          class="icon-button floating-icon-btn no-drag"
          type="button"
          title="打开主面板"
          aria-label="打开主面板"
          @click="openMainPanel"
        >
          <ExternalLink :size="14" />
        </button>
        <button
          ref="settingsButtonRef"
          class="icon-button floating-icon-btn no-drag"
          :class="{ 'is-active': settingsOpen }"
          type="button"
          :aria-expanded="settingsOpen"
          title="浮窗设置"
          aria-label="浮窗设置"
          @click="toggleSettingsPopover"
        >
          <SlidersHorizontal :size="14" />
        </button>
        <button
          class="icon-button floating-icon-btn no-drag"
          type="button"
          title="刷新全部站点"
          aria-label="刷新全部站点"
          :disabled="loading || isHeaderRefreshing"
          @click="refreshAll"
        >
          <RefreshCw :size="14" :class="{ spinning: isHeaderRefreshing }" />
        </button>
        <button
          class="icon-button floating-icon-btn danger no-drag"
          type="button"
          title="关闭浮窗"
          aria-label="关闭浮窗"
          @click="closeWindow"
        >
          <X :size="14" />
        </button>
      </div>
    </header>

    <section
      v-if="settingsOpen"
      ref="popoverRef"
      class="floating-settings-popover no-drag"
      role="dialog"
      aria-label="浮窗设置"
    >
      <div class="floating-setting-group">
        <div class="floating-setting-row">
          <label class="floating-setting-label" for="floating-opacity-range">窗口透明度</label>
          <strong class="floating-setting-value">{{ opacityPercent }}%</strong>
        </div>
        <input
          id="floating-opacity-range"
          class="floating-range no-drag"
          type="range"
          min="55"
          max="100"
          step="1"
          :value="opacityPercent"
          aria-label="窗口透明度"
          @input="handleOpacityInput"
          @change="handleOpacityCommit"
        />
      </div>

      <div class="floating-setting-toggles">
        <label class="floating-switch-row no-drag">
          <span>告警置顶</span>
          <input
            type="checkbox"
            class="floating-checkbox no-drag"
            :checked="prefs.sortAlertsFirst"
            @change="updatePrefs({ sortAlertsFirst: !prefs.sortAlertsFirst })"
          />
        </label>
      </div>

      <div class="floating-setting-group">
        <span class="floating-setting-label">移至角落</span>
        <div class="floating-dock-grid no-drag" role="group" aria-label="移至角落">
          <button
            v-for="option in DOCK_OPTIONS"
            :key="option.value"
            type="button"
            class="floating-dock-btn no-drag"
            @click="dockTo(option.value)"
          >
            {{ option.label }}
          </button>
        </div>
      </div>
    </section>

    <p v-if="errorMessage" class="floating-notice no-drag" role="alert">
        <AlertTriangle :size="14" />
        <span>{{ errorMessage }}</span>
      </p>

      <section v-if="loading" class="floating-empty no-drag">
        <Loader2 :size="20" class="spinning" />
        <span>加载中</span>
      </section>

      <section v-else-if="!providers.length" class="floating-empty no-drag">
        <WalletCards :size="22" />
        <span>暂无浮窗站点</span>
        <button class="floating-empty-action no-drag" type="button" @click="openMainPanel">
          前往主面板配置
        </button>
      </section>

      <section v-else-if="!displayedProviders.length && prefs.onlyAlerts" class="floating-empty no-drag">
        <CheckCircle2 :size="20" class="tone-ok" />
        <span>当前无告警站点</span>
        <button class="floating-empty-action no-drag" type="button" @click="clearOnlyAlerts">
          显示全部站点
        </button>
      </section>

      <section
        v-else-if="isCompact"
        ref="listRef"
        class="floating-list floating-list-compact no-drag"
        :class="{
          'has-overflow-top': listHasTopOverflow,
          'has-overflow-bottom': listHasBottomOverflow
        }"
        @scroll="updateListOverflowState"
      >
        <article
          v-for="provider in displayedProviders"
          :key="provider.id"
          class="floating-compact-row glass-surface no-drag"
          :class="[alertAccentClass(provider), { 'is-unavailable': provider.status === 'unavailable' }]"
          :title="compactRowTooltip(provider)"
          data-glass-reactive
        >
          <span class="compact-dot" :class="compactDotClass(provider)" aria-hidden="true"></span>
          <button
            type="button"
            class="floating-compact-name no-drag"
            :title="compactRowTooltip(provider)"
            @click="openProviderInMain(provider)"
          >
            {{ provider.name }}
          </button>
          <div class="floating-compact-value">
            <span v-if="isUsedOnlyMeter(primaryMeter(provider))" class="compact-used-prefix">已用</span>
            <strong :class="{ 'tone-error': isNegativeBalanceMeter(primaryMeter(provider)) }">
              <span v-if="primaryDisplayAmount(provider).sign">{{ primaryDisplayAmount(provider).sign }}</span><span v-if="primaryDisplayAmount(provider).prefix" class="amount-prefix">{{ primaryDisplayAmount(provider).prefix }}</span><span>{{ primaryDisplayAmount(provider).number }}</span><span v-if="primaryDisplayAmount(provider).suffix" :class="primaryDisplayAmount(provider).isPercent ? 'amount-percent' : 'compact-unit'">{{ primaryDisplayAmount(provider).suffix }}</span>
            </strong>
          </div>
          <div
            v-if="quotaRemainingPercent(provider) !== null || primaryMeter(provider)?.resetAt"
            class="floating-compact-metric"
          >
            <div
              v-if="quotaRemainingPercent(provider) !== null"
              class="floating-mini-track"
              :title="`剩余 ${quotaRemainingPercent(provider)?.toFixed(1)}%`"
            >
              <span
                :class="meterBarClass(provider, primaryMeter(provider))"
                :style="{ width: `${clampPercent(quotaRemainingPercent(provider))}%` }"
              ></span>
            </div>
            <span
              v-if="
                quotaRemainingPercent(provider) !== null && !isPercentUnit(primaryUnit(provider))
              "
              class="floating-compact-pct"
              :class="meterPercentToneClass(provider, primaryMeter(provider))"
            >
              {{ Math.round(quotaRemainingPercent(provider)!) }}%
            </span>
            <span
              v-else-if="primaryMeter(provider)?.resetAt"
              class="floating-compact-countdown"
              :title="resetTitle(primaryMeter(provider)?.resetAt)"
            >
              {{ shortCountdown(primaryMeter(provider)?.resetAt) }}
            </span>
          </div>
          <button
            class="floating-mini-refresh no-drag"
            type="button"
            :title="
              provider.officialPresetAvailable && provider.relayPresetAvailable
                ? `刷新 ${provider.name}`
                : '当前站点不可用'
            "
            :aria-label="`刷新 ${provider.name}`"
            :disabled="
              isRefreshingProvider(provider.id) ||
              refreshing ||
              !provider.officialPresetAvailable ||
              !provider.relayPresetAvailable
            "
            @click.stop="refreshSingleProvider(provider)"
          >
            <RefreshCw :size="11" :class="{ spinning: isRefreshingProvider(provider.id) }" />
          </button>
        </article>
      </section>

      <section
        v-else
        ref="listRef"
        class="floating-list no-drag"
        :class="{
          'has-overflow-top': listHasTopOverflow,
          'has-overflow-bottom': listHasBottomOverflow
        }"
        @scroll="updateListOverflowState"
      >
        <article
          v-for="provider in displayedProviders"
          :key="provider.id"
          class="floating-item glass-surface no-drag"
          :class="[alertAccentClass(provider), { 'is-unavailable': provider.status === 'unavailable' }]"
          data-glass-reactive
        >
          <div class="floating-name-row">
            <div class="floating-name-left">
              <span
                class="status-dot"
                :class="compactDotClass(provider)"
                :title="providerStatus(provider).text"
                aria-hidden="true"
              ></span>
              <button
                type="button"
                class="floating-provider-link no-drag"
                :title="`${provider.name}（点击在主面板查看）`"
                @click="openProviderInMain(provider)"
              >
                {{ provider.name }}
              </button>
            </div>
            <div class="floating-item-controls">
              <span
                v-if="providerStatus(provider).tone !== 'ok'"
                class="dot-status"
                :class="`tone-${providerStatus(provider).tone}`"
              >
                <AlertTriangle v-if="providerStatus(provider).tone === 'error'" :size="11" />
                <Clock3 v-else :size="11" />
                {{ providerStatus(provider).text }}
              </span>
              <button
                class="floating-mini-refresh no-drag"
                type="button"
                :title="
                  provider.officialPresetAvailable && provider.relayPresetAvailable
                    ? `刷新 ${provider.name}`
                    : '当前站点不可用'
                "
                :aria-label="`刷新 ${provider.name}`"
                :disabled="
                  isRefreshingProvider(provider.id) ||
                  refreshing ||
                  !provider.officialPresetAvailable ||
                  !provider.relayPresetAvailable
                "
                @click.stop="refreshSingleProvider(provider)"
              >
                <RefreshCw :size="12" :class="{ spinning: isRefreshingProvider(provider.id) }" />
              </button>
            </div>
          </div>

          <div class="floating-balance-row">
            <div class="floating-meter-label-wrap">
              <span class="floating-meter-label" :title="primaryMeterLabel(provider)">
                {{ primaryMeterLabel(provider) }}
              </span>
              <span v-if="showSpendBadge(primaryMeter(provider))" class="floating-spend-badge">
                已用
              </span>
            </div>
            <div class="floating-balance">
              <strong :class="{ 'tone-error': isNegativeBalanceMeter(primaryMeter(provider)) }">
                <span v-if="primaryDisplayAmount(provider).sign">{{ primaryDisplayAmount(provider).sign }}</span><span v-if="primaryDisplayAmount(provider).prefix" class="amount-prefix">{{ primaryDisplayAmount(provider).prefix }}</span><span>{{ primaryDisplayAmount(provider).number }}</span><span v-if="primaryDisplayAmount(provider).suffix" :class="primaryDisplayAmount(provider).isPercent ? 'amount-percent' : 'amount-suffix'">{{ primaryDisplayAmount(provider).suffix }}</span>
              </strong>
            </div>
          </div>

          <div
            v-if="quotaRemainingPercent(provider) !== null"
            class="quota-progress floating-quota-progress"
            aria-label="额度剩余进度"
          >
            <div class="quota-progress-text">
              <span>{{ formatMeterUsage(primaryMeter(provider)) }}</span>
              <strong :class="meterPercentToneClass(provider, primaryMeter(provider))">
                剩余 {{ quotaRemainingPercent(provider)?.toFixed(1) }}%
              </strong>
            </div>
            <div class="quota-progress-track">
              <span
                :class="meterBarClass(provider, primaryMeter(provider))"
                :style="{ width: `${clampPercent(quotaRemainingPercent(provider))}%` }"
              ></span>
            </div>
            <div v-if="primaryMeter(provider)?.resetAt" class="quota-reset-row">
              <span
                class="quota-reset-text floating-reset-inline"
                :title="resetTitle(primaryMeter(provider)?.resetAt)"
              >
                <Clock3 :size="10" />
                {{ formatResetCountdown(primaryMeter(provider)?.resetAt, nowMs) }}
              </span>
            </div>
          </div>

          <div
            v-else-if="primaryMeter(provider)?.resetAt"
            class="quota-reset-row floating-standalone-reset"
          >
            <span
              class="quota-reset-text floating-reset-inline"
              :title="resetTitle(primaryMeter(provider)?.resetAt)"
            >
              <Clock3 :size="10" />
              {{ formatResetCountdown(primaryMeter(provider)?.resetAt, nowMs) }}
            </span>
          </div>

          <div v-if="additionalMeters(provider).length" class="floating-meter-disclosure">
            <button
              type="button"
              class="floating-meter-toggle no-drag"
              :aria-expanded="isExtraMetersExpanded(provider.id)"
              @click="toggleExtraMeters(provider.id)"
            >
              <span class="floating-meter-toggle-copy">
                <strong>+{{ additionalMeters(provider).length }} 项额度</strong>
                <span v-if="!isExtraMetersExpanded(provider.id) && additionalMetersPreview(provider)">
                  · {{ additionalMetersPreview(provider) }}
                </span>
              </span>
              <ChevronUp v-if="isExtraMetersExpanded(provider.id)" :size="11" />
              <ChevronDown v-else :size="11" />
            </button>

            <div v-if="isExtraMetersExpanded(provider.id)" class="floating-meter-list">
              <div
                v-for="meter in visibleAdditionalMeters(provider)"
                :key="meter.id"
                class="floating-meter"
              >
                <span :title="meter.label">{{ meter.label }}</span>
                <strong :class="{ 'tone-error': isNegativeBalanceMeter(meter) }">
                  <template v-if="isUsedOnlyMeter(meter) && !meter.label.includes('已用')">已用 </template>
                  {{ formatMeterDisplayAmount(meter).text }}
                </strong>
                <div v-if="meterRemainingPercent(meter) !== null" class="quota-progress-track">
                  <span
                    :class="meterBarClass(provider, meter)"
                    :style="{ width: `${clampPercent(meterRemainingPercent(meter))}%` }"
                  ></span>
                </div>
                <div
                  v-if="meterRemainingPercent(meter) !== null || meter.resetAt"
                  class="floating-meter-subrow"
                >
                  <span v-if="formatMeterUsage(meter)">{{ formatMeterUsage(meter) }}</span>
                  <span class="floating-meter-subright">
                    <span
                      v-if="meterRemainingPercent(meter) !== null && !isPercentUnit(meter.unit)"
                      :class="meterPercentToneClass(provider, meter)"
                    >
                      剩余 {{ meterRemainingPercent(meter)?.toFixed(1) }}%
                    </span>
                    <span
                      v-if="meter.resetAt"
                      class="floating-reset-chip"
                      :title="resetTitle(meter.resetAt)"
                    >
                      {{ formatResetCountdown(meter.resetAt, nowMs) }}
                    </span>
                  </span>
                </div>
              </div>
            </div>
          </div>

          <p
            v-if="topAlert(provider)"
            class="floating-alert-chip"
            :class="topAlert(provider)?.severity === 'critical' ? 'chip-critical' : 'chip-warning'"
          >
            <AlertTriangle :size="11" />
            <span>{{ topAlert(provider)?.message }}</span>
          </p>

          <div class="floating-card-footer">
            <span
              v-if="trendSummaryText(provider)"
              class="floating-trend-chip"
              :title="trendTooltip(provider)"
            >
              <TrendingDown :size="11" />
              <span>{{ trendSummaryText(provider) }}</span>
            </span>
            <small class="floating-updated">更新 {{ formatTime(provider.lastCheckedAt) }}</small>
          </div>

          <p
            v-if="provider.officialPresetUnavailableReason || provider.relayPresetUnavailableReason || provider.lastError"
            class="floating-error"
          >
            {{ provider.officialPresetUnavailableReason || provider.relayPresetUnavailableReason || provider.lastError }}
          </p>
        </article>
      </section>
  </main>
</template>
