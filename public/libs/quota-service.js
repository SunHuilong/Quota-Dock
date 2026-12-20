"use strict";

const crypto = require("crypto");
const {
  executeOfficialProvider,
  getOfficialProviderPreset,
  getRetiredOfficialProvider,
  getOfficialProviderPresetSummary,
  listOfficialProviderPresets,
  normalizeOfficialProviderInput
} = require("./official-provider-presets.js");
const {
  buildRelayTargetKey,
  executeRelayProvider,
  getRelayProviderPreset,
  getRelayProviderPresetSummary,
  listRelayProviderPresets,
  normalizeRelayProviderInput
} = require("./relay-provider-presets.js");
const {
  API_KEY_PREFIX,
  createCredentialStore,
  isCredentialConfigured
} = require("./credential-store.js");
const { createLocalStorage } = require("./local-storage.js");
const { createRefreshCache } = require("./refresh-cache.js");
const {
  createAlertTracker,
  evaluateProviderAlerts,
  normalizeGlobalAlertSettings,
  normalizeProviderAlertConfig
} = require("./quota-alerts.js");
const { createUsageHistoryStore } = require("./usage-history.js");
const { createProviderStore } = require("./provider-store.js");
const { decodeProviderDocument, encodeProviderDocument } = require("./provider-document.js");
const {
  DEFAULT_PRICE_MULTIPLIER,
  DEFAULT_UNIT,
  PROVIDER_MODE_OFFICIAL,
  PROVIDER_MODE_RELAY,
  REQUEST_TIMEOUT_MS,
  getProviderStatus,
  normalizeProviderMode,
  projectQuotaSnapshot,
  safeErrorMessage,
  shouldRefreshProvider
} = require("./quota-core.js");
const {
  DEFAULT_REFRESH_CONCURRENCY,
  DEFAULT_STALE_AFTER_MINUTES,
  createRefreshBatch,
  createRefreshOutcome,
  runBoundedTasks
} = require("./quota-mcp.js");

const FOCUS_INTENT_FILE = "focus-intent.json";
const FOCUS_INTENT_TTL_MS = 60 * 1000;

