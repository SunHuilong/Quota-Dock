<script setup lang="ts">
import {
  AlertTriangle,
  Bell,
  Clock3,
  Cloud,
  CloudOff,
  Loader2,
  MonitorUp,
  Plus,
  RefreshCw,
  Trash2,
  WalletCards,
  X
} from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { getQuotaBridge } from "../shared/bridge";
import { formatDateTime, formatDisplayAmount, formatTime, sumBalancesByUnit } from "../shared/format";
import { useGlassPointer } from "../shared/glass-pointer";
import type {
  FocusIntent,
  OfficialProviderPresetSummary,
  QuotaProvider,
  RelayProviderPresetSummary,
  SyncState
} from "../shared/types";
import AlertSettingsModal from "./components/AlertSettingsModal.vue";
import ProviderCard from "./components/ProviderCard.vue";
import ProviderEditor from "./components/ProviderEditor.vue";
import ThemeSwitcher from "./components/ThemeSwitcher.vue";

type FilterTab = "all" | "alerts" | "errors" | "api" | "plan" | "relay";

interface ProviderEditorHandle {
  openCreate(): void;
  edit(provider: QuotaProvider): void;
  closeIfEditing(providerId: string): void;
}

interface AlertSettingsHandle {
  open(): Promise<void>;
  close(): void;
}

const RESET_REFRESH_GRACE_MS = 15_000;

const bridge = getQuotaBridge();
const providers = ref<QuotaProvider[]>([]);
const officialPresets = ref<OfficialProviderPresetSummary[]>([]);
const relayPresets = ref<RelayProviderPresetSummary[]>([]);
const syncState = ref<SyncState | null>(null);
const loading = ref(true);
const deleting = ref(false);
const refreshingAll = ref(false);
const refreshingDue = ref(false);
const errorMessage = ref("");
const refreshingIds = ref<string[]>([]);
const updatingFloatingVisibilityIds = ref<string[]>([]);
const updatingSnoozeIds = ref<string[]>([]);
const pendingDeleteProvider = ref<QuotaProvider | null>(null);
const providerEditor = ref<ProviderEditorHandle | null>(null);
const alertSettingsModal = ref<AlertSettingsHandle | null>(null);
const isEditorOpen = ref(false);
const isAlertSettingsOpen = ref(false);
const activeFilter = ref<FilterTab>("all");
const subInputQuery = ref("");
const focusedProviderId = ref<string | null>(null);
const nowMs = ref(Date.now());
const isSingleColumn = ref(window.matchMedia("(max-width: 680px)").matches);
const cardHeights = reactive<Record<string, number>>({});
const columnAssignments = ref<Record<string, 0 | 1>>({});

const cardElements = new Map<string, HTMLElement>();
const resetRefreshedKeys = new Set<string>();
const singleColumnMedia = window.matchMedia("(max-width: 680px)");

let refreshTimer = 0;
let clockTimer = 0;
let focusHighlightTimer = 0;
let cardResizeObserver: ResizeObserver | null = null;
let stopGlassPointer: (() => void) | null = null;
let stopProvidersUpdated: (() => void) | null = null;
let stopFocusIntent: (() => void) | null = null;

const presetCategoryById = computed(() => {
  const map = new Map<string, "api" | "plan">();
  for (const preset of officialPresets.value) {
    map.set(preset.id, preset.category);
  }
  return map;
});

const providerCount = computed(() => providers.value.length);
const activeCount = computed(() => providers.value.filter((provider) => provider.status === "ok").length);
const alertedProviders = computed(() => providers.value.filter((provider) => provider.alertState !== "none"));
const alertCount = computed(() => alertedProviders.value.length);
const hasCriticalAlert = computed(() => alertedProviders.value.some((provider) => provider.alertState === "critical"));
const errorCount = computed(() => providers.value.filter((provider) => provider.status === "error").length);
const balanceTotals = computed(() => sumBalancesByUnit(providers.value));
const lastCheckedAt = computed(() => {
  const timestamps = providers.value
    .map((provider) => (provider.lastCheckedAt ? Date.parse(provider.lastCheckedAt) : NaN))
    .filter(Number.isFinite);
  return timestamps.length ? new Date(Math.max(...timestamps)).toISOString() : null;
});
const syncTone = computed(() => {
  if (syncState.value?.state === 0) {
    return "ok";
  }
  return syncState.value?.state === 1 ? "warn" : "idle";
});
const anyModalOpen = computed(
  () => isEditorOpen.value || isAlertSettingsOpen.value || Boolean(pendingDeleteProvider.value)
);

