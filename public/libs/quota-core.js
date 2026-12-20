"use strict";

const DEFAULT_UNIT = "USD";
const DEFAULT_PRICE_MULTIPLIER = 1;
const DEFAULT_REFRESH_MINUTES = 30;
const MIN_REFRESH_MINUTES = 1;
const MAX_REFRESH_MINUTES = 1440;
const REQUEST_TIMEOUT_MS = 15000;
const PROVIDER_MODE_RELAY = "relay";
const PROVIDER_MODE_OFFICIAL = "official";
const QUOTA_METER_KINDS = new Set(["balance", "quota", "spend"]);

function isNumericInput(value) {
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (typeof value === "string") {
    return Boolean(value.trim()) && Number.isFinite(Number(value));
  }
  return false;
}

function isLoopbackHostname(rawHostname) {
  const host = String(rawHostname || "")
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "");

  if (!host) {
    return false;
  }

  if (host === "localhost" || host.endsWith(".localhost")) {
    return true;
  }

  if (host === "[::1]" || host === "::1") {
    return true;
  }

  if (/^127(?:\.\d{1,3}){3}$/.test(host)) {
    return host
      .split(".")
      .map(Number)
      .every((octet) => octet >= 0 && octet <= 255);
  }

  return false;
}

function isNonLocalHttpUrl(rawValue) {
  const value = String(rawValue || "").trim();
  if (!value) {
    return false;
  }

  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" && Boolean(parsed.hostname) && !isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

function normalizeBaseUrl(rawValue, options) {
  const value = String(rawValue || "").trim();
  const allowInsecureHttp = Boolean(options && options.allowInsecureHttp);

  if (!value) {
    throw new Error("请填写站点地址");
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("站点地址格式不正确");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("站点地址仅支持 http 或 https");
  }

  if (!parsed.hostname) {
    throw new Error("站点地址缺少域名");
  }

  if (parsed.username || parsed.password) {
    throw new Error("站点地址不能包含用户名或密码");
  }

  if (parsed.protocol === "http:" && !isLoopbackHostname(parsed.hostname) && !allowInsecureHttp) {
    throw new Error("非本机站点默认要求使用 HTTPS；如确需访问局域网 HTTP 服务，请在可选设置中开启「允许非本机 HTTP」");
  }

  parsed.hash = "";
  parsed.search = "";
  return parsed.toString().replace(/\/+$/, "");
}

function clampRefreshInterval(value) {
  if (!isNumericInput(value)) {
    return DEFAULT_REFRESH_MINUTES;
  }

  const rounded = Math.round(Number(value));
  return Math.min(MAX_REFRESH_MINUTES, Math.max(MIN_REFRESH_MINUTES, rounded));
}

function normalizeManualLimit(value) {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    return null;
  }

  if (!isNumericInput(value)) {
    throw new Error("备用总额度必须是大于 0 的数字");
  }

  const numberValue = Number(value);
  if (!Number.isFinite(numberValue) || numberValue <= 0) {
    throw new Error("备用总额度必须是大于 0 的数字");
  }

  return numberValue;
}

function normalizePriceMultiplier(value) {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    return DEFAULT_PRICE_MULTIPLIER;
  }

  if (!isNumericInput(value)) {
    throw new Error("价格倍率必须是大于 0 的数字");
  }

  const numberValue = Number(value);
  if (!Number.isFinite(numberValue) || numberValue <= 0) {
    throw new Error("价格倍率必须是大于 0 的数字");
  }

  return numberValue;
}

function normalizeDefaultUnit(value) {
  return String(value || DEFAULT_UNIT).trim() || DEFAULT_UNIT;
}

function normalizeProviderMode(value) {
  const mode = String(value || PROVIDER_MODE_RELAY).trim().toLowerCase();

  if (mode !== PROVIDER_MODE_RELAY && mode !== PROVIDER_MODE_OFFICIAL) {
    throw new Error("站点模式仅支持 relay 或 official");
  }

  return mode;
}

function normalizeCurrencyOverride(value) {
  const unit = String(value || "").trim().toUpperCase();

  if (unit && !/^[A-Z][A-Z0-9._-]{0,11}$/.test(unit)) {
    throw new Error("货币单位格式不正确");
  }

  return unit;
}

function nullableFiniteNumber(value) {
  if (!isNumericInput(value)) {
    return null;
  }

  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : null;
}

function normalizeQuotaMeter(meter, index, fallbackUnit) {
  const source = meter && typeof meter === "object" && !Array.isArray(meter) ? meter : {};
  const id = String(source.id || `meter-${index + 1}`).trim() || `meter-${index + 1}`;
  const kind = QUOTA_METER_KINDS.has(source.kind) ? source.kind : "balance";

  return {
    id,
    label: String(source.label || "可用额度").trim() || "可用额度",
    kind,
    remaining: nullableFiniteNumber(source.remaining),
    used: nullableFiniteNumber(source.used),
    limit: nullableFiniteNumber(source.limit),
    unit: normalizeDefaultUnit(source.unit || fallbackUnit),
    resetAt:
      source.resetAt === undefined || source.resetAt === null || source.resetAt === ""
        ? null
        : String(source.resetAt),
    aggregate: Boolean(source.aggregate)
  };
}