function createProviderId() {
  if (crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
}

function timestamp(value) {
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : -Infinity;
}

function normalizePresetSummary(summary) {
  if (!summary) {
    return null;
  }
  const secondary = summary.secondaryCredential || null;
  return {
    ...summary,
    credentialFieldCount: summary.credentialFieldCount || (secondary ? 2 : 1),
    secondaryCredential: secondary
  };
}

function getProviderTargetKey(doc) {
  if (!doc || typeof doc !== "object") {
    return "";
  }
  if (doc.mode === PROVIDER_MODE_OFFICIAL) {
    return doc.officialPresetId ? `official:${doc.officialPresetId}` : "";
  }
  if (doc.mode === PROVIDER_MODE_RELAY && doc.relayPresetId && doc.baseUrl) {
    try {
      return buildRelayTargetKey(doc.relayPresetId, doc.baseUrl, {
        allowInsecureHttp: Boolean(doc.allowInsecureHttp)
      });
    } catch {
      return "";
    }
  }
  return "";
}

function createQuotaService(options) {
  const settings = options || {};
  const utoolsApi = settings.utools;
  const requestJson = settings.requestJson;
  const now = typeof settings.now === "function" ? settings.now : () => Date.now();
  const idFactory = typeof settings.createId === "function" ? settings.createId : createProviderId;
  const onProvidersChanged =
    typeof settings.onProvidersChanged === "function" ? settings.onProvidersChanged : async () => {};
  const onAlertSettingsChanged =
    typeof settings.onAlertSettingsChanged === "function"
      ? settings.onAlertSettingsChanged
      : async () => {};
  const onNotify =
    typeof settings.onNotify === "function"
      ? settings.onNotify
      : (body, clickFeatureCode) => {
          if (utoolsApi && typeof utoolsApi.showNotification === "function") {
            utoolsApi.showNotification(body, clickFeatureCode);
          }
        };
  const providerRefreshFlights = new Map();
  const providerRefreshNotifications = new Map();

  if (typeof requestJson !== "function") {
    throw new TypeError("requestJson 必须是函数");
  }

  function requireUtools() {
    if (!utoolsApi || !utoolsApi.db || !utoolsApi.db.promises) {
      throw new Error("当前环境未检测到 uTools 数据库 API");
    }
    if (!utoolsApi.dbCryptoStorage) {
      throw new Error("当前环境未检测到 uTools 加密存储 API");
    }
    return utoolsApi;
  }

  const store = settings.providerStore || createProviderStore(() => requireUtools().db.promises);
  const credentialStore =
    settings.credentialStore || createCredentialStore(() => requireUtools().dbCryptoStorage);
  const localStorage = settings.localStorage || createLocalStorage({ utools: utoolsApi });
  const refreshCache = settings.refreshCache || createRefreshCache({ localStorage, now });
  const alertTracker = settings.alertTracker || createAlertTracker({ localStorage, now });
  const usageHistory = settings.usageHistory || createUsageHistoryStore({ localStorage, now });

  async function notifyProvidersChanged() {
    try {
      await onProvidersChanged();
    } catch (error) {
      console.warn("[quota-dock] 数据已更新，但浮窗同步失败", error);
    }
  }

  async function getAlertSettings() {
    const doc = await store.getAlertSettingsDoc();
    return normalizeGlobalAlertSettings(doc);
  }

  async function saveAlertSettings(input) {
    const currentIso = new Date(now()).toISOString();
    const saved = await store.saveAlertSettingsDoc((existing) => {
      const merged = normalizeGlobalAlertSettings({
        ...(existing || {}),
        ...(input && typeof input === "object" ? input : {})
      });
      return {
        ...merged,
        updatedAt: currentIso
      };
    });
    const normalized = normalizeGlobalAlertSettings(saved);
    try {
      await onAlertSettingsChanged(normalized);
    } catch (error) {
      console.warn("[quota-dock] 告警设置已保存，但联动同步失败", error);
    }
    await notifyProvidersChanged();
    return normalized;
  }

  function setFocusIntent(intent) {
    if (!intent || typeof intent !== "object") {
      return null;
    }
    const payload = {
      providerId: intent.providerId ? String(intent.providerId).trim() : null,
      filter: intent.filter ? String(intent.filter).trim() : null,
      triggerRefresh: Boolean(intent.triggerRefresh),
      source: intent.source ? String(intent.source).trim() : "internal",
      createdAt: now()
    };
    localStorage.writeJson(FOCUS_INTENT_FILE, payload);
    return payload;
  }

  function getFocusIntent() {
    const raw = localStorage.readJson(FOCUS_INTENT_FILE, null);
    if (!raw || typeof raw !== "object") {
      return null;
    }
    const createdAt = Number(raw.createdAt);
    if (!Number.isFinite(createdAt) || now() - createdAt > FOCUS_INTENT_TTL_MS) {
      localStorage.removeFile(FOCUS_INTENT_FILE);
      return null;
    }
    return raw;
  }

  function consumeFocusIntent() {
    const intent = getFocusIntent();
    if (intent) {
      localStorage.removeFile(FOCUS_INTENT_FILE);
    }
    return intent;
  }

  async function getSyncState() {
    const api = requireUtools();
    if (!api.db.promises.replicateStateFromCloud) {
      return { state: null, label: "当前版本不支持同步状态查询" };
    }

    const state = await api.db.promises.replicateStateFromCloud();
    const labels = { "-1": "未开启同步", "0": "已同步", "1": "同步中" };
    return { state, label: labels[String(state)] || "未知同步状态" };
  }

  async function listPresetSummaries() {
    return listOfficialProviderPresets().map(normalizePresetSummary);
  }

  async function listRelayPresetSummaries() {
    return listRelayProviderPresets().map(normalizePresetSummary);
  }

  function resolveRuntimeState(id, doc, cachedMap) {
    const map = cachedMap || refreshCache.readAll();
    const cached = map[id] || null;
    if (cached && (!doc.lastCheckedAt || timestamp(cached.lastCheckedAt) >= timestamp(doc.lastCheckedAt))) {
      return {
        snapshot: cached.snapshot || null,
        lastCheckedAt: cached.lastCheckedAt || null,
        lastError: cached.lastError || ""
      };
    }
    return {
      snapshot: doc.snapshot || null,
      lastCheckedAt: doc.lastCheckedAt || null,
      lastError: doc.lastError || ""
    };
  }

  function toRendererProvider(rawDoc, context) {
    requireUtools();
    const ctx = context || {};
    const doc = decodeProviderDocument(rawDoc);
    const id = store.idFromDoc(rawDoc);
    const officialPreset =
      doc.mode === PROVIDER_MODE_OFFICIAL ? getOfficialProviderPreset(doc.officialPresetId) : null;
    const officialSummary = officialPreset
      ? normalizePresetSummary(getOfficialProviderPresetSummary(officialPreset))
      : null;
    const retiredPreset =
      doc.mode === PROVIDER_MODE_OFFICIAL ? getRetiredOfficialProvider(doc.officialPresetId) : null;

    const relayPreset =
      doc.mode === PROVIDER_MODE_RELAY ? getRelayProviderPreset(doc.relayPresetId) : null;
    const relaySummary = relayPreset
      ? normalizePresetSummary(getRelayProviderPresetSummary(relayPreset))
      : null;

    const runtime = resolveRuntimeState(id, doc, ctx.refreshCacheMap);
    const primarySnapshotMeter =
      runtime.snapshot &&
      runtime.snapshot.meters.find((meter) => meter.id === runtime.snapshot.primaryMeterId);
    const defaultUnit =
      doc.mode === PROVIDER_MODE_OFFICIAL
        ? (officialSummary && officialSummary.defaultUnit) ||
          (primarySnapshotMeter && primarySnapshotMeter.unit) ||
          DEFAULT_UNIT
        : (relaySummary && relaySummary.defaultUnit) ||
          doc.defaultUnit ||
          (primarySnapshotMeter && primarySnapshotMeter.unit) ||
          DEFAULT_UNIT;

    const creds =
      typeof credentialStore.getCredentialRecord === "function"
        ? credentialStore.getCredentialRecord(id)
        : credentialStore.getCredentials(id);
    const presence = {
      hasApiKey: Boolean(creds.primary),
      hasSecondaryCredential: Boolean(creds.secondary)
    };
    const targetKey = getProviderTargetKey(doc);
    const targetMatches = !creds.boundTarget || !targetKey || creds.boundTarget === targetKey;
    const activeSummary = doc.mode === PROVIDER_MODE_OFFICIAL ? officialSummary : relaySummary;
    const credentialConfigured =
      Boolean(activeSummary) && isCredentialConfigured(presence, activeSummary) && targetMatches;

    const officialCurrencyOverride =
      officialSummary && officialSummary.supportsCurrencyOverride === false ? "" : doc.currencyOverride;
    const relayCurrencyOverride =
      relaySummary && relaySummary.supportsCurrencyOverride === false ? "" : doc.currencyOverride;

    const provider = {
      id,
      mode: doc.mode,
      name:
        doc.name ||
        (officialSummary && officialSummary.name) ||
        (relaySummary && relaySummary.name) ||
        "未命名站点",
      officialPresetId: doc.mode === PROVIDER_MODE_OFFICIAL ? doc.officialPresetId : null,
      officialPresetName: officialSummary ? officialSummary.name : retiredPreset ? retiredPreset.name : null,
      officialPresetAvailable: doc.mode !== PROVIDER_MODE_OFFICIAL || Boolean(officialPreset),
      officialPresetUnavailableReason:
        doc.mode === PROVIDER_MODE_OFFICIAL && !officialPreset
          ? retiredPreset?.reason || "该官方预设不可用，仅展示历史数据"
          : null,
      relayPresetId: doc.mode === PROVIDER_MODE_RELAY ? doc.relayPresetId || null : null,
      relayPresetName: relaySummary ? relaySummary.name : null,
      relayPresetAvailable: doc.mode !== PROVIDER_MODE_RELAY || Boolean(relayPreset),
      relayPresetUnavailableReason:
        doc.mode === PROVIDER_MODE_RELAY && !relayPreset
          ? "旧版自由自定义接口已升级为中转站模板，请编辑选择中转站类型并重新填写密钥"
          : null,
      baseUrl: doc.mode === PROVIDER_MODE_RELAY ? doc.baseUrl : "",
      allowInsecureHttp: doc.mode === PROVIDER_MODE_RELAY ? Boolean(doc.allowInsecureHttp) : false,
      manualLimit: doc.manualLimit,
      currencyOverride: doc.mode === PROVIDER_MODE_OFFICIAL ? officialCurrencyOverride : relayCurrencyOverride,
      defaultUnit,
      priceMultiplier: doc.mode === PROVIDER_MODE_RELAY ? doc.priceMultiplier : DEFAULT_PRICE_MULTIPLIER,
      refreshIntervalMinutes: doc.refreshIntervalMinutes,
      showInFloatingWindow: doc.showInFloatingWindow,
      sortOrder: doc.sortOrder,
      group: doc.group,
      alertConfig: doc.alertConfig,
      snapshot: runtime.snapshot ? projectQuotaSnapshot(runtime.snapshot, { defaultUnit }) : null,
      lastCheckedAt: runtime.lastCheckedAt,
      lastError: runtime.lastError,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      hasApiKey: presence.hasApiKey,
      hasSecondaryCredential: presence.hasSecondaryCredential,
      credentialConfigured,
      status: "pending",
      alerts: [],
      alertState: "none",
      activeAlertCount: 0,
      usageTrend: null
    };
    provider.status = getProviderStatus(provider);

    const evaluated = evaluateProviderAlerts(provider, {
      globalSettings: ctx.globalSettings,
      nowMs: ctx.nowMs ?? now(),
      stateMap: ctx.stateMap || alertTracker.readState()
    });
    provider.alerts = evaluated.alerts;
    provider.alertState = evaluated.alertState;
    provider.activeAlertCount = evaluated.activeAlertCount;
    provider.usageTrend = usageHistory.getUsageTrend(provider, ctx.nowMs ?? now());

    return provider;
  }

  async function buildProjectionContext() {
    const [globalSettings] = await Promise.all([getAlertSettings()]);
    return {
      globalSettings,
      nowMs: now(),
      stateMap: alertTracker.readState(),
      refreshCacheMap: refreshCache.readAll()
    };
  }

  async function listProviders() {
    const [docs, context] = await Promise.all([store.listProviderDocs(), buildProjectionContext()]);
    return docs.map((doc) => toRendererProvider(doc, context));
  }

  async function getProvider(id) {
    const [doc, context] = await Promise.all([store.getProviderDoc(id), buildProjectionContext()]);
    return toRendererProvider(doc, context);
  }

  function createPersistedBase(id, existing, normalized, input, currentIso) {
    const hasAlertInput = input && Object.prototype.hasOwnProperty.call(input, "alertConfig");
    const hasSortOrderInput = input && Object.prototype.hasOwnProperty.call(input, "sortOrder");
    const hasGroupInput = input && Object.prototype.hasOwnProperty.call(input, "group");

    return {
      _id: store.providerDocId(id),
      ...(existing && existing._rev ? { _rev: existing._rev } : {}),
      mode: normalized.mode,
      name: normalized.name,
      manualLimit: normalized.manualLimit,
      refreshIntervalMinutes: normalized.refreshIntervalMinutes,
      showInFloatingWindow: existing ? existing.showInFloatingWindow : true,
      sortOrder: hasSortOrderInput ? input.sortOrder : existing ? existing.sortOrder : null,
      group: hasGroupInput ? input.group : existing ? existing.group : "",
      alertConfig: hasAlertInput
        ? normalizeProviderAlertConfig(input.alertConfig)
        : existing
          ? existing.alertConfig
          : normalizeProviderAlertConfig(null),
      createdAt: existing && existing.createdAt ? existing.createdAt : currentIso,
      updatedAt: currentIso
    };
  }

  function extractCredentialPatch(input, normalized) {
    return {
      primary: String((normalized && normalized.apiKey) || (input && input.apiKey) || "").trim(),
      secondary: String(
        (normalized && normalized.secondaryCredential) || (input && input.secondaryCredential) || ""
      ).trim(),
      clearSecondary: Boolean(
        (normalized && normalized.clearSecondaryCredential) || (input && input.clearSecondaryCredential)
      )
    };
  }

  async function saveProvider(input) {
    requireUtools();
    const id = input && input.id ? String(input.id).trim() : idFactory();
    const rawMode = String((input && input.mode) || "").trim().toLowerCase();
    const mode = normalizeProviderMode(rawMode);
    const currentIso = new Date(now()).toISOString();
    let savedDoc;
    let credentialPatch = null;
    let nextTarget = "";
    let mustReplaceCreds = false;
    let legacyRuntimeSeed = null;

    const buildDocument = (existingRaw) => {
      const existing = existingRaw ? decodeProviderDocument(existingRaw) : null;
      if (existing && existing.mode !== mode) {
        throw new Error("站点模式不能在编辑时切换");
      }

      const normalized =
        mode === PROVIDER_MODE_OFFICIAL
          ? normalizeOfficialProviderInput(input, { isUpdate: Boolean(existing) })
          : normalizeRelayProviderInput(input, { isUpdate: Boolean(existing) });

      credentialPatch = extractCredentialPatch(input, normalized);
      nextTarget =
        mode === PROVIDER_MODE_OFFICIAL
          ? `official:${normalized.officialPresetId}`
          : buildRelayTargetKey(normalized.relayPresetId, normalized.baseUrl, {
              allowInsecureHttp: normalized.allowInsecureHttp
            });
      const existingTarget = existing ? getProviderTargetKey(existing) : "";
      const storedCreds = existing
        ? typeof credentialStore.getCredentialRecord === "function"
          ? credentialStore.getCredentialRecord(id)
          : credentialStore.getCredentials(id)
        : { primary: "", secondary: "", boundTarget: "" };
      const targetChanged = Boolean(existing && existingTarget !== nextTarget);
      const credTargetMismatch = Boolean(
        existing && storedCreds.boundTarget && storedCreds.boundTarget !== nextTarget
      );
      mustReplaceCreds = targetChanged || credTargetMismatch;

      if (mode === PROVIDER_MODE_OFFICIAL && targetChanged) {
        throw new Error("预设平台不能在编辑时切换");
      }
      if (mode === PROVIDER_MODE_RELAY && mustReplaceCreds && !credentialPatch.primary) {
        throw new Error("中转站类型或站点地址已变更，请重新填写 API Key");
      }

      const preset =
        mode === PROVIDER_MODE_OFFICIAL
          ? getOfficialProviderPreset(normalized.officialPresetId)
          : getRelayProviderPreset(normalized.relayPresetId);
      const summary = preset
        ? normalizePresetSummary(
            mode === PROVIDER_MODE_OFFICIAL
              ? getOfficialProviderPresetSummary(preset)
              : getRelayProviderPresetSummary(preset)
          )
        : null;
      if (summary && summary.secondaryCredential && summary.secondaryCredential.required) {
        const merged = credentialStore.mergeCredentials(
          existing && !mustReplaceCreds ? id : "",
          credentialPatch,
          nextTarget
        );
        if (!merged.secondary) {
          throw new Error(`请填写${summary.secondaryCredential.label || "辅助凭证"}`);
        }
      }

      legacyRuntimeSeed =
        !mustReplaceCreds &&
        existing &&
        (existing.snapshot || existing.lastCheckedAt || existing.lastError)
          ? {
              snapshot: existing.snapshot,
              lastCheckedAt: existing.lastCheckedAt,
              lastError: existing.lastError
            }
          : null;

      const base = createPersistedBase(id, existing, normalized, input, currentIso);

      if (mode === PROVIDER_MODE_OFFICIAL) {
        return encodeProviderDocument({
          ...base,
          officialPresetId: normalized.officialPresetId,
          currencyOverride: normalized.currencyOverride
        });
      }

      return encodeProviderDocument({
        ...base,
        relayPresetId: normalized.relayPresetId,
        baseUrl: normalized.baseUrl,
        allowInsecureHttp: normalized.allowInsecureHttp,
        currencyOverride: normalized.currencyOverride,
        defaultUnit: normalized.defaultUnit,
        priceMultiplier: normalized.priceMultiplier
      });
    };

    if (input && input.id) {
      savedDoc = await store.updateProviderDoc(id, buildDocument);
    } else {
      savedDoc = await store.putNewProviderDoc(buildDocument(null));
    }

    if (mustReplaceCreds) {
      credentialStore.saveCredentials(id, {
        ...credentialPatch,
        boundTarget: nextTarget,
        replace: true
      });
      refreshCache.delete(id);
      usageHistory.deleteProviderHistory(id);
    } else {
      if (credentialPatch) {
        credentialStore.saveCredentials(id, {
          ...credentialPatch,
          boundTarget: nextTarget
        });
      }
      if (legacyRuntimeSeed) {
        refreshCache.seedIfAbsent(id, legacyRuntimeSeed);
      }
    }

    await notifyProvidersChanged();
    const context = await buildProjectionContext();
    return toRendererProvider(savedDoc, context);
  }

  function isUnavailableDoc(doc) {
    if (doc.mode === PROVIDER_MODE_OFFICIAL) {
      return !getOfficialProviderPreset(doc.officialPresetId);
    }
    return !getRelayProviderPreset(doc.relayPresetId);
  }

  async function setProviderFloatingVisibility(id, visible) {
    const providerId = String(id || "").trim();
    if (!providerId) {
      throw new Error("站点 ID 不能为空");
    }
    if (typeof visible !== "boolean") {
      throw new Error("浮窗展示状态无效");
    }

    let seedCandidate = null;
    const updatedDoc = await store.updateProviderDoc(providerId, (rawDoc) => {
      const doc = decodeProviderDocument(rawDoc);
      const unavailable = isUnavailableDoc(doc);
      if (!unavailable && (doc.snapshot || doc.lastCheckedAt || doc.lastError)) {
        seedCandidate = {
          snapshot: doc.snapshot,
          lastCheckedAt: doc.lastCheckedAt,
          lastError: doc.lastError
        };
      }
      return encodeProviderDocument(
        {
          ...doc,
          showInFloatingWindow: visible,
          updatedAt: new Date(now()).toISOString()
        },
        { includeRuntimeCache: unavailable }
      );
    });
    if (seedCandidate) {
      refreshCache.seedIfAbsent(providerId, seedCandidate);
    }
    await notifyProvidersChanged();
    const context = await buildProjectionContext();
    return toRendererProvider(updatedDoc, context);
  }

  async function updateProviderAlertConfig(id, alertConfig) {
    const providerId = String(id || "").trim();
    if (!providerId) {
      throw new Error("站点 ID 不能为空");
    }
    const normalizedConfig = normalizeProviderAlertConfig(alertConfig);
    let seedCandidate = null;
    const updatedDoc = await store.updateProviderDoc(providerId, (rawDoc) => {
      const doc = decodeProviderDocument(rawDoc);
      const unavailable = isUnavailableDoc(doc);
      if (!unavailable && (doc.snapshot || doc.lastCheckedAt || doc.lastError)) {
        seedCandidate = {
          snapshot: doc.snapshot,
          lastCheckedAt: doc.lastCheckedAt,
          lastError: doc.lastError
        };
      }
      return encodeProviderDocument(
        {
          ...doc,
          alertConfig: normalizedConfig,
          updatedAt: new Date(now()).toISOString()
        },
        { includeRuntimeCache: unavailable }
      );
    });
    if (seedCandidate) {
      refreshCache.seedIfAbsent(providerId, seedCandidate);
    }
    await notifyProvidersChanged();
    const context = await buildProjectionContext();
    return toRendererProvider(updatedDoc, context);
  }

  async function snoozeProviderAlert(id, hours) {
    const providerId = String(id || "").trim();
    await store.getProviderDoc(providerId);
    alertTracker.snoozeProvider(providerId, hours ?? 24);
    await notifyProvidersChanged();
    return getProvider(providerId);
  }

  async function clearProviderAlertSnooze(id) {
    const providerId = String(id || "").trim();
    await store.getProviderDoc(providerId);
    alertTracker.clearProviderSnooze(providerId);
    await notifyProvidersChanged();
    return getProvider(providerId);
  }

  function toOfficialCredentialPayload(merged) {
    return merged.secondary ? { primary: merged.primary, secondary: merged.secondary } : merged.primary;
  }

  async function testRelayProvider(input) {
    requireUtools();
    const id = input && input.id ? String(input.id).trim() : "";
    const existing = id ? decodeProviderDocument(await store.getProviderDoc(id)) : null;
    if (existing && existing.mode !== PROVIDER_MODE_RELAY) {
      throw new Error("当前站点不是中转站模式");
    }

    const normalized = normalizeRelayProviderInput(input, { isUpdate: true });
    const targetKey = buildRelayTargetKey(normalized.relayPresetId, normalized.baseUrl, {
      allowInsecureHttp: normalized.allowInsecureHttp
    });
    const confirmedTarget = String((input && input.confirmedTarget) || "").trim();
    if (!confirmedTarget || confirmedTarget !== targetKey) {
      throw new Error("请先确认中转站类型与站点地址后再测试");
    }

    const credentialPatch = extractCredentialPatch(input, normalized);
    const existingTarget = existing ? getProviderTargetKey(existing) : "";
    const storedCreds = id
      ? typeof credentialStore.getCredentialRecord === "function"
        ? credentialStore.getCredentialRecord(id)
        : credentialStore.getCredentials(id)
      : { primary: "", secondary: "", boundTarget: "" };
    const canReuseStored = Boolean(
      existing &&
        existingTarget &&
        existingTarget === targetKey &&
        (!storedCreds.boundTarget || storedCreds.boundTarget === targetKey)
    );

    const credentials = canReuseStored
      ? credentialStore.mergeCredentials(id, credentialPatch, targetKey)
      : {
          primary: credentialPatch.primary,
          secondary: credentialPatch.clearSecondary ? "" : credentialPatch.secondary
        };

    if (!credentials.primary) {
      const preset = getRelayProviderPreset(normalized.relayPresetId);
      throw new Error(
        existing && !canReuseStored
          ? "中转站类型或站点地址已变更，请重新填写 API Key 后再测试"
          : `请填写${(preset && preset.credentialLabel) || "API Key"}`
      );
    }

    const snapshot = await executeRelayProvider(
      normalized.relayPresetId,
      normalized.baseUrl,
      toOfficialCredentialPayload(credentials),
      (config) => requestJson(config, REQUEST_TIMEOUT_MS, { sanitizeErrors: true }),
      normalized
    );
    return projectQuotaSnapshot(snapshot, normalized);
  }

  async function testOfficialProvider(input) {
    requireUtools();
    const id = input && input.id ? String(input.id).trim() : "";
    const existing = id ? decodeProviderDocument(await store.getProviderDoc(id)) : null;
    if (existing && existing.mode !== PROVIDER_MODE_OFFICIAL) {
      throw new Error("当前站点不是预设平台");
    }

    const normalized = normalizeOfficialProviderInput(input, { isUpdate: Boolean(existing) });
    if (existing && existing.officialPresetId !== normalized.officialPresetId) {
      throw new Error("预设平台不能在编辑时切换");
    }
    const targetKey = `official:${normalized.officialPresetId}`;
    const merged = credentialStore.mergeCredentials(
      id,
      extractCredentialPatch(input, normalized),
      targetKey
    );
    const snapshot = await executeOfficialProvider(
      normalized.officialPresetId,
      toOfficialCredentialPayload(merged),
      (config) => requestJson(config, REQUEST_TIMEOUT_MS, { sanitizeErrors: true }),
      normalized
    );
    return projectQuotaSnapshot(snapshot, normalized);
  }

  async function deleteProvider(id) {
    requireUtools();
    const deletion = await store.deleteProviderDoc(id);
    if (deletion.removeError) {
      console.warn("[quota-dock] 删除标记已保存，但物理清理站点文档失败", deletion.removeError);
    }

    try {
      await credentialStore.deleteCredentials(id);
    } catch (error) {
      console.warn("[quota-dock] 删除站点后清理 API Key 失败", error);
    }

    refreshCache.delete(id);
    alertTracker.deleteProviderState(id);
    usageHistory.deleteProviderHistory(id);

    await notifyProvidersChanged();
    return true;
  }

  function persistRefreshResult(id, checkedAt, patch) {
    return refreshCache.setResult(id, checkedAt, patch);
  }

  async function emitAlertsForProviders(providers) {
    const valid = (Array.isArray(providers) ? providers : []).filter(Boolean);
    if (!valid.length) {
      return { notifications: [], messages: [] };
    }
    const globalSettings = await getAlertSettings();
    const result = alertTracker.processBatchAlerts(valid, globalSettings);
    if (result.messages.length) {
      setFocusIntent({ filter: "alerts", source: "notification" });
      for (const message of result.messages) {
        try {
          onNotify(message, "quota-inquiry");
        } catch (error) {
          console.warn("[quota-dock] 发送低额度通知失败", error);
        }
      }
    }
    return result;
  }

  async function performProviderRefresh(id) {
    requireUtools();
    const rawDoc = await store.getProviderDoc(id);
    const doc = decodeProviderDocument(rawDoc);
    const context = await buildProjectionContext();
    const provider = toRendererProvider(rawDoc, context);
    if (!provider.officialPresetAvailable || !provider.relayPresetAvailable) {
      return provider;
    }

    const creds =
      typeof credentialStore.getCredentialRecord === "function"
        ? credentialStore.getCredentialRecord(id)
        : credentialStore.getCredentials(id);
    const checkedAtMs = now();
    const checkedAt = new Date(checkedAtMs).toISOString();
    const targetKey = getProviderTargetKey(doc);

    if (!creds.primary) {
      const entry = persistRefreshResult(id, checkedAt, { lastError: "缺少 API Key" });
      const updated = toRendererProvider(rawDoc, {
        ...context,
        nowMs: checkedAtMs,
        refreshCacheMap: { ...context.refreshCacheMap, [id]: entry }
      });
      alertTracker.recordRefreshOutcome(updated);
      return updated;
    }

    if (creds.boundTarget && targetKey && creds.boundTarget !== targetKey) {
      const entry = persistRefreshResult(id, checkedAt, {
        lastError: "站点目标与已绑定凭据不一致，请编辑重新填写密钥"
      });
      const updated = toRendererProvider(rawDoc, {
        ...context,
        nowMs: checkedAtMs,
        refreshCacheMap: { ...context.refreshCacheMap, [id]: entry }
      });
      alertTracker.recordRefreshOutcome(updated);
      return updated;
    }

    const preset =
      provider.mode === PROVIDER_MODE_OFFICIAL
        ? getOfficialProviderPreset(provider.officialPresetId)
        : getRelayProviderPreset(provider.relayPresetId);
    const summary = preset
      ? normalizePresetSummary(
          provider.mode === PROVIDER_MODE_OFFICIAL
            ? getOfficialProviderPresetSummary(preset)
            : getRelayProviderPresetSummary(preset)
        )
      : null;
    if (summary && summary.secondaryCredential && summary.secondaryCredential.required && !creds.secondary) {
      const entry = persistRefreshResult(id, checkedAt, {
        lastError: `缺少${summary.secondaryCredential.label || "辅助凭证"}`
      });
      const updated = toRendererProvider(rawDoc, {
        ...context,
        nowMs: checkedAtMs,
        refreshCacheMap: { ...context.refreshCacheMap, [id]: entry }
      });
      alertTracker.recordRefreshOutcome(updated);
      return updated;
    }

    try {
      const snapshot =
        provider.mode === PROVIDER_MODE_OFFICIAL
          ? await executeOfficialProvider(
              provider.officialPresetId,
              toOfficialCredentialPayload(creds),
              (config) => requestJson(config, REQUEST_TIMEOUT_MS, { sanitizeErrors: true }),
              provider
            )
          : await executeRelayProvider(
              provider.relayPresetId,
              provider.baseUrl,
              toOfficialCredentialPayload(creds),
              (config) => requestJson(config, REQUEST_TIMEOUT_MS, { sanitizeErrors: true }),
              provider
            );

      const entry = persistRefreshResult(id, checkedAt, {
        snapshot,
        lastError: ""
      });
      const updated = toRendererProvider(rawDoc, {
        ...context,
        nowMs: checkedAtMs,
        refreshCacheMap: { ...context.refreshCacheMap, [id]: entry }
      });
      alertTracker.recordRefreshOutcome(updated);
      usageHistory.recordProviderSnapshot(updated, checkedAtMs);
      updated.usageTrend = usageHistory.getUsageTrend(updated, checkedAtMs);
      return updated;
    } catch (error) {
      const entry = persistRefreshResult(id, checkedAt, {
        lastError: safeErrorMessage(error)
      });
      const updated = toRendererProvider(rawDoc, {
        ...context,
        nowMs: checkedAtMs,
        refreshCacheMap: { ...context.refreshCacheMap, [id]: entry }
      });
      alertTracker.recordRefreshOutcome(updated);
      // Re-evaluate after consecutiveErrorCount incremented.
      const reEvaluated = evaluateProviderAlerts(updated, {
        globalSettings: context.globalSettings,
        nowMs: checkedAtMs,
        stateMap: alertTracker.readState()
      });
      updated.alerts = reEvaluated.alerts;
      updated.alertState = reEvaluated.alertState;
      updated.activeAlertCount = reEvaluated.activeAlertCount;
      return updated;
    }
  }

  function refreshProviderInternal(id) {
    const providerId = String(id || "").trim();
    if (!providerId) {
      return Promise.reject(new Error("站点 ID 不能为空"));
    }

    const existingFlight = providerRefreshFlights.get(providerId);
    if (existingFlight) {
      return existingFlight;
    }

    const flight = performProviderRefresh(providerId).finally(() => {
      if (providerRefreshFlights.get(providerId) === flight) {
        providerRefreshFlights.delete(providerId);
      }
    });
    providerRefreshFlights.set(providerId, flight);
    return flight;
  }

  function refreshProvider(id) {
    const providerId = String(id || "").trim();
    if (!providerId) {
      return Promise.reject(new Error("站点 ID 不能为空"));
    }

    const existingNotification = providerRefreshNotifications.get(providerId);
    if (existingNotification) {
      return existingNotification;
    }

    const notifiedFlight = (async () => {
      const provider = await refreshProviderInternal(providerId);
      await emitAlertsForProviders([provider]);
      await notifyProvidersChanged();
      return provider;
    })().finally(() => {
      if (providerRefreshNotifications.get(providerId) === notifiedFlight) {
        providerRefreshNotifications.delete(providerId);
      }
    });
    providerRefreshNotifications.set(providerId, notifiedFlight);
    return notifiedFlight;
  }

  function selectRefreshDocs(docs, scope, providerIds) {
    if (scope === "all" || scope === "due") {
      const currentTime = now();
      const cachedMap = refreshCache.readAll();
      return docs.filter((rawDoc) => {
        const doc = decodeProviderDocument(rawDoc);
        if (doc.mode === PROVIDER_MODE_OFFICIAL && !getOfficialProviderPreset(doc.officialPresetId)) {
          return false;
        }
        if (doc.mode === PROVIDER_MODE_RELAY && !getRelayProviderPreset(doc.relayPresetId)) {
          return false;
        }
        if (scope === "all") {
          return true;
        }
        const id = store.idFromDoc(rawDoc);
        const runtime = resolveRuntimeState(id, doc, cachedMap);
        return shouldRefreshProvider(
          {
            lastCheckedAt: runtime.lastCheckedAt,
            refreshIntervalMinutes: doc.refreshIntervalMinutes
          },
          currentTime
        );
      });
    }

    const ids = Array.isArray(providerIds) ? providerIds : [];
    const docsById = new Map(docs.map((doc) => [store.idFromDoc(doc), doc]));
    const unknownIds = ids.filter((id) => !docsById.has(id));
    if (unknownIds.length) {
      throw new Error(`未知站点 ID：${unknownIds.join(", ")}`);
    }
    return ids.map((id) => docsById.get(id));
  }

  async function refreshBatch(scope, providerIds, ctx) {
    const docs = selectRefreshDocs(await store.listProviderDocs(), scope, providerIds);
    const items = docs.map((doc) => ({
      id: store.idFromDoc(doc),
      name: String((doc && doc.name) || "未命名站点").trim() || "未命名站点"
    }));
    const taskResults = await runBoundedTasks(items, (item) => refreshProviderInternal(item.id), {
      concurrency: DEFAULT_REFRESH_CONCURRENCY,
      onProgress: async ({ progress, total, item, result }) => {
        if (!ctx || typeof ctx.sendProgress !== "function") {
          return;
        }
        const outcome = createRefreshOutcome(result, {
          nowMs: now(),
          staleAfterMinutes: DEFAULT_STALE_AFTER_MINUTES
        });
        const message = outcome.success ? `已刷新站点：${item.name}` : `站点刷新未成功：${item.name}`;
        await ctx.sendProgress({ progress, total, message: message.slice(0, 2000) });
      }
    });

    if (items.length) {
      const refreshedProviders = taskResults
        .filter((result) => result && result.fulfilled && result.value)
        .map((result) => result.value);
      await emitAlertsForProviders(refreshedProviders);
      await notifyProvidersChanged();
    }
    return createRefreshBatch(scope, taskResults, {
      nowMs: now(),
      staleAfterMinutes: DEFAULT_STALE_AFTER_MINUTES
    });
  }

  async function refreshDueProviders() {
    await refreshBatch("due");
    return listProviders();
  }

  async function refreshAll() {
    await refreshBatch("all");
    return listProviders();
  }

  return {
    getSyncState,
    listOfficialProviderPresets: listPresetSummaries,
    listRelayProviderPresets: listRelayPresetSummaries,
    listProviders,
    getProvider,
    saveProvider,
    setProviderFloatingVisibility,
    updateProviderAlertConfig,
    getAlertSettings,
    saveAlertSettings,
    snoozeProviderAlert,
    clearProviderAlertSnooze,
    getUsageHistory: usageHistory.getProviderSamples,
    setFocusIntent,
    getFocusIntent,
    consumeFocusIntent,
    testRelayProvider,
    testOfficialProvider,
    deleteProvider,
    refreshProvider,
    refreshDueProviders,
    refreshAll,
    refreshBatch
  };
}

module.exports = {
  API_KEY_PREFIX,
  getProviderTargetKey,
  createQuotaService
};
