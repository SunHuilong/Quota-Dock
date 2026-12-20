"use strict";

const {
  apiKeyHeaders,
  asArray,
  bearerHeaders,
  firstNumber,
  firstString,
  firstValue,
  normalizeResetAt,
  numberValue,
  rawAuthorizationHeaders,
  simplePreset,
  slug
} = require("./official-provider-helpers.js");

const MINIMAX_PERCENT_MATCH_TOLERANCE = 1;

function quotaItemMeter(item, index, prefix, defaultUnit) {
  const label = firstString(
    item,
    ["label", "name", "model_name", "modelName", "model", "type", "quota_type", "quotaType"],
    `额度 ${index + 1}`
  );
  const limit = firstNumber(
    item,
    ["limit", "total", "total_count", "totalCount", "max", "maxValue", "quota"],
    `${label}总额度`
  );
  const used = firstNumber(
    item,
    ["used", "usage", "used_count", "usedCount", "current", "currentValue", "consumed"],
    `${label}已用额度`
  );
  let remaining = firstNumber(
    item,
    ["remaining", "remain", "remains", "remain_count", "remainCount", "left", "available"],
    `${label}剩余额度`
  );
  if (remaining === null && limit !== null && used !== null) {
    remaining = limit - used;
  }
  if (remaining === null && used === null) {
    return null;
  }
  return {
    id: `${prefix}-${slug(label, String(index + 1))}`,
    label,
    kind: "quota",
    remaining,
    used,
    limit,
    unit: firstString(item, ["unit", "unit_name", "unitName"], defaultUnit),
    resetAt: normalizeResetAt(
      firstValue(item, ["reset_at", "resetAt", "end_time", "endTime", "next_reset_time", "nextResetTime"])
    ),
    aggregate: false
  };
}

function findQuotaItems(response) {
  const candidates = [
    response && response.data && response.data.remains,
    response && response.data && response.data.limits,
    response && response.data && response.data.quotas,
    response && response.data && response.data.model_remains,
    response && response.remains,
    response && response.limits,
    response && response.quotas,
    response && response.model_remains,
    response && response.data,
    response
  ];
  return candidates.find(Array.isArray) || [];
}

function percentageNumber(source, paths, label) {
  const value = firstValue(source, paths);
  if (value === null) {
    return null;
  }
  if (typeof value === "string") {
    const stripped = value.trim().replace(/%$/, "").trim();
    if (!stripped) {
      throw new Error(`${label}不是有效数字`);
    }
    return numberValue(stripped, label);
  }
  return numberValue(value, label);
}