function normalizeQuotaSnapshot(snapshot, options) {
  const source = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot : {};
  const settings = options || {};
  const fallbackUnit = normalizeDefaultUnit(settings.defaultUnit);
  const currencyOverride = normalizeCurrencyOverride(settings.currencyOverride);
  const manualLimit = normalizeManualLimit(settings.manualLimit);
  const rawMeters = Array.isArray(source.meters) ? source.meters : [];
  const seenIds = new Set();
  const meters = rawMeters.map((meter, index) => {
    const normalized = normalizeQuotaMeter(meter, index, fallbackUnit);
    let id = normalized.id;
    let suffix = 2;

    while (seenIds.has(id)) {
      id = `${normalized.id}-${suffix}`;
      suffix += 1;
    }
    seenIds.add(id);
    normalized.id = id;
    return normalized;
  });

  if (!meters.length) {
    throw new Error("额度响应中没有可展示的数据");
  }

  const requestedPrimaryId = String(source.primaryMeterId || "").trim();
  const primary = meters.find((meter) => meter.id === requestedPrimaryId) || meters[0];

  for (const meter of meters) {
    if (currencyOverride && (meter.id === primary.id || meter.kind === "balance" || meter.kind === "spend")) {
      meter.unit = currencyOverride;
    }
  }

  if (manualLimit !== null && primary.limit === null) {
    primary.limit = manualLimit;
  }

  for (const meter of meters) {
    if (meter.limit !== null) {
      if (meter.remaining === null && meter.used !== null) {
        meter.remaining = meter.limit - meter.used;
      } else if (meter.used === null && meter.remaining !== null) {
        meter.used = Math.max(0, meter.limit - meter.remaining);
      }
    }
  }

  if (primary.remaining === null && primary.used === null) {
    throw new Error("主要额度缺少可用或已用数值");
  }

  return {
    primaryMeterId: primary.id,
    meters
  };
}

function getPrimaryQuotaMeter(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.meters) || !snapshot.meters.length) {
    return null;
  }

  return snapshot.meters.find((meter) => meter.id === snapshot.primaryMeterId) || snapshot.meters[0];
}

function meterRemainingPercent(meter) {
  if (!meter) {
    return null;
  }

  const limit = nullableFiniteNumber(meter.limit);
  if (limit === null || limit <= 0) {
    return null;
  }

  const remaining = nullableFiniteNumber(meter.remaining);
  const used = nullableFiniteNumber(meter.used);
  const remainingValue = remaining === null && used !== null ? limit - used : remaining;

  if (remainingValue === null) {
    return null;
  }

  return Math.max(0, Math.min(100, (remainingValue / limit) * 100));
}

function projectQuotaMeter(meter, index, fallbackUnit) {
  const normalized = normalizeQuotaMeter(meter, index, fallbackUnit);
  return {
    ...normalized,
    remainingPercent: meterRemainingPercent(normalized)
  };
}

function projectQuotaSnapshot(snapshot, options) {
  if (!snapshot) {
    return null;
  }

  const normalized = normalizeQuotaSnapshot(snapshot, options);
  return {
    primaryMeterId: normalized.primaryMeterId,
    meters: normalized.meters.map((meter, index) =>
      projectQuotaMeter(meter, index, options && options.defaultUnit)
    )
  };
}

function getProviderStatus(provider) {
  const source = provider && typeof provider === "object" ? provider : {};

  if (source.mode === PROVIDER_MODE_OFFICIAL && source.officialPresetAvailable === false) {
    return "unavailable";
  }
  if (source.mode === PROVIDER_MODE_RELAY && source.relayPresetAvailable === false) {
    return "unavailable";
  }
  const configured =
    typeof source.credentialConfigured === "boolean"
      ? source.credentialConfigured
      : Boolean(source.hasApiKey);
  if (!configured) {
    return "unconfigured";
  }
  if (source.lastError) {
    return "error";
  }
  if (!source.lastCheckedAt) {
    return "pending";
  }
  return "ok";
}

function normalizeBodyForJson(body) {
  return String(body || "").replace(/^\uFEFF/, "").trim();
}

function findBracketEnd(path, startIndex) {
  let quote = "";
  let escaped = false;

  for (let index = startIndex; index < path.length; index += 1) {
    const character = path[index];

    if (escaped) {
      escaped = false;
      continue;
    }

    if (character === "\\") {
      escaped = true;
      continue;
    }

    if (quote) {
      if (character === quote) {
        quote = "";
      }
      continue;
    }

    if (character === "\"" || character === "'") {
      quote = character;
      continue;
    }

    if (character === "]") {
      return index;
    }
  }

  return -1;
}