function providerCategory(provider: QuotaProvider): "api" | "plan" | "relay" {
  if (provider.mode === "relay") {
    return "relay";
  }
  if (provider.officialPresetId) {
    const known = presetCategoryById.value.get(provider.officialPresetId);
    if (known) {
      return known;
    }
    if (provider.officialPresetId.includes("plan") || provider.officialPresetId.includes("code")) {
      return "plan";
    }
  }
  return "api";
}

const apiCount = computed(() => providers.value.filter((p) => providerCategory(p) === "api").length);
const planCount = computed(() => providers.value.filter((p) => providerCategory(p) === "plan").length);
const relayCount = computed(() => providers.value.filter((p) => providerCategory(p) === "relay").length);

function matchesSearch(provider: QuotaProvider, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) {
    return true;
  }
  if (query === "!alert" || query === "!alerts") {
    return provider.alertState !== "none";
  }
  if (query === "!error" || query === "!errors") {
    return provider.status === "error";
  }
  const tokens = query.split(/\s+/).filter(Boolean);
  const meterText = (provider.snapshot?.meters || [])
    .map((meter) => `${meter.label} ${meter.unit}`)
    .join(" ");
  const haystack = [
    provider.name,
    provider.officialPresetName,
    provider.officialPresetId,
    provider.relayPresetName,
    provider.relayPresetId,
    provider.defaultUnit,
    provider.group,
    meterText
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

const filteredProviders = computed(() =>
  providers.value.filter((provider) => {
    if (activeFilter.value === "alerts" && provider.alertState === "none") {
      return false;
    }
    if (activeFilter.value === "errors" && provider.status !== "error") {
      return false;
    }
    if (activeFilter.value === "api" && providerCategory(provider) !== "api") {
      return false;
    }
    if (activeFilter.value === "plan" && providerCategory(provider) !== "plan") {
      return false;
    }
    if (activeFilter.value === "relay" && providerCategory(provider) !== "relay") {
      return false;
    }
    return matchesSearch(provider, subInputQuery.value);
  })
);

function estimateCardHeight(provider: QuotaProvider): number {
  let height = 112;
  if (provider.officialPresetUnavailableReason || provider.lastError) height += 30;
  const meters = provider.snapshot?.meters || [];
  if (meters.length > 0 && meters[0].remainingPercent !== null) height += 34;
  const hasMeta =
    Boolean(meters[0]?.resetAt) ||
    Boolean(provider.usageTrend && provider.usageTrend.sampleCount >= 2) ||
    provider.alertState !== "none";
  if (hasMeta) height += 24;
  if (meters.length > 1) height += 34;
  return height;
}

function recomputeColumnAssignments(list: QuotaProvider[]) {
  const next: Record<string, 0 | 1> = {};
  const heights = [0, 0];
  for (const item of list) {
    const col: 0 | 1 = heights[0] <= heights[1] ? 0 : 1;
    next[item.id] = col;
    heights[col] += (cardHeights[item.id] || estimateCardHeight(item)) + 9;
  }
  columnAssignments.value = next;
}

watch(
  () => filteredProviders.value.map((provider) => provider.id).join(","),
  () => {
    recomputeColumnAssignments(filteredProviders.value);
  },
  { immediate: true }
);

const leftColumnProviders = computed(() =>
  isSingleColumn.value
    ? filteredProviders.value
    : filteredProviders.value.filter((provider, index) => (columnAssignments.value[provider.id] ?? (index % 2)) === 0)
);

const rightColumnProviders = computed(() =>
  isSingleColumn.value
    ? []
    : filteredProviders.value.filter((provider, index) => (columnAssignments.value[provider.id] ?? (index % 2)) === 1)
);

function setError(error: unknown, fallback: string) {
  errorMessage.value = error instanceof Error ? error.message : fallback;
}

function registerSubInput() {
  if (anyModalOpen.value) {
    return;
  }
  const ok = bridge.setSubInput(
    ({ text }) => {
      subInputQuery.value = String(text || "");
    },
    "搜索站点、平台或单位（支持 !alert / !error）",
    false
  );
  if (ok && subInputQuery.value) {
    bridge.setSubInputValue(subInputQuery.value);
  }
}

watch(anyModalOpen, (modalOpen) => {
  if (modalOpen) {
    bridge.removeSubInput();
  } else {
    registerSubInput();
  }
});

function clearSubInputSearch() {
  subInputQuery.value = "";
  bridge.setSubInputValue("");
}

function openCreateModal() {
  errorMessage.value = "";
  providerEditor.value?.openCreate();
}

function openAlertSettings() {
  errorMessage.value = "";
  void alertSettingsModal.value?.open();
}

function editProvider(provider: QuotaProvider) {
  if (provider.mode === "official" && !provider.officialPresetAvailable) return;
  errorMessage.value = "";
  providerEditor.value?.edit(provider);
}

function requestDeleteProvider(provider: QuotaProvider) {
  pendingDeleteProvider.value = provider;
  errorMessage.value = "";
}

function closeDeleteDialog() {
  if (!deleting.value) {
    pendingDeleteProvider.value = null;
  }
}

function isRefreshing(id: string) {
  return refreshingIds.value.includes(id);
}

function setRefreshing(id: string, value: boolean) {
  refreshingIds.value = value
    ? [...new Set([...refreshingIds.value, id])]
    : refreshingIds.value.filter((item) => item !== id);
}

function isUpdatingFloatingVisibility(id: string) {
  return updatingFloatingVisibilityIds.value.includes(id);
}

function setUpdatingFloatingVisibility(id: string, value: boolean) {
  updatingFloatingVisibilityIds.value = value
    ? [...new Set([...updatingFloatingVisibilityIds.value, id])]
    : updatingFloatingVisibilityIds.value.filter((item) => item !== id);
}

function isUpdatingSnooze(id: string) {
  return updatingSnoozeIds.value.includes(id);
}

function setUpdatingSnooze(id: string, value: boolean) {
  updatingSnoozeIds.value = value
    ? [...new Set([...updatingSnoozeIds.value, id])]
    : updatingSnoozeIds.value.filter((item) => item !== id);
}

async function loadSyncState() {
  try {
    syncState.value = await bridge.getSyncState();
  } catch (error) {
    syncState.value = {
      state: null,
      label: error instanceof Error ? error.message : "同步状态获取失败"
    };
  }
}

async function loadProviders() {
  providers.value = await bridge.listProviders();
}

async function refreshDueSilently() {
  if (refreshingDue.value || refreshingAll.value || refreshingIds.value.length || deleting.value) {
    return;
  }

  refreshingDue.value = true;
  try {
    const refreshedProviders = await bridge.refreshDueProviders();
    if (!deleting.value) {
      providers.value = refreshedProviders;
      errorMessage.value = "";
    }
  } catch (error) {
    if (!deleting.value) {
      setError(error, "自动刷新失败");
    }
  } finally {
    refreshingDue.value = false;
  }
}

function normalizeIntentFilter(rawFilter: string | null | undefined): FilterTab | null {
  if (!rawFilter) {
    return null;
  }
  const normalized = rawFilter.trim().toLowerCase();
  if (normalized === "alerts" || normalized === "alert") return "alerts";
  if (normalized === "errors" || normalized === "error") return "errors";
  if (normalized === "api" || normalized === "plan" || normalized === "relay" || normalized === "all") {
    return normalized;
  }
  return null;
}

async function applyFocusIntent(intent: FocusIntent | null) {
  if (!intent) {
    return;
  }
  const nextFilter = normalizeIntentFilter(intent.filter);
  if (nextFilter) {
    activeFilter.value = nextFilter;
  }

  if (intent.providerId) {
    const target = providers.value.find((item) => item.id === intent.providerId);
    if (target) {
      if (!filteredProviders.value.some((item) => item.id === target.id)) {
        activeFilter.value = "all";
        if (subInputQuery.value) {
          clearSubInputSearch();
        }
      }
      focusedProviderId.value = target.id;
      window.clearTimeout(focusHighlightTimer);
      focusHighlightTimer = window.setTimeout(() => {
        if (focusedProviderId.value === target.id) {
          focusedProviderId.value = null;
        }
      }, 3200);
      await nextTick();
      const el = cardElements.get(target.id);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });

      if (intent.triggerRefresh && target.officialPresetAvailable && target.relayPresetAvailable) {
        void refreshProvider(target);
      }
    }
  }
}