function strictResponseNumber(raw) {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : NaN;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return NaN;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

/**
 * Port of MiniMax-AI/cli `resolveQuotaCounts`.
 * Legacy responses report remaining counts in `*_usage_count`, while newer
 * responses may report consumed counts. Reconcile against `remainingPercent`
 * when available; preserve legacy remaining-count semantics otherwise.
 */
function resolveMiniMaxQuotaCounts(reportedCount, total, remainingPercent) {
  if (
    reportedCount === null ||
    total === null ||
    !Number.isFinite(reportedCount) ||
    !Number.isFinite(total) ||
    total <= 0 ||
    reportedCount < 0 ||
    reportedCount > total
  ) {
    return null;
  }

  let remaining = reportedCount;
  if (remainingPercent !== null && Number.isFinite(remainingPercent)) {
    const reportedAsRemaining = (reportedCount / total) * 100;
    const reportedAsUsed = ((total - reportedCount) / total) * 100;
    const remainingDistance = Math.abs(reportedAsRemaining - remainingPercent);
    const usedDistance = Math.abs(reportedAsUsed - remainingPercent);
    const closestDistance = Math.min(remainingDistance, usedDistance);

    if (closestDistance > MINIMAX_PERCENT_MATCH_TOLERANCE) {
      return null;
    }
    if (usedDistance < remainingDistance) {
      remaining = total - reportedCount;
    }
  }

  return {
    used: total - remaining,
    remaining,
    total
  };
}

function isMiniMaxUnavailablePlan(item) {
  const intervalTotal = firstNumber(item, ["current_interval_total_count"], "滚动窗口总额度");
  const weeklyTotal = firstNumber(item, ["current_weekly_total_count"], "每周总额度");
  const intervalStatus = firstNumber(item, ["current_interval_status"], "滚动窗口状态");
  const weeklyStatus = firstNumber(item, ["current_weekly_status"], "每周状态");
  return (
    intervalTotal === 0 &&
    weeklyTotal === 0 &&
    intervalStatus === 3 &&
    weeklyStatus === 3
  );
}

function miniMaxBoostLabelSuffix(item, isWeekly, label) {
  if (!isWeekly) {
    return "";
  }
  const boostPermille = firstNumber(item, ["weekly_boost_permille", "weeklyBoostPermille"], `${label}加成倍率`);
  if (boostPermille === null || boostPermille <= 0 || boostPermille === 1000) {
    return "";
  }
  const multiplier = Number((boostPermille / 1000).toFixed(2));
  return `（${multiplier}x 加成）`;
}

function miniMaxModelWindowMeter(item, itemIndex, window) {
  const model = firstString(item, ["model_name", "modelName", "model"], `模型 ${itemIndex + 1}`);
  const isWeekly = window === "weekly";
  const baseLabel = `${model} · ${isWeekly ? "每周额度" : "滚动窗口额度"}`;
  const total = firstNumber(
    item,
    [isWeekly ? "current_weekly_total_count" : "current_interval_total_count"],
    `${baseLabel}总额度`
  );
  const reportedCount = firstNumber(
    item,
    [isWeekly ? "current_weekly_usage_count" : "current_interval_usage_count"],
    `${baseLabel}已用额度`
  );
  const remainingPercent = percentageNumber(
    item,
    [isWeekly ? "current_weekly_remaining_percent" : "current_interval_remaining_percent"],
    `${baseLabel}剩余比例`
  );
  const status = firstNumber(
    item,
    [isWeekly ? "current_weekly_status" : "current_interval_status"],
    `${baseLabel}状态`
  );
  const resetAt = normalizeResetAt(
    firstValue(item, [isWeekly ? "weekly_end_time" : "end_time", isWeekly ? "weeklyEndTime" : "endTime"])
  );
  const id = `plan-${slug(model, String(itemIndex + 1))}-${window}`;
  const boostSuffix = miniMaxBoostLabelSuffix(item, isWeekly, baseLabel);

  // Upstream only treats weekly status === 3 as unlimited (after filtering unavailable plans).
  if (isWeekly && status === 3) {
    return {
      id,
      label: `${baseLabel}（无限额度）`,
      kind: "quota",
      remaining: null,
      used: reportedCount === null ? 0 : reportedCount,
      limit: null,
      unit: "次",
      resetAt,
      aggregate: false
    };
  }

  if (total !== null && total > 0) {
    if (reportedCount !== null) {
      const resolved = resolveMiniMaxQuotaCounts(reportedCount, total, remainingPercent);
      if (resolved) {
        return {
          id,
          label: `${baseLabel}${boostSuffix}`,
          kind: "quota",
          remaining: resolved.remaining,
          used: resolved.used,
          limit: resolved.total,
          unit: "次",
          resetAt,
          aggregate: false
        };
      }
      if (remainingPercent !== null) {
        const clampedRemaining = Math.max(0, Math.min(100, remainingPercent));
        return {
          id,
          label: `${baseLabel}${boostSuffix}`,
          kind: "quota",
          remaining: clampedRemaining,
          used: Math.max(0, 100 - clampedRemaining),
          limit: 100,
          unit: "%",
          resetAt,
          aggregate: false
        };
      }
      return null;
    }

    if (remainingPercent !== null) {
      const clampedRemaining = Math.max(0, Math.min(100, remainingPercent));
      const remaining = Math.max(0, total * (clampedRemaining / 100));
      return {
        id,
        label: `${baseLabel}${boostSuffix}`,
        kind: "quota",
        remaining,
        used: Math.max(0, total - remaining),
        limit: total,
        unit: "次",
        resetAt,
        aggregate: false
      };
    }

    return null;
  }

  // Zero-total or missing-total buckets with explicit remaining_percent emit a % meter;
  // empty zero-total buckets without percent are skipped instead of emitting 0/0 次.
  if (remainingPercent !== null) {
    const clampedRemaining = Math.max(0, Math.min(100, remainingPercent));
    return {
      id,
      label: `${baseLabel}${boostSuffix}`,
      kind: "quota",
      remaining: clampedRemaining,
      used: Math.max(0, 100 - clampedRemaining),
      limit: 100,
      unit: "%",
      resetAt,
      aggregate: false
    };
  }

  return null;
}

function miniMaxModelMeters(response) {
  const items = [
    response && response.model_remains,
    response && response.data && response.data.model_remains
  ].find(Array.isArray) || [];
  return items.flatMap((item, index) => {
    if (!item || typeof item !== "object" || isMiniMaxUnavailablePlan(item)) {
      return [];
    }
    return [miniMaxModelWindowMeter(item, index, "interval"), miniMaxModelWindowMeter(item, index, "weekly")].filter(Boolean);
  });
}

function miniMaxTimeRangeResetAt(item) {
  const explicit = normalizeResetAt(firstValue(item, ["end_time", "endTime", "reset_at", "resetAt"]));
  if (explicit) {
    return explicit;
  }

  const range = firstString(item, ["time_range", "timeRange"], "");
  const separator = range.lastIndexOf(" - ");
  if (separator < 0) {
    return null;
  }
  let end = range.slice(separator + 3).trim();
  if (!/^\d{4}[/-]\d{1,2}[/-]\d{1,2}/.test(end)) {
    return null;
  }

  const utcMatch = end.match(/\s*\(UTC([+-])(\d{1,2})(?::?(\d{2}))?\)$/i);
  if (utcMatch) {
    const [, sign, hours, minutes = "00"] = utcMatch;
    end = end.replace(utcMatch[0], `${sign}${hours.padStart(2, "0")}:${minutes}`);
  } else if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(end)) {
    return null;
  }
  return normalizeResetAt(end.replace(/\//g, "-").replace(" ", "T"));
}

function miniMaxServiceMeter(item, index) {
  const service = firstString(item, ["service_type", "serviceType", "name"], `服务 ${index + 1}`);
  const window = firstString(item, ["window_type", "windowType"], "");
  const rawLimit = firstValue(item, ["limit", "total"]);
  const rawStatus = firstString(item, ["status"], "").toLowerCase();
  const unlimited = /unlimited|无限/.test(String(rawLimit || "").toLowerCase()) || rawStatus === "unlimited";
  let limit = unlimited ? null : firstNumber(item, ["limit", "total"], `${service}总额度`);
  let used = firstNumber(item, ["usage", "used"], `${service}已用额度`);
  const percent = percentageNumber(item, ["percent", "percentage"], `${service}已用比例`);

  if (!unlimited && used === null && limit !== null && percent !== null) {
    used = limit * (percent / 100);
  }
  if (!unlimited && limit === null && used !== null && percent !== null && percent > 0) {
    limit = used / (percent / 100);
  }
  const remaining = unlimited || limit === null || used === null ? null : Math.max(0, limit - used);
  if (used === null && remaining === null) {
    return null;
  }

  const label = window ? `${service} · ${window}` : service;
  return {
    id: `plan-service-${slug(`${service}-${window}`, String(index + 1))}`,
    label: unlimited ? `${label}（无限额度）` : label,
    kind: "quota",
    remaining,
    used: used === null && unlimited ? 0 : used,
    limit,
    unit: "次",
    resetAt: miniMaxTimeRangeResetAt(item),
    aggregate: false
  };
}

function miniMaxServiceMeters(response) {
  const items = [
    response && response.data && response.data.services,
    response && response.services
  ].find(Array.isArray) || [];
  return items.map(miniMaxServiceMeter).filter(Boolean);
}

function parseMiniMaxPlan(response) {
  const statusCode = strictResponseNumber(response && response.base_resp && response.base_resp.status_code);
  if (statusCode !== null && statusCode !== 0) {
    throw new Error("MiniMax 套餐查询未成功，请检查凭证与套餐状态");
  }
  const meters = miniMaxModelMeters(response);
  if (!meters.length) {
    meters.push(...miniMaxServiceMeters(response));
  }
  if (!meters.length) {
    const hasModelRemains = Array.isArray(response && response.model_remains) ||
      Array.isArray(response && response.data && response.data.model_remains);
    if (!hasModelRemains) {
      meters.push(
        ...findQuotaItems(response)
          .map((item, index) => quotaItemMeter(item, index, "plan", "次"))
          .filter(Boolean)
      );
    }
  }
  if (!meters.length) {
    const single = quotaItemMeter((response && response.data) || response, 0, "plan", "次");
    if (single) {
      meters.push(single);
    }
  }
  if (!meters.length) {
    throw new Error("MiniMax 响应缺少套餐额度信息");
  }
  return { primaryMeterId: meters[0].id, meters };
}

function collectUsageItems(response) {
  if (Array.isArray(response)) {
    return response;
  }
  const data = response && response.data !== undefined ? response.data : response;
  if (Array.isArray(data)) {
    return data;
  }
  if (!data || typeof data !== "object") {
    return [];
  }
  return [data.items, data.list, data.records, data.usage, data.usages, data.limits, data.quotas].find(Array.isArray) || [];
}

function isGlmBusinessFailure(response) {
  if (!response || typeof response !== "object") {
    return false;
  }
  if (response.success === false) {
    return true;
  }
  const code = strictResponseNumber(response.code);
  return code !== null && code !== 200;
}

function shouldRetryGlmWithBearer(response) {
  if (!response || typeof response !== "object") {
    return false;
  }
  if (response.success === false) {
    return true;
  }
  const code = strictResponseNumber(response.code);
  return code === 401 || code === 403;
}

function glmQuotaMeter(item, index) {
  const type = firstString(item, ["type", "quota_type", "quotaType"], "").toUpperCase();
  const unitCode = firstString(item, ["unit"], type === "TOKENS_LIMIT" ? "3" : type === "TIME_LIMIT" ? "5" : "");
  const resetAt = normalizeResetAt(
    firstValue(item, ["reset_at", "resetAt", "end_time", "endTime", "next_reset_time", "nextResetTime"])
  );

  if (type === "TOKENS_LIMIT" && (unitCode === "3" || unitCode === "6")) {
    const percentage = percentageNumber(item, ["percentage"], "Token 已用比例");
    if (percentage !== null) {
      const used = Math.max(0, percentage);
      const window = unitCode === "3" ? "5 小时" : "每周";
      return {
        id: `quota-token-${unitCode === "3" ? "5h" : "weekly"}`,
        label: `Token 额度（${window}）`,
        kind: "quota",
        remaining: Math.max(0, 100 - used),
        used,
        limit: 100,
        unit: "%",
        resetAt,
        aggregate: false
      };
    }
  }

  if (type === "TIME_LIMIT" && unitCode === "5") {
    const limit = firstNumber(item, ["usage", "limit", "total"], "MCP 总额度");
    const used = firstNumber(item, ["currentValue", "current_value", "used"], "MCP 已用额度");
    let remaining = firstNumber(item, ["remaining", "remain"], "MCP 剩余额度");
    if (remaining === null && limit !== null && used !== null) {
      remaining = limit - used;
    }
    if (remaining !== null || used !== null) {
      return {
        id: "quota-mcp-monthly",
        label: "MCP 额度（每月）",
        kind: "quota",
        remaining,
        used,
        limit,
        unit: "次",
        resetAt,
        aggregate: false
      };
    }
    const percentage = percentageNumber(item, ["percentage"], "MCP 已用比例");
    if (percentage !== null) {
      const usedPercent = Math.max(0, percentage);
      return {
        id: "quota-mcp-monthly",
        label: "MCP 额度（每月）",
        kind: "quota",
        remaining: Math.max(0, 100 - usedPercent),
        used: usedPercent,
        limit: 100,
        unit: "%",
        resetAt,
        aggregate: false
      };
    }
  }

  return quotaItemMeter(item, index, "quota", "次");
}

function parseGlmPlan(responses) {
  const quotaResponse = responses && responses.quota ? responses.quota : responses;
  if (isGlmBusinessFailure(quotaResponse)) {
    throw new Error("Coding Plan 额度查询未成功，请检查凭证与套餐状态");
  }
  const meters = findQuotaItems(quotaResponse)
    .map(glmQuotaMeter)
    .filter(Boolean);
  if (!meters.length) {
    const single = glmQuotaMeter((quotaResponse && quotaResponse.data) || quotaResponse, 0);
    if (single) {
      meters.push(single);
    }
  }
  if (!meters.length) {
    throw new Error("Coding Plan 响应缺少额度信息");
  }
  const usageSources = [
    { response: responses && responses.models, prefix: "model", unit: "Tokens" },
    { response: responses && responses.tools, prefix: "tool", unit: "次" }
  ];
  for (const source of usageSources) {
    if (isGlmBusinessFailure(source.response)) {
      continue;
    }
    collectUsageItems(source.response).forEach((item, index) => {
      try {
        const meter = quotaItemMeter(item, index, source.prefix, source.unit);
        if (meter && !meters.some((existing) => existing.id === meter.id)) {
          meters.push(meter);
        }
      } catch {
        // Optional usage details must not invalidate a successful quota query.
      }
    });
  }
  return { primaryMeterId: meters[0].id, meters };
}

async function executeGlmPlan(preset, context) {
  const credential = String(context.apiKey || "").trim();
  const alreadyBearer = /^Bearer\s+/i.test(credential);
  const extraHeaders = { "Accept-Language": "en-US,en", "Content-Type": "application/json" };
  let headers = rawAuthorizationHeaders(credential, extraHeaders);
  const quotaUrl = `${preset.baseUrl}/api/monitor/usage/quota/limit`;
  let quota;

  try {
    quota = await context.requestJson({ url: quotaUrl, method: "GET", headers });
  } catch (error) {
    if (alreadyBearer || !error || ![401, 403].includes(error.statusCode)) {
      throw error;
    }
    headers = bearerHeaders(credential, extraHeaders);
    quota = await context.requestJson({ url: quotaUrl, method: "GET", headers });
  }

  // Zhipu / Z.AI return HTTP 200 with JSON-wrapped `{ code: 401, success: false }` on invalid auth.
  if (!alreadyBearer && shouldRetryGlmWithBearer(quota)) {
    headers = bearerHeaders(credential, extraHeaders);
    quota = await context.requestJson({ url: quotaUrl, method: "GET", headers });
  }

  return parseGlmPlan(quota);
}

function kimiCodeWindowLabel(item, detail, window, index) {
  const explicit = firstString(item, ["name", "title", "scope"], "") || firstString(detail, ["name", "title", "scope"], "");
  if (explicit) {
    return explicit;
  }
  const duration = firstNumber(window, ["duration"], "窗口时长") ??
    firstNumber(item, ["duration"], "窗口时长") ??
    firstNumber(detail, ["duration"], "窗口时长");
  const timeUnit = (
    firstString(window, ["timeUnit", "time_unit"], "") ||
    firstString(item, ["timeUnit", "time_unit"], "") ||
    firstString(detail, ["timeUnit", "time_unit"], "")
  ).toUpperCase();
  if (duration !== null && duration > 0) {
    if (timeUnit.includes("MINUTE")) {
      if (duration >= 60 && duration % 60 === 0) {
        return `${duration / 60} 小时额度`;
      }
      return `${duration} 分钟额度`;
    }
    if (timeUnit.includes("HOUR")) {
      return `${duration} 小时额度`;
    }
    if (timeUnit.includes("DAY")) {
      return `${duration} 天额度`;
    }
    return `${duration} 秒额度`;
  }
  return `窗口额度 ${index + 1}`;
}

function kimiCodeQuotaMeter(data, id, defaultLabel) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return null;
  }
  const label = firstString(data, ["name", "title"], defaultLabel);
  const rawLimit = firstNumber(data, ["limit"], `${label}总额度`);
  const rawUsed = firstNumber(data, ["used"], `${label}已用额度`);
  const rawRemaining = firstNumber(data, ["remaining"], `${label}剩余额度`);
  if (rawLimit === null && rawUsed === null && rawRemaining === null) {
    return null;
  }
  if (rawLimit === null || rawLimit <= 0) {
    return null;
  }

  let remainingRaw;
  let usedRaw;
  if (rawRemaining !== null) {
    remainingRaw = Math.max(0, Math.min(rawLimit, rawRemaining));
    usedRaw = rawUsed !== null ? Math.max(0, rawUsed) : Math.max(0, rawLimit - remainingRaw);
  } else if (rawUsed !== null) {
    usedRaw = Math.max(0, rawUsed);
    remainingRaw = Math.max(0, Math.min(rawLimit, rawLimit - usedRaw));
  } else {
    usedRaw = 0;
    remainingRaw = rawLimit;
  }

  // Upstream kimi-cli renders every row as percentage remaining (`remaining / limit * 100`).
  const remainingPct = Number(((remainingRaw / rawLimit) * 100).toFixed(2));
  const usedPct = Number(((usedRaw / rawLimit) * 100).toFixed(2));
  const resetAt = normalizeResetAt(
    firstValue(data, ["reset_at", "resetAt", "reset_time", "resetTime"])
  );

  return {
    id,
    label,
    kind: "quota",
    remaining: remainingPct,
    used: usedPct,
    limit: 100,
    unit: "%",
    resetAt,
    aggregate: false
  };
}

