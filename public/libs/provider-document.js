"use strict";

const {
  DEFAULT_PRICE_MULTIPLIER,
  DEFAULT_UNIT,
  PROVIDER_MODE_OFFICIAL,
  PROVIDER_MODE_RELAY,
  clampRefreshInterval,
  normalizeQuotaSnapshot
} = require("./quota-core.js");
const { normalizeProviderAlertConfig } = require("./quota-alerts.js");

const PROVIDER_SCHEMA_VERSION = 3;
const LEGACY_INVALID_MESSAGE = "历史额度记录标记为无效";
const INVALID_SNAPSHOT_MESSAGE = "额度快照数据损坏";

function stringValue(value, fallback) {
  const text = String(value === undefined || value === null ? "" : value).trim();
  return text || fallback;
}

function finiteNumberOrNull(value) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "number" && typeof value !== "string") {
    return null;
  }
  if (typeof value === "string" && !value.trim()) {
    return null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function positiveNumberOrNull(value) {
  const number = finiteNumberOrNull(value);
  return number !== null && number > 0 ? number : null;
}

function combineErrors(...messages) {
  return [...new Set(messages.map((message) => String(message || "").trim()).filter(Boolean))].join("；");
}

function decodeLegacyMode(value) {
  const mode = String(value || "").trim().toLowerCase();

  if (!mode || mode === "standard" || mode === "advanced" || mode === PROVIDER_MODE_RELAY) {
    return { mode: PROVIDER_MODE_RELAY, error: "" };
  }
  if (mode === PROVIDER_MODE_OFFICIAL) {
    return { mode: PROVIDER_MODE_OFFICIAL, error: "" };
  }

  return {
    mode: PROVIDER_MODE_RELAY,
    error: `未知站点模式：${mode}`
  };
}

function normalizeStoredSnapshot(snapshot, defaultUnit) {
  return normalizeQuotaSnapshot(snapshot, { defaultUnit: defaultUnit || DEFAULT_UNIT });
}

function legacyScalarSnapshot(doc, defaultUnit) {
  const remaining = finiteNumberOrNull(doc.lastBalance);
  const used = finiteNumberOrNull(doc.lastUsed);
  const limit = finiteNumberOrNull(doc.lastLimit);

  if (remaining === null && used === null && limit === null) {
    return null;
  }

  return normalizeStoredSnapshot(
    {
      primaryMeterId: "balance",
      meters: [
        {
          id: "balance",
          label: "可用额度",
          kind: "balance",
          remaining,
          used,
          limit,
          unit: doc.lastUnit || defaultUnit || DEFAULT_UNIT,
          resetAt: doc.lastResetAt || null,
          aggregate: true
        }
      ]
    },
    defaultUnit
  );
}

function decodeSnapshot(doc, defaultUnit) {
  const rawVersion = finiteNumberOrNull(doc.schemaVersion);
  if (rawVersion !== null && rawVersion >= 2) {
    if (!doc.snapshot) {
      return { snapshot: null, error: "" };
    }
    try {
      return { snapshot: normalizeStoredSnapshot(doc.snapshot, defaultUnit), error: "" };
    } catch {
      return { snapshot: null, error: INVALID_SNAPSHOT_MESSAGE };
    }
  }

  if (doc.snapshot) {
    try {
      return { snapshot: normalizeStoredSnapshot(doc.snapshot, defaultUnit), error: "" };
    } catch {
      // Unversioned documents may contain an incomplete experimental snapshot.
    }
  }

  if (Array.isArray(doc.lastMeters) && doc.lastMeters.length) {
    try {
      return {
        snapshot: normalizeStoredSnapshot(
          { primaryMeterId: doc.lastPrimaryMeterId, meters: doc.lastMeters },
          defaultUnit
        ),
        error: ""
      };
    } catch {
      // v1 mirrored scalar fields are the final recovery source.
    }
  }

  try {
    return { snapshot: legacyScalarSnapshot(doc, defaultUnit), error: "" };
  } catch {
    return { snapshot: null, error: INVALID_SNAPSHOT_MESSAGE };
  }
}

function decodeProviderDocument(rawDocument) {
  const doc = rawDocument && typeof rawDocument === "object" ? rawDocument : {};
  const rawVersion = finiteNumberOrNull(doc.schemaVersion);
  const isLegacyDoc = rawVersion === null || rawVersion < 2;
  const modeResult = decodeLegacyMode(doc.mode);
  const defaultUnit = stringValue(doc.defaultUnit || doc.lastUnit, DEFAULT_UNIT);
  const snapshotResult = decodeSnapshot(doc, defaultUnit);
  const legacyValidityError =
    isLegacyDoc && doc.lastIsValid === false && !doc.lastError ? LEGACY_INVALID_MESSAGE : "";

  const lastError = combineErrors(
    doc.lastError,
    legacyValidityError,
    modeResult.error,
    snapshotResult.error
  );

  const common = {
    _id: stringValue(doc._id, ""),
    ...(doc._rev ? { _rev: doc._rev } : {}),
    schemaVersion: PROVIDER_SCHEMA_VERSION,
    mode: modeResult.mode,
    name: stringValue(doc.name, "未命名站点"),
    manualLimit: positiveNumberOrNull(doc.manualLimit),
    refreshIntervalMinutes: clampRefreshInterval(doc.refreshIntervalMinutes),
    showInFloatingWindow: doc.showInFloatingWindow !== false,
    sortOrder: finiteNumberOrNull(doc.sortOrder),
    group: stringValue(doc.group, "").slice(0, 40),
    alertConfig: normalizeProviderAlertConfig(doc.alertConfig),
    snapshot: snapshotResult.snapshot,
    lastCheckedAt: doc.lastCheckedAt ? String(doc.lastCheckedAt) : null,
    lastError,
    createdAt: stringValue(doc.createdAt || doc.updatedAt, ""),
    updatedAt: stringValue(doc.updatedAt || doc.createdAt, "")
  };

  if (modeResult.mode === PROVIDER_MODE_OFFICIAL) {
    return {
      ...common,
      officialPresetId: stringValue(doc.officialPresetId, ""),
      currencyOverride: stringValue(doc.currencyOverride, "").toUpperCase()
    };
  }

  const priceMultiplier = positiveNumberOrNull(doc.priceMultiplier);

  return {
    ...common,
    relayPresetId: stringValue(doc.relayPresetId, ""),
    baseUrl: stringValue(doc.baseUrl, ""),
    allowInsecureHttp: Boolean(doc.allowInsecureHttp),
    currencyOverride: stringValue(doc.currencyOverride, "").toUpperCase(),
    defaultUnit,
    priceMultiplier: priceMultiplier !== null ? priceMultiplier : DEFAULT_PRICE_MULTIPLIER
  };
}

function encodeProviderDocument(provider, options) {
  const source = decodeProviderDocument({ ...provider, schemaVersion: PROVIDER_SCHEMA_VERSION });
  const includeRuntimeCache = Boolean(options && options.includeRuntimeCache);
  const common = {
    _id: source._id,
    ...(source._rev ? { _rev: source._rev } : {}),
    schemaVersion: PROVIDER_SCHEMA_VERSION,
    mode: source.mode,
    name: source.name,
    manualLimit: source.manualLimit,
    refreshIntervalMinutes: source.refreshIntervalMinutes,
    showInFloatingWindow: source.showInFloatingWindow,
    sortOrder: source.sortOrder,
    group: source.group,
    alertConfig: source.alertConfig,
    ...(includeRuntimeCache
      ? {
          snapshot: source.snapshot,
          lastCheckedAt: source.lastCheckedAt,
          lastError: source.lastError
        }
      : {}),
    createdAt: source.createdAt,
    updatedAt: source.updatedAt
  };

  if (source.mode === PROVIDER_MODE_OFFICIAL) {
    return {
      ...common,
      officialPresetId: source.officialPresetId,
      currencyOverride: source.currencyOverride
    };
  }

  return {
    ...common,
    relayPresetId: source.relayPresetId,
    baseUrl: source.baseUrl,
    allowInsecureHttp: Boolean(source.allowInsecureHttp),
    currencyOverride: source.currencyOverride,
    defaultUnit: source.defaultUnit,
    priceMultiplier: source.priceMultiplier
  };
}

module.exports = {
  PROVIDER_SCHEMA_VERSION,
  LEGACY_INVALID_MESSAGE,
  INVALID_SNAPSHOT_MESSAGE,
  decodeProviderDocument,
  encodeProviderDocument
};