async function bootstrap() {
  loading.value = true;
  errorMessage.value = "";
  try {
    const [, presets, relayPresetList, providerList] = await Promise.all([
      loadSyncState(),
      bridge.listOfficialProviderPresets(),
      bridge.listRelayProviderPresets(),
      bridge.listProviders()
    ]);
    officialPresets.value = presets;
    relayPresets.value = relayPresetList;
    providers.value = providerList;
    loading.value = false;

    const pendingIntent = bridge.consumeFocusIntent();
    if (pendingIntent) {
      void applyFocusIntent(pendingIntent);
    }
    await refreshDueSilently();
  } catch (error) {
    setError(error, "加载失败");
    loading.value = false;
  }
}

async function refreshProvider(provider: QuotaProvider) {
  if (!provider.officialPresetAvailable || !provider.relayPresetAvailable) return;
  setRefreshing(provider.id, true);
  errorMessage.value = "";
  try {
    const updated = await bridge.refreshProvider(provider.id);
    providers.value = providers.value.map((item) => (item.id === updated.id ? updated : item));
  } catch (error) {
    setError(error, "刷新失败");
  } finally {
    setRefreshing(provider.id, false);
  }
}

async function handleProviderSaved(savedProvider: QuotaProvider) {
  try {
    await loadProviders();
    await refreshProvider(
      providers.value.find((provider) => provider.id === savedProvider.id) || savedProvider
    );
  } catch (error) {
    setError(error, "保存后刷新失败");
  }
}