function parseKimiCode(response) {
  const code = strictResponseNumber(response && response.code);
  if (response && (response.status === false || (code !== null && code !== 0))) {
    throw new Error("Kimi Code 套餐查询未成功，请检查凭证与套餐状态");
  }
  const meters = [];
  if (response && response.usage && typeof response.usage === "object") {
    const summary = kimiCodeQuotaMeter(response.usage, "usage-weekly", "每周额度");
    if (summary) {
      meters.push(summary);
    }
  }
  asArray(response && response.limits).forEach((item, index) => {
    if (!item || typeof item !== "object") {
      return;
    }
    const detail = item.detail && typeof item.detail === "object" ? item.detail : item;
    const window = item.window && typeof item.window === "object" ? item.window : {};
    const label = kimiCodeWindowLabel(item, detail, window, index);
    const id = `limit-${slug(label, String(index + 1))}`;
    const meter = kimiCodeQuotaMeter(detail, id, label);
    if (meter) {
      meters.push(meter);
    }
  });
  if (!meters.length) {
    throw new Error("Kimi Code 响应缺少套餐额度信息");
  }
  return { primaryMeterId: meters[0].id, meters };
}

function zenMuxQuotaMeter(quota, id, label) {
  if (!quota || typeof quota !== "object" || Array.isArray(quota)) {
    return null;
  }
  const resetAt = normalizeResetAt(firstValue(quota, ["resets_at", "reset_at"]));
  const maxFlows = firstNumber(quota, ["max_flows", "maxFlows"], `${label}总 Flows`);
  const usedFlows = firstNumber(quota, ["used_flows", "usedFlows"], `${label}已用 Flows`);
  let remainingFlows = firstNumber(quota, ["remaining_flows", "remainingFlows"], `${label}剩余 Flows`);

  if (maxFlows !== null && maxFlows > 0) {
    if (remainingFlows === null && usedFlows !== null) {
      remainingFlows = Math.max(0, maxFlows - usedFlows);
    }
    const resolvedUsed = usedFlows !== null ? usedFlows : remainingFlows !== null ? Math.max(0, maxFlows - remainingFlows) : null;
    if (remainingFlows !== null || resolvedUsed !== null) {
      return {
        id,
        label,
        kind: "quota",
        remaining: remainingFlows,
        used: resolvedUsed,
        limit: maxFlows,
        unit: "Flows",
        resetAt,
        aggregate: false
      };
    }
  }

  // ZenMux docs specify usage_percentage as a 0-1 fraction (e.g. 0.0715 = 7.15%).
  const usageFraction = firstNumber(quota, ["usage_percentage", "usagePercentage"], `${label}已用比例`);
  if (usageFraction !== null) {
    const usedPct = Number((Math.max(0, usageFraction) * 100).toFixed(2));
    return {
      id,
      label,
      kind: "quota",
      remaining: Number(Math.max(0, 100 - usedPct).toFixed(2)),
      used: usedPct,
      limit: 100,
      unit: "%",
      resetAt,
      aggregate: false
    };
  }

  return null;
}

