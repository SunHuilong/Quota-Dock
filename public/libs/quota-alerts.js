"use strict";

const { getPrimaryQuotaMeter, meterRemainingPercent } = require("./quota-core.js");

const ALERT_STATE_FILE = "alert-state.json";
const DEFAULT_ALERT_PERCENT_BELOW = 20;
const DEFAULT_ALERT_COOLDOWN_MINUTES = 240;
const MIN_ALERT_COOLDOWN_MINUTES = 15;
const MAX_ALERT_COOLDOWN_MINUTES = 1440;
const ALERT_HYSTERESIS_RATIO = 0.05;
const ALERT_PERCENT_HYSTERESIS = 5;
const DEFAULT_SCHEDULE_CRON = "*/30 * * * *";
const DEFAULT_CONSECUTIVE_ERROR_THRESHOLD = 2;

const SEVERITY_RANK = Object.freeze({
  none: 0,
  warning: 1,
  critical: 2
});

function strictNumberOrNull(value) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "number" && typeof value !== "string") {
    return null;
  }
  if (typeof value === "string" && !value.trim()) {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function clampPercentThreshold(value) {
  const num = strictNumberOrNull(value);
  if (num === null) {
    return null;
  }
  if (num < 0 || num > 100) {
    return Math.min(100, Math.max(0, num));
  }
  return num;
}

function clampNonNegativeThreshold(value) {
  const num = strictNumberOrNull(value);
  if (num === null || num < 0) {
    return null;
  }
  return num;
}

function clampCooldownMinutes(value, allowNull) {
  const num = strictNumberOrNull(value);
  if (num === null) {
    return allowNull ? null : DEFAULT_ALERT_COOLDOWN_MINUTES;
  }
  return Math.min(MAX_ALERT_COOLDOWN_MINUTES, Math.max(MIN_ALERT_COOLDOWN_MINUTES, Math.round(num)));
}

function normalizeTimeHHMM(value, fallback) {
  const text = String(value || "").trim();
  const match = text.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!match) {
    return fallback;
  }
  return `${match[1].padStart(2, "0")}:${match[2]}`;
}

function normalizeCron(value) {
  const text = String(value || "").trim();
  const parts = text.split(/\s+/).filter(Boolean);
  return parts.length === 5 ? parts.join(" ") : DEFAULT_SCHEDULE_CRON;
}

function createDefaultMeterAlertThreshold() {
  return {
    remainingPercentBelow: null,
    remainingBelow: null,
    criticalPercentBelow: null,
    criticalRemainingBelow: null
  };
}

function normalizeMeterAlertThreshold(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const remainingPercentBelow = clampPercentThreshold(source.remainingPercentBelow);
  let criticalPercentBelow = clampPercentThreshold(source.criticalPercentBelow);
  if (
    remainingPercentBelow !== null &&
    criticalPercentBelow !== null &&
    criticalPercentBelow > remainingPercentBelow
  ) {
    criticalPercentBelow = remainingPercentBelow;
  }

  const remainingBelow = clampNonNegativeThreshold(source.remainingBelow);
  let criticalRemainingBelow = clampNonNegativeThreshold(source.criticalRemainingBelow);
  if (
    remainingBelow !== null &&
    criticalRemainingBelow !== null &&
    criticalRemainingBelow > remainingBelow
  ) {
    criticalRemainingBelow = remainingBelow;
  }

  return {
    remainingPercentBelow,
    remainingBelow,
    criticalPercentBelow,
    criticalRemainingBelow
  };
}

function hasAnyThreshold(rule) {
  if (!rule || typeof rule !== "object") {
    return false;
  }
  return (
    rule.remainingPercentBelow !== null ||
    rule.remainingBelow !== null ||
    rule.criticalPercentBelow !== null ||
    rule.criticalRemainingBelow !== null
  );
}

function createDefaultProviderAlertConfig() {
  return {
    enabled: false,
    notify: true,
    cooldownMinutes: null,
    alertOnError: false,
    defaultRule: createDefaultMeterAlertThreshold(),
    meterRules: {}
  };
}

