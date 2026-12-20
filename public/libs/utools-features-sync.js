"use strict";

const { decodeProviderDocument } = require("./provider-document.js");
const { getOfficialProviderPreset } = require("./official-provider-presets.js");
const { getRelayProviderPreset } = require("./relay-provider-presets.js");
const { createRefreshCache } = require("./refresh-cache.js");
const { DELETED_PROVIDER_PREFIX, PROVIDER_PREFIX } = require("./provider-store.js");
const { getPrimaryQuotaMeter, meterRemainingPercent } = require("./quota-core.js");
const { evaluateProviderAlerts, normalizeGlobalAlertSettings } = require("./quota-alerts.js");

function parseTimestampMs(value) {
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : -Infinity;
}

const DYNAMIC_FEATURE_PREFIX = "provider:";
const BACKGROUND_SCHEDULE_CODE = "quota-alert-poll";
const MAX_MAIN_PUSH_RESULTS = 6;
const QUICK_PEEK_PREFIX_REGEX = /^(?:余额|额度|quota|yd)\s*/i;

function sanitizeCmdName(rawName) {
  const cleaned = String(rawName || "")
    .replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60)
    .trim();

  if (!cleaned) {
    return "";
  }
  // Reject names consisting solely of non-alphanumeric/non-CJK symbols (e.g. emoji-only).
  if (!/[\p{L}\p{N}]/u.test(cleaned)) {
    return "";
  }
  return cleaned;
}

function buildProviderCmds(name) {
  const safeName = sanitizeCmdName(name);
  if (!safeName) {
    return [];
  }
  const candidates = [`${safeName} 余额`, `${safeName} quota`];
  if (safeName.length >= 2) {
    candidates.unshift(safeName);
  }
  return [...new Set(candidates.map((cmd) => cmd.slice(0, 80).trim()).filter(Boolean))];
}

function formatNumberCompact(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return "--";
  }
  const num = Number(value);
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
  }).format(num);
}

function formatRelativeAge(isoDate, nowMs) {
  if (!isoDate) {
    return "未查询";
  }
  const parsed = Date.parse(String(isoDate));
  if (!Number.isFinite(parsed)) {
    return "";
  }
  const diffMin = Math.max(0, Math.floor((nowMs - parsed) / 60000));
  if (diffMin < 1) {
    return "刚刚";
  }
  if (diffMin < 60) {
    return `${diffMin}分钟前`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return `${diffHours}小时前`;
  }
  return `${Math.floor(diffHours / 24)}天前`;
}

function formatProviderPushText(provider, nowMs) {
  const alertPrefix =
    provider.alertState === "critical"
      ? "🔴 "
      : provider.alertState === "warning"
        ? "⚠ "
        : "";
  const primary = provider.snapshot ? getPrimaryQuotaMeter(provider.snapshot) : null;
  let metricText = "";

  if (provider.status === "unavailable") {
    metricText = provider.mode === "relay" ? "需升级模板" : "预设已停用";
  } else if (provider.status === "unconfigured") {
    metricText = "未配置凭证";
  } else if (provider.status === "error") {
    metricText = "查询异常";
  } else if (!primary) {
    metricText = "待查询";
  } else {
    const pct =
      primary.remainingPercent !== undefined && primary.remainingPercent !== null
        ? primary.remainingPercent
        : meterRemainingPercent(primary);
    if (primary.unit === "%" && primary.remaining !== null) {
      metricText = `剩余 ${formatNumberCompact(primary.remaining)}%`;
    } else if (primary.remaining !== null) {
      metricText = `${formatNumberCompact(primary.remaining)} ${primary.unit}`;
      if (pct !== null) {
        metricText += ` (${formatNumberCompact(pct)}%)`;
      }
    } else if (primary.used !== null) {
      metricText = `已用 ${formatNumberCompact(primary.used)} ${primary.unit}`;
    } else {
      metricText = "--";
    }
  }

  const age = formatRelativeAge(provider.lastCheckedAt, nowMs);
  return `${alertPrefix}${provider.name}  ·  ${metricText}${age ? `  (${age})` : ""}`;
}