function parseZenMuxPlan(response) {
  if (response && response.success === false) {
    throw new Error("ZenMux 订阅查询未成功，请检查 Management API Key");
  }
  const data = response && response.data ? response.data : response;
  const meters = [
    zenMuxQuotaMeter(data && data.quota_5_hour, "quota-5h", "5 小时窗口额度"),
    zenMuxQuotaMeter(data && data.quota_7_day, "quota-7d", "7 天窗口额度")
  ].filter(Boolean);
  if (!meters.length) {
    throw new Error("ZenMux 响应缺少订阅额度信息");
  }
  return { primaryMeterId: meters[0].id, meters };
}

function nanoGptQuotaMeter(quota, limitValue, id, label, unit, fallbackResetAt) {
  if (!quota || typeof quota !== "object" || Array.isArray(quota)) {
    return null;
  }
  const limit = limitValue !== null ? limitValue : firstNumber(quota, ["limit"], `${label}总额度`);
  let used = firstNumber(quota, ["used"], `${label}已用额度`);
  let remaining = firstNumber(quota, ["remaining"], `${label}剩余额度`);
  const percentUsed = firstNumber(quota, ["percentUsed", "percent_used"], `${label}已用比例`);

  if (used === null && remaining === null && percentUsed !== null && limit !== null && limit > 0) {
    used = limit * Math.max(0, percentUsed);
    remaining = Math.max(0, limit - used);
  }
  if (remaining === null && limit !== null && used !== null) {
    remaining = Math.max(0, limit - used);
  }
  if (used === null && limit !== null && remaining !== null) {
    used = Math.max(0, limit - remaining);
  }
  if (remaining === null && used === null) {
    return null;
  }

  return {
    id,
    label,
    kind: "quota",
    remaining,
    used,
    limit,
    unit,
    resetAt: normalizeResetAt(firstValue(quota, ["resetAt", "reset_at"])) || fallbackResetAt || null,
    aggregate: false
  };
}