function normalizeProviderAlertConfig(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const rawMeterRules =
    source.meterRules && typeof source.meterRules === "object" && !Array.isArray(source.meterRules)
      ? source.meterRules
      : {};
  const meterRules = {};

  for (const [meterId, rule] of Object.entries(rawMeterRules)) {
    const cleanId = String(meterId || "").trim();
    if (!cleanId) {
      continue;
    }
    const normalizedRule = normalizeMeterAlertThreshold(rule);
    if (hasAnyThreshold(normalizedRule)) {
      meterRules[cleanId] = normalizedRule;
    }
  }

  return {
    enabled: Boolean(source.enabled),
    notify: source.notify !== false,
    cooldownMinutes: clampCooldownMinutes(source.cooldownMinutes, true),
    alertOnError: Boolean(source.alertOnError),
    defaultRule: normalizeMeterAlertThreshold(source.defaultRule),
    meterRules
  };
}

function createDefaultGlobalAlertSettings() {
  return {
    enabled: false,
    notify: true,
    defaultRemainingPercentBelow: DEFAULT_ALERT_PERCENT_BELOW,
    defaultCooldownMinutes: DEFAULT_ALERT_COOLDOWN_MINUTES,
    batchAggregate: true,
    quietHours: {
      enabled: false,
      start: "23:00",
      end: "08:00"
    },
    dynamicFeaturesEnabled: true,
    backgroundScheduleEnabled: false,
    backgroundScheduleCron: DEFAULT_SCHEDULE_CRON
  };
}

function normalizeGlobalAlertSettings(raw) {
  const defaults = createDefaultGlobalAlertSettings();
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const quiet = source.quietHours && typeof source.quietHours === "object" ? source.quietHours : {};
  const defaultPercent = clampPercentThreshold(source.defaultRemainingPercentBelow);

  return {
    enabled: Boolean(source.enabled),
    notify: source.notify !== false,
    defaultRemainingPercentBelow: defaultPercent === null ? defaults.defaultRemainingPercentBelow : defaultPercent,
    defaultCooldownMinutes: clampCooldownMinutes(source.defaultCooldownMinutes, false),
    batchAggregate: source.batchAggregate !== false,
    quietHours: {
      enabled: Boolean(quiet.enabled),
      start: normalizeTimeHHMM(quiet.start, defaults.quietHours.start),
      end: normalizeTimeHHMM(quiet.end, defaults.quietHours.end)
    },
    dynamicFeaturesEnabled: source.dynamicFeaturesEnabled !== false,
    backgroundScheduleEnabled: Boolean(source.backgroundScheduleEnabled),
    backgroundScheduleCron: normalizeCron(source.backgroundScheduleCron)
  };
}

function normalizeUnit(unit) {
  return String(unit || "USD").trim().toUpperCase() || "USD";
}

function formatCompactNumber(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return "--";
  }
  const num = Number(value);
  return Number.isInteger(num) ? String(num) : String(Number(num.toFixed(2)));
}

function isWithinQuietHours(quietHours, nowMs) {
  if (!quietHours || !quietHours.enabled) {
    return false;
  }
  const date = new Date(nowMs);
  const currentMinutes = date.getHours() * 60 + date.getMinutes();
  const [startH, startM] = normalizeTimeHHMM(quietHours.start, "23:00").split(":").map(Number);
  const [endH, endM] = normalizeTimeHHMM(quietHours.end, "08:00").split(":").map(Number);
  const startMinutes = startH * 60 + startM;
  const endMinutes = endH * 60 + endM;

  if (startMinutes === endMinutes) {
    return false;
  }
  if (startMinutes < endMinutes) {
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  }
  // Overnight span (e.g. 23:00 -> 08:00).
  return currentMinutes >= startMinutes || currentMinutes < endMinutes;
}

function alertStateKey(providerId, meterId, code) {
  return `${providerId}::${meterId || "__provider__"}::${code}`;
}

function providerSnoozeKey(providerId) {
  return `${providerId}::__provider__::snooze`;
}

function resolveMeterRule(meter, primaryMeter, alertConfig, globalSettings) {
  const explicit = alertConfig.meterRules && alertConfig.meterRules[meter.id];
  if (explicit) {
    return explicit;
  }

  const defaultRule = alertConfig.defaultRule || createDefaultMeterAlertThreshold();
  const isPrimary = !primaryMeter || meter.id === primaryMeter.id;
  const primaryUnit = primaryMeter ? normalizeUnit(primaryMeter.unit) : normalizeUnit(meter.unit);
  const meterUnit = normalizeUnit(meter.unit);
  const unitMatchesPrimary = isPrimary || meterUnit === primaryUnit;

  // Heterogeneous-unit safety: defaultRule.remainingBelow ONLY applies to primary or matching-unit meters!
  const remainingBelow = unitMatchesPrimary ? defaultRule.remainingBelow : null;
  const criticalRemainingBelow = unitMatchesPrimary ? defaultRule.criticalRemainingBelow : null;

  let remainingPercentBelow = defaultRule.remainingPercentBelow;
  const criticalPercentBelow = defaultRule.criticalPercentBelow;

  // If provider alerting is enabled with no explicit thresholds at all, fall back to global percent rule for bounded meters.
  if (
    !hasAnyThreshold(defaultRule) &&
    globalSettings &&
    globalSettings.defaultRemainingPercentBelow !== null
  ) {
    remainingPercentBelow = globalSettings.defaultRemainingPercentBelow;
  }

  return {
    remainingPercentBelow,
    remainingBelow,
    criticalPercentBelow,
    criticalRemainingBelow
  };
}