async function handleAlertSettingsSaved() {
  try {
    await loadProviders();
  } catch (error) {
    setError(error, "刷新告警状态失败");
  }
}

async function confirmDeleteProvider() {
  const provider = pendingDeleteProvider.value;
  if (!provider || deleting.value) {
    return;
  }

  deleting.value = true;
  errorMessage.value = "";
  try {
    await bridge.deleteProvider(provider.id);
    providers.value = providers.value.filter((item) => item.id !== provider.id);
    providerEditor.value?.closeIfEditing(provider.id);
    pendingDeleteProvider.value = null;
    try {
      await loadProviders();
    } catch (error) {
      const message = error instanceof Error ? error.message : "列表刷新失败";
      errorMessage.value = `删除成功，但列表刷新失败：${message}`;
    }
  } catch (error) {
    setError(error, "删除失败");
  } finally {
    deleting.value = false;
  }
}

async function refreshAll() {
  refreshingAll.value = true;
  errorMessage.value = "";
  try {
    providers.value = await bridge.refreshAll();
  } catch (error) {
    setError(error, "全部刷新失败");
  } finally {
    refreshingAll.value = false;
  }
}

async function openFloatingWindow() {
  errorMessage.value = "";
  try {
    await bridge.openFloatingWindow();
  } catch (error) {
    setError(error, "打开浮窗失败");
  }
}