function isBackgroundScheduleSupported(utoolsApi) {
  return Boolean(
    utoolsApi &&
      typeof utoolsApi.requestSchedule === "function" &&
      typeof utoolsApi.getSchedules === "function" &&
      typeof utoolsApi.removeSchedule === "function"
  );
}

function createUtoolsFeaturesSync(options) {
  const settings = options || {};
  const utoolsApi = settings.utools;
  const floatingController = settings.floatingController;
  const setFocusIntent = typeof settings.setFocusIntent === "function" ? settings.setFocusIntent : () => {};
  const now = typeof settings.now === "function" ? settings.now : () => Date.now();
  const refreshCache =
    settings.refreshCache ||
    (settings.localStorage ? createRefreshCache({ localStorage: settings.localStorage, now }) : null);

  let cachedProviders = [];
  let cachedAlertSettings = normalizeGlobalAlertSettings(null);
  const lastPushTargets = new Map();

  function hydrateFromSyncDb() {
    if (!utoolsApi || !utoolsApi.db || typeof utoolsApi.db.allDocs !== "function") {
      return cachedProviders;
    }

    try {
      const rawDocs = utoolsApi.db.allDocs(PROVIDER_PREFIX) || [];
      const deletedDocs = utoolsApi.db.allDocs(DELETED_PROVIDER_PREFIX) || [];
      const deletedIds = new Set(
        deletedDocs
          .filter((doc) => doc && !doc._deleted)
          .map((doc) => String(doc._id || "").slice(DELETED_PROVIDER_PREFIX.length))
      );
      const cachedRuntimeMap = refreshCache ? refreshCache.readAll() : {};

      const settingsDoc =
        typeof utoolsApi.db.get === "function" ? utoolsApi.db.get("quota-settings/alerts") : null;
      if (settingsDoc && !settingsDoc._deleted) {
        cachedAlertSettings = normalizeGlobalAlertSettings(settingsDoc);
      }

      const hydrated = rawDocs
        .filter((doc) => {
          if (!doc || doc._deleted) {
            return false;
          }
          const id = String(doc._id || "").slice(PROVIDER_PREFIX.length);
          return Boolean(id) && !deletedIds.has(id);
        })
        .map((rawDoc) => {
          const id = String(rawDoc._id || "").slice(PROVIDER_PREFIX.length);
          const doc = decodeProviderDocument(rawDoc);
          const officialAvailable =
            doc.mode !== "official" || Boolean(getOfficialProviderPreset(doc.officialPresetId));
          const relayPreset =
            doc.mode === "relay" ? getRelayProviderPreset(doc.relayPresetId) : null;
          const relayAvailable = doc.mode !== "relay" || Boolean(relayPreset);
          const unavailable = !officialAvailable || !relayAvailable;
          const cachedRuntime = cachedRuntimeMap[id] || null;
          const useCached =
            cachedRuntime &&
            (!doc.lastCheckedAt ||
              parseTimestampMs(cachedRuntime.lastCheckedAt) >= parseTimestampMs(doc.lastCheckedAt));
          const snapshot = useCached ? cachedRuntime.snapshot : doc.snapshot;
          const lastCheckedAt = useCached ? cachedRuntime.lastCheckedAt : doc.lastCheckedAt;
          const lastError = useCached ? cachedRuntime.lastError : doc.lastError;
          const provider = {
            id,
            mode: doc.mode,
            name: doc.name,
            officialPresetId: doc.mode === "official" ? doc.officialPresetId : null,
            relayPresetId: doc.mode === "relay" ? doc.relayPresetId || null : null,
            relayPresetName: relayPreset ? relayPreset.name : null,
            snapshot,
            lastCheckedAt,
            lastError,
            sortOrder: doc.sortOrder,
            createdAt: doc.createdAt,
            alertConfig: doc.alertConfig,
            status: unavailable ? "unavailable" : lastError ? "error" : lastCheckedAt ? "ok" : "pending"
          };
          const evaluated = evaluateProviderAlerts(provider, {
            globalSettings: cachedAlertSettings,
            nowMs: now()
          });
          return {
            ...provider,
            alertState: evaluated.alertState,
            activeAlertCount: evaluated.activeAlertCount
          };
        })
        .sort((a, b) => {
          const orderA = a.sortOrder === null ? Infinity : a.sortOrder;
          const orderB = b.sortOrder === null ? Infinity : b.sortOrder;
          if (orderA !== orderB) {
            return orderA - orderB;
          }
          return String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
        });

      cachedProviders = hydrated;
    } catch {
      // Keep existing cache on read failure.
    }

    return cachedProviders;
  }

  function updateCache(providers, alertSettings) {
    if (Array.isArray(providers)) {
      cachedProviders = providers.map((p) => ({ ...p }));
    }
    if (alertSettings) {
      cachedAlertSettings = normalizeGlobalAlertSettings(alertSettings);
    }
  }

  function syncDynamicFeatures(providers, alertSettings) {
    if (
      !utoolsApi ||
      typeof utoolsApi.getFeatures !== "function" ||
      typeof utoolsApi.setFeature !== "function" ||
      typeof utoolsApi.removeFeature !== "function"
    ) {
      return { enabled: false, synced: 0, removed: 0 };
    }

    const normalizedSettings = normalizeGlobalAlertSettings(alertSettings || cachedAlertSettings);
    const existingDynamic = (utoolsApi.getFeatures() || []).filter(
      (feature) => feature && typeof feature.code === "string" && feature.code.startsWith(DYNAMIC_FEATURE_PREFIX)
    );

    if (!normalizedSettings.dynamicFeaturesEnabled) {
      let removed = 0;
      for (const feature of existingDynamic) {
        if (utoolsApi.removeFeature(feature.code)) {
          removed += 1;
        }
      }
      return { enabled: false, synced: 0, removed };
    }

    const desiredCodes = new Set();
    let synced = 0;

    for (const provider of Array.isArray(providers) ? providers : []) {
      if (!provider || !provider.id || provider.status === "unavailable") {
        continue;
      }
      const cmds = buildProviderCmds(provider.name);
      if (!cmds.length) {
        continue;
      }
      const code = `${DYNAMIC_FEATURE_PREFIX}${provider.id}`;
      desiredCodes.add(code);
      try {
        utoolsApi.setFeature({
          code,
          description: `速查「${provider.name}」余额与额度`,
          icon: "logo.png",
          mainPush: true,
          cmds
        });
        synced += 1;
      } catch {
        // Ignore single feature validation failure so other providers still sync.
      }
    }

    let removed = 0;
    for (const feature of existingDynamic) {
      if (!desiredCodes.has(feature.code)) {
        if (utoolsApi.removeFeature(feature.code)) {
          removed += 1;
        }
      }
    }

    return { enabled: true, synced, removed };
  }

  async function syncBackgroundSchedule(alertSettings) {
    if (!isBackgroundScheduleSupported(utoolsApi)) {
      return { supported: false, scheduled: false };
    }

    const normalized = normalizeGlobalAlertSettings(alertSettings || cachedAlertSettings);
    const schedules = utoolsApi.getSchedules() || [];
    const existing = schedules.find((item) => item && item.code === BACKGROUND_SCHEDULE_CODE);

    if (!normalized.backgroundScheduleEnabled) {
      if (existing) {
        try {
          utoolsApi.removeSchedule(BACKGROUND_SCHEDULE_CODE);
        } catch {
          // Ignore if already removed.
        }
      }
      return { supported: true, scheduled: false };
    }

    const desiredCron = normalized.backgroundScheduleCron;
    const currentCron =
      existing && existing.trigger && typeof existing.trigger === "object" ? existing.trigger.cron : "";

    if (existing && currentCron === desiredCron) {
      return { supported: true, scheduled: true };
    }

    if (existing) {
      try {
        utoolsApi.removeSchedule(BACKGROUND_SCHEDULE_CODE);
      } catch {
        // Continue to request updated schedule.
      }
    }

    await utoolsApi.requestSchedule({
      code: BACKGROUND_SCHEDULE_CODE,
      label: "Quota Dock 后台额度巡检",
      trigger: { cron: desiredCron }
    });
    const after = (utoolsApi.getSchedules() || []).some((item) => item && item.code === BACKGROUND_SCHEDULE_CODE);
    return { supported: true, scheduled: after };
  }

  function handleMainPush(action) {
    lastPushTargets.clear();
    const list = cachedProviders.length ? cachedProviders : hydrateFromSyncDb();
    const currentMs = now();
    const code = String((action && action.code) || "");
    const payloadText = typeof (action && action.payload) === "string" ? action.payload.trim() : "";

    let matched = [];

    if (code.startsWith(DYNAMIC_FEATURE_PREFIX)) {
      const targetId = code.slice(DYNAMIC_FEATURE_PREFIX.length);
      matched = list.filter((provider) => provider.id === targetId);
    } else {
      const keyword = payloadText.replace(QUICK_PEEK_PREFIX_REGEX, "").trim().toLowerCase();
      if (keyword) {
        matched = list.filter((provider) => {
          const haystack = [
            provider.name,
            provider.officialPresetName,
            provider.officialPresetId,
            provider.relayPresetName,
            provider.relayPresetId,
            provider.group
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          return haystack.includes(keyword);
        });
      } else {
        matched = [...list];
      }
    }

    const severityWeight = { critical: 0, warning: 1, none: 2 };
    matched.sort((a, b) => {
      const sa = severityWeight[a.alertState || "none"] ?? 2;
      const sb = severityWeight[b.alertState || "none"] ?? 2;
      return sa - sb;
    });

    const results = [];
    const maxProviders = matched.length > 0 ? MAX_MAIN_PUSH_RESULTS - 1 : 0;

    for (const provider of matched.slice(0, maxProviders)) {
      let text = formatProviderPushText(provider, currentMs);
      if (lastPushTargets.has(text)) {
        text = `${text} [${provider.id.slice(0, 4)}]`;
      }
      lastPushTargets.set(text, { type: "provider", providerId: provider.id });
      results.push({
        icon: "logo.png",
        text,
        title: "回车进入看板定位并刷新该站点"
      });
    }

    if (!results.length) {
      const emptyText = list.length
        ? "未找到匹配站点 · 回车打开 Quota Dock 看板"
        : "暂未添加站点 · 回车打开 Quota Dock 添加平台";
      lastPushTargets.set(emptyText, { type: "dashboard" });
      results.push({
        icon: "logo.png",
        text: emptyText,
        title: "进入 Quota Dock 主面板"
      });
    } else {
      const floatingText = "打开 / 聚焦桌面额度浮窗";
      lastPushTargets.set(floatingText, { type: "floating" });
      results.push({
        icon: "logo.png",
        text: floatingText,
        title: "直接打开桌面浮窗，不切换主面板"
      });
    }

    return results;
  }

  function handleMainPushSelect(action) {
    const selectedText = action && action.option && typeof action.option.text === "string"
      ? action.option.text
      : "";
    const meta = lastPushTargets.get(selectedText);

    if (meta && meta.type === "floating") {
      if (floatingController && typeof floatingController.open === "function") {
        void floatingController.open();
      }
      return false;
    }

    if (meta && meta.type === "provider" && meta.providerId) {
      setFocusIntent({
        providerId: meta.providerId,
        triggerRefresh: true,
        source: "mainPush"
      });
      return true;
    }

    return true;
  }

  return {
    hydrateFromSyncDb,
    updateCache,
    syncDynamicFeatures,
    syncBackgroundSchedule,
    isBackgroundScheduleSupported: () => isBackgroundScheduleSupported(utoolsApi),
    handleMainPush,
    handleMainPushSelect
  };
}

module.exports = {
  DYNAMIC_FEATURE_PREFIX,
  BACKGROUND_SCHEDULE_CODE,
  sanitizeCmdName,
  buildProviderCmds,
  isBackgroundScheduleSupported,
  createUtoolsFeaturesSync
};