function isSnoozedFor(stateMap, providerId, meterId, code, nowMs) {
  if (!stateMap || typeof stateMap !== "object") {
    return null;
  }
  const providerEntry = stateMap[providerSnoozeKey(providerId)];
  const providerSnoozeMs = providerEntry && providerEntry.snoozedUntil ? Date.parse(providerEntry.snoozedUntil) : NaN;
  if (Number.isFinite(providerSnoozeMs) && providerSnoozeMs > nowMs) {
    return providerEntry.snoozedUntil;
  }
  const specific = stateMap[alertStateKey(providerId, meterId, code)];
  const specificMs = specific && specific.snoozedUntil ? Date.parse(specific.snoozedUntil) : NaN;
  if (Number.isFinite(specificMs) && specificMs > nowMs) {
    return specific.snoozedUntil;
  }
  return null;
}

function evaluateProviderAlerts(provider, options) {
  const settings = options || {};
  const globalSettings = normalizeGlobalAlertSettings(settings.globalSettings);
  const nowMs = Number.isFinite(Number(settings.nowMs)) ? Number(settings.nowMs) : Date.now();
  const stateMap = settings.stateMap && typeof settings.stateMap === "object" ? settings.stateMap : {};

  if (!provider || provider.status === "unavailable" || provider.status === "unconfigured") {
    return {
      alertState: "none",
      activeAlertCount: 0,
      alerts: []
    };
  }

  const alertConfig = normalizeProviderAlertConfig(provider.alertConfig);
  const effectiveEnabled = alertConfig.enabled || globalSettings.enabled;

  if (!effectiveEnabled) {
    return {
      alertState: "none",
      activeAlertCount: 0,
      alerts: []
    };
  }

  const alerts = [];
  const meters = provider.snapshot && Array.isArray(provider.snapshot.meters) ? provider.snapshot.meters : [];
  const primary = getPrimaryQuotaMeter(provider.snapshot);

  for (const meter of meters) {
    const rule = resolveMeterRule(meter, primary, alertConfig, globalSettings);
    const remaining = strictNumberOrNull(meter.remaining);
    const remainingPercent =
      meter.remainingPercent !== undefined && meter.remainingPercent !== null
        ? strictNumberOrNull(meter.remainingPercent)
        : meterRemainingPercent(meter);
    const unit = normalizeUnit(meter.unit);

    // 1. Absolute remaining amount check (NEVER coerce remaining === null to 0).
    if (remaining !== null && (rule.remainingBelow !== null || rule.criticalRemainingBelow !== null)) {
      let severity = "none";
      let threshold = null;

      if (rule.criticalRemainingBelow !== null && remaining <= rule.criticalRemainingBelow) {
        severity = "critical";
        threshold = rule.criticalRemainingBelow;
      } else if (rule.remainingBelow !== null && remaining <= 0) {
        severity = "critical";
        threshold = rule.remainingBelow;
      } else if (rule.remainingBelow !== null && remaining < rule.remainingBelow) {
        severity = "warning";
        threshold = rule.remainingBelow;
      }

      if (severity !== "none") {
        const snoozedUntil = isSnoozedFor(stateMap, provider.id, meter.id, "low_balance", nowMs);
        alerts.push({
          providerId: provider.id,
          providerName: provider.name,
          code: "low_balance",
          severity,
          meterId: meter.id,
          meterLabel: meter.label || "可用额度",
          remaining,
          remainingPercent,
          unit,
          threshold,
          resetAt: meter.resetAt || null,
          snoozedUntil,
          message: `剩余 ${formatCompactNumber(remaining)} ${unit}，低于阈值 ${formatCompactNumber(threshold)} ${unit}`
        });
      }
    }

    // 2. Remaining percentage check (only when remainingPercent !== null).
    if (
      remainingPercent !== null &&
      (rule.remainingPercentBelow !== null || rule.criticalPercentBelow !== null)
    ) {
      let severity = "none";
      let threshold = null;

      if (rule.criticalPercentBelow !== null && remainingPercent <= rule.criticalPercentBelow) {
        severity = "critical";
        threshold = rule.criticalPercentBelow;
      } else if (rule.remainingPercentBelow !== null && remainingPercent <= 0) {
        severity = "critical";
        threshold = rule.remainingPercentBelow;
      } else if (rule.remainingPercentBelow !== null && remainingPercent < rule.remainingPercentBelow) {
        severity = "warning";
        threshold = rule.remainingPercentBelow;
      }

      if (severity !== "none") {
        const snoozedUntil = isSnoozedFor(stateMap, provider.id, meter.id, "low_remaining", nowMs);
        alerts.push({
          providerId: provider.id,
          providerName: provider.name,
          code: "low_remaining",
          severity,
          meterId: meter.id,
          meterLabel: meter.label || "可用额度",
          remaining,
          remainingPercent,
          unit,
          threshold,
          resetAt: meter.resetAt || null,
          snoozedUntil,
          message: `剩余比例 ${formatCompactNumber(remainingPercent)}%，低于阈值 ${formatCompactNumber(threshold)}%`
        });
      }
    }
  }

  // 3. Optional consecutive error alerting.
  if (alertConfig.enabled && alertConfig.alertOnError && provider.status === "error") {
    const errorKey = alertStateKey(provider.id, "__provider__", "refresh_failed");
    const errorEntry = stateMap[errorKey];
    const consecutiveErrors = Number((errorEntry && errorEntry.consecutiveErrorCount) || 0);
    if (consecutiveErrors >= DEFAULT_CONSECUTIVE_ERROR_THRESHOLD) {
      const snoozedUntil = isSnoozedFor(stateMap, provider.id, "__provider__", "refresh_failed", nowMs);
      alerts.push({
        providerId: provider.id,
        providerName: provider.name,
        code: "refresh_failed",
        severity: "warning",
        meterId: null,
        meterLabel: null,
        remaining: null,
        remainingPercent: null,
        unit: null,
        threshold: DEFAULT_CONSECUTIVE_ERROR_THRESHOLD,
        resetAt: null,
        snoozedUntil,
        message: `连续 ${consecutiveErrors} 次刷新失败`
      });
    }
  }

  let alertState = "none";
  for (const alert of alerts) {
    if (SEVERITY_RANK[alert.severity] > SEVERITY_RANK[alertState]) {
      alertState = alert.severity;
    }
  }

  return {
    alertState,
    activeAlertCount: alerts.length,
    alerts
  };
}