async function toggleProviderFloatingVisibility(provider: QuotaProvider) {
  if (isUpdatingFloatingVisibility(provider.id)) {
    return;
  }

  const previousVisible = provider.showInFloatingWindow;
  const nextVisible = !previousVisible;
  setUpdatingFloatingVisibility(provider.id, true);
  errorMessage.value = "";
  providers.value = providers.value.map((item) =>
    item.id === provider.id ? { ...item, showInFloatingWindow: nextVisible } : item
  );

  try {
    const updated = await bridge.setProviderFloatingVisibility(provider.id, nextVisible);
    providers.value = providers.value.map((item) => (item.id === updated.id ? updated : item));
  } catch (error) {
    providers.value = providers.value.map((item) =>
      item.id === provider.id ? { ...item, showInFloatingWindow: previousVisible } : item
    );
    setError(error, "更新浮窗展示状态失败");
  } finally {
    setUpdatingFloatingVisibility(provider.id, false);
  }
}

async function snoozeProvider(provider: QuotaProvider) {
  if (isUpdatingSnooze(provider.id)) {
    return;
  }
  setUpdatingSnooze(provider.id, true);
  errorMessage.value = "";
  try {
    const updated = await bridge.snoozeProviderAlert(provider.id, 24);
    providers.value = providers.value.map((item) => (item.id === updated.id ? updated : item));
  } catch (error) {
    setError(error, "静音提醒失败");
  } finally {
    setUpdatingSnooze(provider.id, false);
  }
}

async function clearProviderSnooze(provider: QuotaProvider) {
  if (isUpdatingSnooze(provider.id)) {
    return;
  }
  setUpdatingSnooze(provider.id, true);
  errorMessage.value = "";
  try {
    const updated = await bridge.clearProviderAlertSnooze(provider.id);
    providers.value = providers.value.map((item) => (item.id === updated.id ? updated : item));
  } catch (error) {
    setError(error, "取消静音失败");
  } finally {
    setUpdatingSnooze(provider.id, false);
  }
}

function checkResetBoundaryRefreshes(currentMs: number) {
  if (refreshingAll.value || deleting.value) {
    return;
  }
  for (const provider of providers.value) {
    if (!provider.officialPresetAvailable || !provider.relayPresetAvailable || isRefreshing(provider.id)) {
      continue;
    }
    const lastCheckedMs = provider.lastCheckedAt ? Date.parse(provider.lastCheckedAt) : NaN;
    for (const meter of provider.snapshot?.meters || []) {
      if (!meter.resetAt) {
        continue;
      }
      const resetMs = Date.parse(meter.resetAt);
      if (!Number.isFinite(resetMs)) {
        continue;
      }
      const key = `${provider.id}::${meter.resetAt}`;
      if (
        currentMs >= resetMs + RESET_REFRESH_GRACE_MS &&
        (!Number.isFinite(lastCheckedMs) || lastCheckedMs < resetMs) &&
        !resetRefreshedKeys.has(key)
      ) {
        resetRefreshedKeys.add(key);
        void refreshProvider(provider);
        break;
      }
    }
  }
}

function resolveCardElement(refTarget: unknown): HTMLElement | null {
  if (refTarget instanceof HTMLElement) {
    return refTarget;
  }
  if (refTarget && typeof refTarget === "object") {
    const candidate = refTarget as { $el?: unknown; rootElement?: unknown };
    if (candidate.$el instanceof HTMLElement) {
      return candidate.$el;
    }
    if (candidate.rootElement instanceof HTMLElement) {
      return candidate.rootElement;
    }
  }
  return null;
}

function setProviderCardElement(providerId: string, refTarget: unknown) {
  const previous = cardElements.get(providerId);
  const next = resolveCardElement(refTarget);

  if (previous && previous !== next) {
    cardResizeObserver?.unobserve(previous);
    cardElements.delete(providerId);
  }
  if (next) {
    next.dataset.providerCardId = providerId;
    cardElements.set(providerId, next);
    cardResizeObserver?.observe(next);
    const height = next.getBoundingClientRect().height;
    if (height > 0) {
      cardHeights[providerId] = Math.ceil(height);
    }
  }
}

function handleSingleColumnChange(event: MediaQueryListEvent) {
  isSingleColumn.value = event.matches;
}

function handleKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && pendingDeleteProvider.value) {
    closeDeleteDialog();
  }
}