function parseNanoGptPlan(response) {
  const limits = response && response.limits && typeof response.limits === "object" ? response.limits : {};
  const tokenLimits = response && response.tokenLimits && typeof response.tokenLimits === "object" ? response.tokenLimits : {};
  const periodEnd = normalizeResetAt(firstValue(response, ["period.currentPeriodEnd", "period.current_period_end"]));

  const meters = [
    nanoGptQuotaMeter(
      response && response.dailyInputTokens,
      firstNumber(limits, ["dailyInputTokens"], "每日输入 Token 总额度"),
      "daily-input-tokens",
      "每日输入 Token",
      "Tokens",
      periodEnd
    ),
    nanoGptQuotaMeter(
      response && response.weeklyInputTokens,
      firstNumber(limits, ["weeklyInputTokens"], "每周输入 Token 总额度"),
      "weekly-input-tokens",
      "每周输入 Token",
      "Tokens",
      periodEnd
    ),
    nanoGptQuotaMeter(
      response && response.dailyImages,
      firstNumber(limits, ["dailyImages"], "每日图片总额度"),
      "daily-images",
      "每日图片额度",
      "张",
      periodEnd
    ),
    nanoGptQuotaMeter(
      response && response.tokens,
      firstNumber(tokenLimits, ["total"], "试用 Token 总额度"),
      "trial-tokens",
      "试用 Token 额度",
      "Tokens",
      periodEnd
    )
  ].filter(Boolean);

  if (!meters.length) {
    if (response && response.degraded === true) {
      throw new Error("NanoGPT 订阅额度查询暂时降级，请稍后重试");
    }
    if (response && response.active === false) {
      throw new Error("NanoGPT 当前未启用有效订阅套餐");
    }
    throw new Error("NanoGPT 响应缺少订阅额度信息");
  }
  return { primaryMeterId: meters[0].id, meters };
}