function parseBracketPathSegment(rawSegment) {
  const segment = rawSegment.trim();

  if (!segment) {
    throw new Error("JSON 路径包含空片段");
  }

  if (/^(0|[1-9]\d*)$/.test(segment)) {
    return Number(segment);
  }

  if (segment.startsWith("\"") && segment.endsWith("\"")) {
    try {
      return JSON.parse(segment);
    } catch {
      throw new Error("JSON 路径字符串片段格式不正确");
    }
  }

  if (segment.startsWith("'") && segment.endsWith("'")) {
    return segment.slice(1, -1).replace(/\\'/g, "'");
  }

  return segment;
}

function parseJsonPath(path) {
  let text = String(path || "").trim();
  const segments = [];
  let index = 0;

  if (!text || text === "$") {
    return segments;
  }

  if (text.startsWith("$.")) {
    text = text.slice(2);
  } else if (text.startsWith("$")) {
    text = text.slice(1);
  }

  while (index < text.length) {
    const character = text[index];

    if (character === ".") {
      index += 1;
      continue;
    }

    if (character === "[") {
      const endIndex = findBracketEnd(text, index + 1);
      if (endIndex === -1) {
        throw new Error("JSON 路径缺少 ]");
      }

      segments.push(parseBracketPathSegment(text.slice(index + 1, endIndex)));
      index = endIndex + 1;
      continue;
    }

    const startIndex = index;
    while (index < text.length && text[index] !== "." && text[index] !== "[") {
      index += 1;
    }

    const segment = text.slice(startIndex, index);
    if (!segment) {
      throw new Error("JSON 路径包含空片段");
    }
    segments.push(segment);
  }

  return segments;
}

function getJsonPathValue(source, path) {
  const segments = parseJsonPath(path);
  let current = source;

  for (const segment of segments) {
    if (current === null || current === undefined) {
      return undefined;
    }

    if (typeof segment === "number") {
      if (!Array.isArray(current)) {
        return undefined;
      }
      current = current[segment];
      continue;
    }

    if (typeof current !== "object" || !Object.prototype.hasOwnProperty.call(current, segment)) {
      return undefined;
    }

    current = current[segment];
  }

  return current;
}

function shouldRefreshProvider(provider, nowMs) {
  if (!provider || !provider.lastCheckedAt) {
    return true;
  }

  const lastCheckedAt = Date.parse(provider.lastCheckedAt);
  if (!Number.isFinite(lastCheckedAt)) {
    return true;
  }

  const interval = clampRefreshInterval(provider.refreshIntervalMinutes);
  return lastCheckedAt + interval * 60 * 1000 <= nowMs;
}

function safeErrorMessage(error) {
  if (!error) {
    return "未知错误";
  }

  const message = error instanceof Error ? error.message : String(error);
  return message.trim() || "未知错误";
}

function summarizeResponseBody(body, maxLength) {
  const limit = Number.isFinite(Number(maxLength)) ? Number(maxLength) : 1000;
  const text = String(body || "").trim();

  if (!text) {
    return "空响应";
  }

  return text.length > limit ? `${text.slice(0, limit)}...` : text;
}

function createResponseErrorMessage(message, detail) {
  const safeDetail = detail || {};
  return [
    message,
    `URL: ${safeDetail.url || "未知"}`,
    `Status: ${safeDetail.statusCode || "未知状态"}`,
    `Content-Type: ${safeDetail.contentType || "未提供"}`,
    `Body: ${summarizeResponseBody(safeDetail.body)}`
  ].join("\n");
}

module.exports = {
  DEFAULT_UNIT,
  DEFAULT_PRICE_MULTIPLIER,
  DEFAULT_REFRESH_MINUTES,
  MIN_REFRESH_MINUTES,
  MAX_REFRESH_MINUTES,
  REQUEST_TIMEOUT_MS,
  PROVIDER_MODE_RELAY,
  PROVIDER_MODE_OFFICIAL,
  isNumericInput,
  isLoopbackHostname,
  isNonLocalHttpUrl,
  normalizeBaseUrl,
  clampRefreshInterval,
  normalizeProviderMode,
  normalizeCurrencyOverride,
  normalizeManualLimit,
  normalizePriceMultiplier,
  normalizeDefaultUnit,
  normalizeQuotaMeter,
  normalizeQuotaSnapshot,
  getPrimaryQuotaMeter,
  meterRemainingPercent,
  projectQuotaMeter,
  projectQuotaSnapshot,
  getProviderStatus,
  parseJsonPath,
  getJsonPathValue,
  normalizeBodyForJson,
  summarizeResponseBody,
  createResponseErrorMessage,
  shouldRefreshProvider,
  safeErrorMessage
};