onMounted(() => {
  stopGlassPointer = useGlassPointer();
  singleColumnMedia.addEventListener("change", handleSingleColumnChange);
  document.addEventListener("keydown", handleKeyDown);

  cardResizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const id = (entry.target as HTMLElement).dataset.providerCardId;
      const height = entry.contentRect.height || entry.target.getBoundingClientRect().height;
      if (id && height > 0) {
        cardHeights[id] = Math.ceil(height);
      }
    }
  });
  for (const element of cardElements.values()) {
    cardResizeObserver.observe(element);
  }

  registerSubInput();
  stopProvidersUpdated = bridge.onProvidersUpdated(() => {
    if (!deleting.value) {
      void loadProviders();
    }
  });
  stopFocusIntent = bridge.onFocusIntent((intent) => {
    void applyFocusIntent(intent);
  });

  void bootstrap();
  refreshTimer = window.setInterval(() => {
    void refreshDueSilently();
  }, 60 * 1000);
  clockTimer = window.setInterval(() => {
    nowMs.value = Date.now();
    checkResetBoundaryRefreshes(nowMs.value);
  }, 30 * 1000);
});

onBeforeUnmount(() => {
  stopGlassPointer?.();
  stopProvidersUpdated?.();
  stopFocusIntent?.();
  singleColumnMedia.removeEventListener("change", handleSingleColumnChange);
  document.removeEventListener("keydown", handleKeyDown);
  cardResizeObserver?.disconnect();
  bridge.removeSubInput();
  window.clearInterval(refreshTimer);
  window.clearInterval(clockTimer);
  window.clearTimeout(focusHighlightTimer);
});
</script>