const PLAN_PRESETS = [
  simplePreset({
    id: "minimax-token-plan-cn",
    name: "MiniMax Token Plan（国内）",
    category: "plan",
    defaultUnit: "次",
    supportsManualLimit: false,
    credentialHelp: "请使用 MiniMax 国内站 Token Plan / M Plan 密钥，与国际站不互通",
    url: "https://api.minimax.cn/v1/token_plan/remains",
    headers: (key) => bearerHeaders(key, { "Content-Type": "application/json" }),
    parse: parseMiniMaxPlan
  }),
  simplePreset({
    id: "minimax-token-plan",
    name: "MiniMax Token Plan（国际）",
    category: "plan",
    defaultUnit: "次",
    supportsManualLimit: false,
    credentialHelp: "请使用 MiniMax 国际站（minimax.io）Token Plan / M Plan 密钥，与国内站不互通",
    url: "https://api.minimax.io/v1/token_plan/remains",
    headers: (key) => bearerHeaders(key, { "Content-Type": "application/json" }),
    parse: parseMiniMaxPlan
  }),
  {
    id: "glm-coding-plan-cn",
    name: "智谱 GLM Coding Plan（国内）",
    category: "plan",
    defaultUnit: "次",
    supportsManualLimit: false,
    baseUrl: "https://open.bigmodel.cn",
    parse: parseGlmPlan,
    async execute(context) {
      return executeGlmPlan(this, context);
    }
  },
  {
    id: "zai-coding-plan",
    name: "Z.AI Coding Plan（国际）",
    category: "plan",
    defaultUnit: "次",
    supportsManualLimit: false,
    baseUrl: "https://api.z.ai",
    parse: parseGlmPlan,
    async execute(context) {
      return executeGlmPlan(this, context);
    }
  },
  simplePreset({
    id: "kimi-code-cn",
    name: "Kimi Code（国内）",
    category: "plan",
    defaultUnit: "%",
    supportsManualLimit: false,
    credentialPlaceholder: "sk-kimi-...",
    credentialHelp: "请使用 Kimi Code 国内 API Key（与国际站不互通）",
    url: "https://api.kimi.com/coding/v1/usages",
    parse: parseKimiCode
  }),
  simplePreset({
    id: "kimi-code-global",
    name: "Kimi Code（国际）",
    category: "plan",
    defaultUnit: "%",
    supportsManualLimit: false,
    credentialPlaceholder: "sk-kimi-...",
    credentialHelp: "请使用 Kimi Code 国际 API Key（与国内站不互通）",
    url: "https://api.kimi.ai/coding/v1/usages",
    parse: parseKimiCode
  }),
  simplePreset({
    id: "zenmux-plan",
    name: "ZenMux Builder 订阅",
    category: "plan",
    defaultUnit: "Flows",
    supportsManualLimit: false,
    credentialLabel: "Management API Key",
    credentialPlaceholder: "Management API Key",
    credentialHelp: "需使用 2026-11-10 后的新版 Management API Key（普通 API Key 与旧版 sk-mg-v1-* 不可用）",
    url: "https://zenmux.ai/api/v1/management/subscription/detail",
    parse: parseZenMuxPlan
  }),
  simplePreset({
    id: "nanogpt-plan",
    name: "NanoGPT 订阅套餐",
    category: "plan",
    defaultUnit: "Tokens",
    supportsManualLimit: false,
    credentialPlaceholder: "UUID API Key",
    url: "https://api.nano-gpt.com/api/subscription/v1/usage",
    headers: (key) => apiKeyHeaders(key, null, "x-api-key"),
    parse: parseNanoGptPlan
  })
];

module.exports = { PLAN_PRESETS };