function hasRecoveredPastHysteresis(entry, meter, rule, code) {
  if (!entry) {
    return false;
  }
  if (meter && meter.resetAt && entry.lastResetAt && meter.resetAt !== entry.lastResetAt) {
    return true;
  }
  if (!meter || !rule) {
    return true;
  }

  if (code === "low_balance") {
    const remaining = strictNumberOrNull(meter.remaining);
    const threshold =
      rule.remainingBelow ?? rule.criticalRemainingBelow ?? entry.lastThreshold;
    if (remaining === null || threshold === null) {
      return false;
    }
    if (threshold === 0) {
      return remaining > 0;
    }
    return remaining >= threshold * (1 + ALERT_HYSTERESIS_RATIO);
  }

  if (code === "low_remaining") {
    const pct =
      meter.remainingPercent !== undefined && meter.remainingPercent !== null
        ? strictNumberOrNull(meter.remainingPercent)
        : meterRemainingPercent(meter);
    const threshold =
      rule.remainingPercentBelow ?? rule.criticalPercentBelow ?? entry.lastThreshold;
    if (pct === null || threshold === null) {
      return false;
    }
    return pct >= Math.min(100, threshold + ALERT_PERCENT_HYSTERESIS);
  }

  return true;
}

function formatConsolidatedNotification(items) {
  if (!Array.isArray(items) || !items.length) {
    return "";
  }
  if (items.length === 1) {
    const item = items[0];
    const tag = item.severity === "critical" ? "额度告急" : "低额度提醒";
    const metric =
      item.code === "low_remaining"
        ? `剩余 ${formatCompactNumber(item.remainingPercent)}%`
        : item.code === "low_balance"
          ? `剩余 ${formatCompactNumber(item.remaining)} ${item.unit}`
          : item.message;
    return `Quota Dock ${tag}：${item.providerName}（${item.meterLabel || "账户"} ${metric}）`;
  }

  const preview = items.slice(0, 3).map((item) => {
    const metric =
      item.code === "low_remaining"
        ? `剩余 ${formatCompactNumber(item.remainingPercent)}%`
        : item.code === "low_balance"
          ? `剩余 ${formatCompactNumber(item.remaining)} ${item.unit}`
          : "刷新异常";
    return `${item.providerName} ${metric}`;
  });
  const suffix = items.length > 3 ? ` 等 ${items.length} 项` : "";
  return `Quota Dock 低额度提醒（${items.length} 项）：${preview.join("；")}${suffix}`;
}