<template>
  <main class="app-shell">
    <header class="top-bar glass-surface" data-glass-reactive>
      <div
        class="top-summary"
        aria-label="总余额概览"
        :title="`可用 ${activeCount} / ${providerCount} · 最近刷新 ${formatDateTime(lastCheckedAt)}`"
      >
        <span class="top-summary-label">总余额</span>

        <div v-if="balanceTotals.length" class="top-balance-list">
          <template v-for="(item, index) in balanceTotals" :key="item.unit">
            <span v-if="index > 0" class="top-balance-sep" aria-hidden="true">·</span>
            <strong
              class="top-balance-figure"
              :class="{ 'is-negative': item.total < 0 }"
              :title="`${item.unit} ${item.total}`"
            >
              <span v-if="formatDisplayAmount(item.total, item.unit).sign">{{ formatDisplayAmount(item.total, item.unit).sign }}</span><span v-if="formatDisplayAmount(item.total, item.unit).prefix" class="amount-prefix">{{ formatDisplayAmount(item.total, item.unit).prefix }}</span><span>{{ formatDisplayAmount(item.total, item.unit).number }}</span><span v-if="formatDisplayAmount(item.total, item.unit).suffix" class="amount-suffix">{{ formatDisplayAmount(item.total, item.unit).suffix }}</span>
            </strong>
          </template>
        </div>
        <span v-else class="top-summary-empty">--</span>
      </div>

      <div class="header-actions">
        <div class="toolbar-group" aria-label="看板工具">
          <ThemeSwitcher />
          <button
            class="icon-button alert-settings-trigger"
            type="button"
            title="提醒与 uTools 集成设置"
            aria-label="提醒与 uTools 集成设置"
            @click="openAlertSettings"
          >
            <Bell :size="15" />
            <span
              v-if="alertCount > 0"
              class="alert-dot-indicator"
              :class="{ 'is-critical': hasCriticalAlert }"
              aria-hidden="true"
            ></span>
          </button>
          <button
            class="icon-button"
            type="button"
            title="打开桌面浮窗"
            aria-label="打开桌面浮窗"
            @click="openFloatingWindow"
          >
            <MonitorUp :size="15" />
          </button>
          <button
            class="icon-button"
            type="button"
            title="刷新全部站点"
            aria-label="刷新全部站点"
            :disabled="refreshingAll || !providerCount"
            @click="refreshAll"
          >
            <RefreshCw :size="15" :class="{ spinning: refreshingAll }" />
          </button>
        </div>
        <button class="button button-primary top-add-button" type="button" @click="openCreateModal">
          <Plus :size="15" />
          <span>添加</span>
        </button>
      </div>
    </header>

    <div v-if="!loading && providerCount > 0" class="filter-bar">
      <nav class="filter-segmented glass-surface" aria-label="站点筛选">
        <button
          class="filter-pill"
          :class="{ active: activeFilter === 'all' }"
          type="button"
          @click="activeFilter = 'all'"
        >
          <span>全部</span>
          <span class="filter-count">{{ providerCount }}</span>
        </button>
        <button
          v-if="alertCount > 0 || activeFilter === 'alerts'"
          class="filter-pill"
          :class="{
            active: activeFilter === 'alerts',
            'has-warning': alertCount > 0 && !hasCriticalAlert,
            'has-critical': hasCriticalAlert
          }"
          type="button"
          @click="activeFilter = 'alerts'"
        >
          <span v-if="alertCount > 0" class="filter-pill-dot" aria-hidden="true"></span>
          <span>告警</span>
          <span class="filter-count">{{ alertCount }}</span>
        </button>
        <button
          v-if="errorCount > 0 || activeFilter === 'errors'"
          class="filter-pill"
          :class="{ active: activeFilter === 'errors', 'has-critical': errorCount > 0 }"
          type="button"
          @click="activeFilter = 'errors'"
        >
          <span>异常</span>
          <span class="filter-count">{{ errorCount }}</span>
        </button>
        <button
          v-if="apiCount > 0 || activeFilter === 'api'"
          class="filter-pill"
          :class="{ active: activeFilter === 'api' }"
          type="button"
          @click="activeFilter = 'api'"
        >
          <span>按量</span>
          <span class="filter-count">{{ apiCount }}</span>
        </button>
        <button
          v-if="planCount > 0 || activeFilter === 'plan'"
          class="filter-pill"
          :class="{ active: activeFilter === 'plan' }"
          type="button"
          @click="activeFilter = 'plan'"
        >
          <span>套餐</span>
          <span class="filter-count">{{ planCount }}</span>
        </button>
        <button
          v-if="relayCount > 0 || activeFilter === 'relay'"
          class="filter-pill"
          :class="{ active: activeFilter === 'relay' }"
          type="button"
          @click="activeFilter = 'relay'"
        >
          <span>中转站</span>
          <span class="filter-count">{{ relayCount }}</span>
        </button>
      </nav>

      <div class="filter-bar-right">
        <span v-if="subInputQuery.trim()" class="filter-search-tag">
          <span>{{ subInputQuery.trim() }}</span>
          <button
            class="filter-search-clear"
            type="button"
            title="清除搜索"
            aria-label="清除搜索"
            @click="clearSubInputSearch"
          >
            <X :size="11" />
          </button>
        </span>

        <div
          class="header-meta-pill"
          :class="`tone-${syncTone}`"
          :title="`可用 ${activeCount}/${providerCount} · 同步：${syncState?.label || '检查中'} · 最近刷新：${formatDateTime(lastCheckedAt)}`"
        >
          <Cloud v-if="syncTone === 'ok'" :size="12" />
          <Clock3 v-else-if="syncTone === 'warn'" :size="12" />
          <CloudOff v-else :size="12" />
          <span>{{ syncState?.label || "同步中" }}</span>
          <span v-if="lastCheckedAt" class="meta-sep" aria-hidden="true">·</span>
          <span v-if="lastCheckedAt" class="meta-time">{{ formatTime(lastCheckedAt) }}</span>
        </div>
      </div>
    </div>

    <p v-if="errorMessage" class="notice notice-error glass-surface" role="alert">
      <AlertTriangle :size="16" />
      <span>{{ errorMessage }}</span>
    </p>

    <section class="provider-panel" aria-label="站点额度列表">
      <div v-if="loading" class="empty-state glass-surface" aria-live="polite">
        <Loader2 :size="22" class="spinning" />
        <span>正在加载配置</span>
      </div>
      <div v-else-if="!providers.length" class="empty-state glass-surface">
        <span class="empty-state-icon"><WalletCards :size="27" /></span>
        <strong>还没有站点</strong>
        <span>添加一个平台，开始集中查看余额和额度。</span>
        <button class="button button-primary" type="button" @click="openCreateModal">
          <Plus :size="16" />
          添加站点
        </button>
      </div>
      <div v-else-if="!filteredProviders.length" class="empty-state glass-surface">
        <span class="empty-state-icon"><WalletCards :size="24" /></span>
        <strong>没有符合条件的站点</strong>
        <span>切换筛选分类或清除搜索条件查看全部站点。</span>
        <button
          class="button button-ghost"
          type="button"
          @click="activeFilter = 'all'; clearSubInputSearch()"
        >
          查看全部站点
        </button>
      </div>
      <div v-else class="provider-list">
        <div class="provider-columns" :class="{ 'single-column': isSingleColumn }">
          <div class="provider-column">
            <ProviderCard
              v-for="provider in leftColumnProviders"
              :key="provider.id"
              :ref="(element) => setProviderCardElement(provider.id, element)"
              :provider="provider"
              :refreshing="isRefreshing(provider.id)"
              :updating-floating-visibility="isUpdatingFloatingVisibility(provider.id)"
              :updating-snooze="isUpdatingSnooze(provider.id)"
              :focused="focusedProviderId === provider.id"
              :now-ms="nowMs"
              @refresh="refreshProvider(provider)"
              @edit="editProvider(provider)"
              @delete="requestDeleteProvider(provider)"
              @toggle-floating="toggleProviderFloatingVisibility(provider)"
              @snooze="snoozeProvider(provider)"
              @clear-snooze="clearProviderSnooze(provider)"
            />
          </div>
          <div v-if="!isSingleColumn && rightColumnProviders.length" class="provider-column">
            <ProviderCard
              v-for="provider in rightColumnProviders"
              :key="provider.id"
              :ref="(element) => setProviderCardElement(provider.id, element)"
              :provider="provider"
              :refreshing="isRefreshing(provider.id)"
              :updating-floating-visibility="isUpdatingFloatingVisibility(provider.id)"
              :updating-snooze="isUpdatingSnooze(provider.id)"
              :focused="focusedProviderId === provider.id"
              :now-ms="nowMs"
              @refresh="refreshProvider(provider)"
              @edit="editProvider(provider)"
              @delete="requestDeleteProvider(provider)"
              @toggle-floating="toggleProviderFloatingVisibility(provider)"
              @snooze="snoozeProvider(provider)"
              @clear-snooze="clearProviderSnooze(provider)"
            />
          </div>
        </div>
      </div>
    </section>

    <ProviderEditor
      ref="providerEditor"
      :official-presets="officialPresets"
      :relay-presets="relayPresets"
      @saved="handleProviderSaved"
      @open-change="isEditorOpen = $event"
    />

    <AlertSettingsModal
      ref="alertSettingsModal"
      @saved="handleAlertSettingsSaved"
      @open-change="isAlertSettingsOpen = $event"
    />

    <teleport to="body">
      <Transition name="modal-fade">
        <div v-if="pendingDeleteProvider" class="modal-layer" @click.self="closeDeleteDialog">
          <section class="modal-card delete-modal glass-surface" role="dialog" aria-modal="true" aria-labelledby="delete-modal-title">
            <div class="delete-icon"><Trash2 :size="24" /></div>
            <h2 id="delete-modal-title">删除站点</h2>
            <p>确认删除「{{ pendingDeleteProvider.name }}」？配置和加密保存的 API Key 会一起删除。</p>
            <div class="modal-actions">
              <button class="button button-ghost" type="button" :disabled="deleting" @click="closeDeleteDialog">取消</button>
              <button class="button button-danger" type="button" :disabled="deleting" @click="confirmDeleteProvider">
                <Loader2 v-if="deleting" :size="16" class="spinning" />
                <Trash2 v-else :size="16" />
                删除
              </button>
            </div>
          </section>
        </div>
      </Transition>
    </teleport>
  </main>
</template>
