"use strict";

const { getJsonPathValue } = require("./quota-core.js");

const DEFAULT_HEADERS = { Accept: "application/json" };

function bearerHeaders(apiKey, extraHeaders) {
  return {
    ...DEFAULT_HEADERS,
    Authorization: `Bearer ${apiKey}`,
    ...(extraHeaders || {})
  };
}

function rawAuthorizationHeaders(apiKey, extraHeaders) {
  return {
    ...DEFAULT_HEADERS,
    Authorization: apiKey,
    ...(extraHeaders || {})
  };
}

function keyAuthorizationHeaders(apiKey, extraHeaders) {
  return {
    ...DEFAULT_HEADERS,
    Authorization: `Key ${apiKey}`,
    ...(extraHeaders || {})
  };
}

function apiKeyHeaders(apiKey, extraHeaders, headerName = "x-api-key") {
  return {
    ...DEFAULT_HEADERS,
    [headerName]: apiKey,
    ...(extraHeaders || {})
  };
}

function numberValue(value, label) {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    return null;
  }
  if (typeof value !== "number" && typeof value !== "string") {
    throw new Error(`${label}不是有效数字`);
  }
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new Error(`${label}不是有效数字`);
  }
  return number;
}

function firstValue(source, paths) {
  for (const path of paths) {
    const value = getJsonPathValue(source, path);
    if (value !== undefined && value !== null && value !== "") {
      return value;
    }
  }
  return null;
}

function firstNumber(source, paths, label) {
  return numberValue(firstValue(source, paths), label);
}

function firstString(source, paths, fallback) {
  const value = firstValue(source, paths);
  return value === null ? fallback : String(value).trim() || fallback;
}

function normalizeResetAt(value) {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  if (typeof value !== "number" && typeof value !== "string") {
    return null;
  }

  const text = String(value).trim();
  if (!text) {
    return null;
  }

  const numeric = Number(text);
  if (Number.isFinite(numeric)) {
    if (numeric <= 0) {
      return null;
    }
    const date = new Date(Math.abs(numeric) < 1e12 ? numeric * 1000 : numeric);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function requireNumber(value, label) {
  const number = numberValue(value, label);
  if (number === null) {
    throw new Error(`${label}缺失`);
  }
  return number;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function slug(value, fallback) {
  const result = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return result || fallback;
}

function balanceMeter(id, label, remaining, unit, extra) {
  return {
    id,
    label,
    kind: "balance",
    remaining,
    used: null,
    limit: null,
    unit,
    resetAt: null,
    aggregate: true,
    ...(extra || {})
  };
}

function singleBalanceSnapshot(response, options) {
  const remaining = requireNumber(firstValue(response, options.paths), "余额字段");
  return {
    primaryMeterId: "balance",
    meters: [
      balanceMeter(
        "balance",
        options.label || "可用余额",
        remaining * (options.multiplier || 1),
        options.unit,
        options.extra
      )
    ]
  };
}

function simplePreset(definition) {
  return {
    ...definition,
    async execute(context) {
      const response = await context.requestJson({
        url: definition.url,
        method: definition.method || "GET",
        headers: (definition.headers || bearerHeaders)(context.apiKey)
      });
      return definition.parse(response);
    }
  };
}

module.exports = {
  apiKeyHeaders,
  bearerHeaders,
  keyAuthorizationHeaders,
  rawAuthorizationHeaders,
  numberValue,
  firstValue,
  firstNumber,
  firstString,
  normalizeResetAt,
  requireNumber,
  asArray,
  slug,
  balanceMeter,
  singleBalanceSnapshot,
  simplePreset
};