function createAlertTracker(options) {
  const settings = options || {};
  const localStorage = settings.localStorage;
  const now = typeof settings.now === "function" ? settings.now : () => Date.now();

  function readState() {
    if (!localStorage) {
      return {};
    }
    const raw = localStorage.readJson(ALERT_STATE_FILE, {});
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  }

  function writeState(state) {
    if (localStorage) {
      localStorage.writeJson(ALERT_STATE_FILE, state);
    }
  }

  function recordRefreshOutcome(provider) {
    if (!provider || !provider.id) {
      return;
    }
    const state = readState();
    const errorKey = alertStateKey(provider.id, "__provider__", "refresh_failed");
    if (provider.status === "error") {
      const current = state[errorKey] || {};
      state[errorKey] = {
        ...current,
        consecutiveErrorCount: Number(current.consecutiveErrorCount || 0) + 1
      };
      writeState(state);
    } else if (state[errorKey] && state[errorKey].consecutiveErrorCount) {
      state[errorKey] = {
        ...state[errorKey],
        consecutiveErrorCount: 0,
        lastNotifiedAt: null,
        lastNotifiedSeverity: "none"
      };
      writeState(state);
    }
  }

  function processBatchAlerts(providers, globalSettingsInput) {
    const globalSettings = normalizeGlobalAlertSettings(globalSettingsInput);
    const nowMs = now();
    const nowIso = new Date(nowMs).toISOString();
    const state = readState();
    const quiet = isWithinQuietHours(globalSettings.quietHours, nowMs);
    const toNotify = [];
    let stateDirty = false;

    for (const provider of Array.isArray(providers) ? providers : []) {
      if (!provider || !provider.id) {
        continue;
      }

      const alertConfig = normalizeProviderAlertConfig(provider.alertConfig);
      const evaluation = evaluateProviderAlerts(provider, {
        globalSettings,
        nowMs,
        stateMap: state
      });

      const activeKeys = new Set();
      const meters = provider.snapshot && Array.isArray(provider.snapshot.meters) ? provider.snapshot.meters : [];
      const metersById = new Map(meters.map((meter) => [meter.id, meter]));
      const primary = getPrimaryQuotaMeter(provider.snapshot);

      for (const alert of evaluation.alerts) {
        const key = alertStateKey(provider.id, alert.meterId, alert.code);
        activeKeys.add(key);
        const existing = state[key] || {
          lastNotifiedAt: null,
          lastNotifiedSeverity: "none",
          lastResetAt: null,
          lastThreshold: null,
          snoozedUntil: null
        };

        // Reset auto-rearm if quota reset window rolled over.
        const resetRolledOver = Boolean(
          alert.resetAt && existing.lastResetAt && alert.resetAt !== existing.lastResetAt
        );
        const lastNotifiedMs = !resetRolledOver && existing.lastNotifiedAt ? Date.parse(existing.lastNotifiedAt) : NaN;
        const lastSeverity = resetRolledOver ? "none" : existing.lastNotifiedSeverity || "none";
        const cooldownMinutes =
          alertConfig.cooldownMinutes !== null
            ? alertConfig.cooldownMinutes
            : globalSettings.defaultCooldownMinutes;
        const withinCooldown =
          Number.isFinite(lastNotifiedMs) && nowMs - lastNotifiedMs < cooldownMinutes * 60 * 1000;
        const isEscalation =
          alert.severity === "critical" && SEVERITY_RANK[lastSeverity] < SEVERITY_RANK.critical;
        const isSnoozed = Boolean(alert.snoozedUntil && Date.parse(alert.snoozedUntil) > nowMs);
        const notifyAllowed = globalSettings.notify && alertConfig.notify && !quiet && !isSnoozed;

        state[key] = {
          ...existing,
          activeSeverity: alert.severity,
          lastResetAt: alert.resetAt || existing.lastResetAt || null,
          lastThreshold: alert.threshold
        };
        stateDirty = true;

        if (notifyAllowed && (!withinCooldown || isEscalation)) {
          state[key].lastNotifiedAt = nowIso;
          state[key].lastNotifiedSeverity = alert.severity;
          toNotify.push(alert);
        }
      }

      // Check recovery + 5% hysteresis for previously active keys of this provider.
      const prefix = `${provider.id}::`;
      for (const [key, entry] of Object.entries(state)) {
        if (!key.startsWith(prefix) || key === providerSnoozeKey(provider.id) || activeKeys.has(key)) {
          continue;
        }
        const parts = key.split("::");
        const meterId = parts[1];
        const code = parts[2];
        if (code === "refresh_failed") {
          continue;
        }
        const meter = metersById.get(meterId) || null;
        const rule = meter ? resolveMeterRule(meter, primary, alertConfig, globalSettings) : null;
        if (entry.lastNotifiedAt && hasRecoveredPastHysteresis(entry, meter, rule, code)) {
          state[key] = {
            ...entry,
            activeSeverity: "none",
            lastNotifiedAt: null,
            lastNotifiedSeverity: "none",
            lastResetAt: (meter && meter.resetAt) || entry.lastResetAt || null
          };
          stateDirty = true;
        }
      }
    }

    if (stateDirty) {
      writeState(state);
    }

    if (!toNotify.length) {
      return { notifications: [], messages: [] };
    }

    const messages = globalSettings.batchAggregate
      ? [formatConsolidatedNotification(toNotify)]
      : toNotify.map((item) => formatConsolidatedNotification([item]));

    return { notifications: toNotify, messages };
  }

  function snoozeProvider(providerId, hours) {
    const cleanId = String(providerId || "").trim();
    if (!cleanId) {
      throw new Error("站点 ID 不能为空");
    }
    const durationHours = strictNumberOrNull(hours);
    const validHours =
      durationHours !== null && durationHours > 0 ? Math.min(168, durationHours) : 24;
    const snoozedUntil = new Date(now() + validHours * 60 * 60 * 1000).toISOString();
    const state = readState();
    state[providerSnoozeKey(cleanId)] = { snoozedUntil };
    writeState(state);
    return { providerId: cleanId, snoozedUntil };
  }

  function clearProviderSnooze(providerId) {
    const cleanId = String(providerId || "").trim();
    if (!cleanId) {
      return false;
    }
    const state = readState();
    let changed = false;
    const prefix = `${cleanId}::`;
    for (const key of Object.keys(state)) {
      if (key === providerSnoozeKey(cleanId)) {
        delete state[key];
        changed = true;
      } else if (key.startsWith(prefix) && state[key] && state[key].snoozedUntil) {
        state[key] = { ...state[key], snoozedUntil: null };
        changed = true;
      }
    }
    if (changed) {
      writeState(state);
    }
    return changed;
  }

  function deleteProviderState(providerId) {
    const cleanId = String(providerId || "").trim();
    if (!cleanId) {
      return;
    }
    const state = readState();
    const prefix = `${cleanId}::`;
    let changed = false;
    for (const key of Object.keys(state)) {
      if (key.startsWith(prefix)) {
        delete state[key];
        changed = true;
      }
    }
    if (changed) {
      writeState(state);
    }
  }

  return {
    readState,
    recordRefreshOutcome,
    processBatchAlerts,
    snoozeProvider,
    clearProviderSnooze,
    deleteProviderState
  };
}

module.exports = {
  ALERT_STATE_FILE,
  DEFAULT_ALERT_PERCENT_BELOW,
  DEFAULT_ALERT_COOLDOWN_MINUTES,
  MIN_ALERT_COOLDOWN_MINUTES,
  MAX_ALERT_COOLDOWN_MINUTES,
  ALERT_HYSTERESIS_RATIO,
  ALERT_PERCENT_HYSTERESIS,
  DEFAULT_SCHEDULE_CRON,
  DEFAULT_CONSECUTIVE_ERROR_THRESHOLD,
  createDefaultMeterAlertThreshold,
  normalizeMeterAlertThreshold,
  createDefaultProviderAlertConfig,
  normalizeProviderAlertConfig,
  createDefaultGlobalAlertSettings,
  normalizeGlobalAlertSettings,
  isWithinQuietHours,
  evaluateProviderAlerts,
  formatConsolidatedNotification,
  createAlertTracker
};
