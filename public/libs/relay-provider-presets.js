"use strict";

const {
  asArray,
  balanceMeter,
  bearerHeaders,
  firstNumber,
  firstString,
  firstValue,
  normalizeResetAt,
  numberValue
} = require("./official-provider-helpers.js");
const {
  clampRefreshInterval,
  isNonLocalHttpUrl,
  normalizeBaseUrl,
  normalizeCurrencyOverride,
  normalizeManualLimit,
  normalizePriceMultiplier,
  normalizeQuotaSnapshot
} = require("./quota-core.js");

const DAY_MS = 24 * 60 * 60 * 1000;

function roundDecimal(value) {
  return Number(value.toFixed(6));
}

function buildRelayTargetKey(presetId, baseUrl, options) {
  const cleanId = String(presetId || "").trim();
  if (!cleanId) {
    throw new Error("请选择中转站类型");
  }
  return `relay:${cleanId}:${normalizeBaseUrl(baseUrl, options)}`;
}

function normalizeSecondaryCredentialSpec(spec) {
  if (!spec || typeof spec !== "object") {
    return null;
  }
  return {
    key: String(spec.key || "secondaryCredential").trim() || "secondaryCredential",
    label: String(spec.label || "辅助凭证").trim() || "辅助凭证",
    placeholder: String(spec.placeholder || "").trim(),
    help: String(spec.help || "").trim(),
    required: Boolean(spec.required),
    sensitive: spec.sensitive !== false
  };
}

function normalizeExecutionCredentials(credentials) {
  if (credentials && typeof credentials === "object" && !Array.isArray(credentials)) {
    return {
      primary: String(credentials.primary ?? credentials.apiKey ?? "").trim(),
      secondary: String(credentials.secondary ?? credentials.secondaryCredential ?? "").trim()
    };
  }
  return {
    primary: String(credentials || "").trim(),
    secondary: ""
  };
}

function assertSafeHeaderValue(value, label) {
  const text = String(value || "").trim();
  if (/[\r\n\x00-\x1f\x7f]/.test(text)) {
    throw new Error(`${label}格式不正确`);
  }
  return text;
}

function buildSub2ApiWindowMeter(id, label, source, usedPaths, limitPaths, remainingPaths, resetPaths, unit, multiplier) {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return null;
  }
  const limitRaw = firstNumber(source, limitPaths, `${label}总额度`);
  const usedRaw = firstNumber(source, usedPaths, `${label}已用额度`);
  const remainingRaw = firstNumber(source, remainingPaths, `${label}剩余额度`);
  const resetAt = normalizeResetAt(firstValue(source, resetPaths));

  const limit = limitRaw !== null && limitRaw > 0 ? roundDecimal(limitRaw * multiplier) : null;
  let used = usedRaw !== null ? roundDecimal(usedRaw * multiplier) : null;
  let remaining = remainingRaw !== null ? roundDecimal(remainingRaw * multiplier) : null;

  if (limit === null) {
    if (remaining === null && (used === null || used <= 0)) {
      return null;
    }
  }

  if (remaining === null && limit !== null && used !== null) {
    remaining = roundDecimal(Math.max(0, limit - used));
  }
  if (used === null && limit !== null && remaining !== null) {
    used = roundDecimal(Math.max(0, limit - remaining));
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
    resetAt,
    aggregate: false
  };
}

function parseSub2Api(response, settings) {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    throw new Error("Sub2API 响应格式无效");
  }
  const multiplier = normalizePriceMultiplier(settings && settings.priceMultiplier);
  const unit = firstString(response, ["unit", "data.unit", "currency", "data.currency"], "USD").toUpperCase();
  const meters = [];
  const seenIds = new Set();

  function pushMeter(meter) {
    if (!meter || seenIds.has(meter.id)) {
      return;
    }
    seenIds.add(meter.id);
    meters.push(meter);
  }

  const walletBalanceRaw = firstNumber(
    response,
    ["sub2api.wallet_balance_usd", "wallet_balance_usd"],
    "钱包余额"
  );
  if (walletBalanceRaw !== null) {
    pushMeter(balanceMeter("balance", "钱包余额", roundDecimal(walletBalanceRaw * multiplier), unit));
  } else {
    const balanceRaw = firstNumber(
      response,
      ["balance", "data.balance", "remaining", "data.remaining", "quota.remaining"],
      "可用余额"
    );
    const limitRaw = firstNumber(
      response,
      ["total", "limit", "quota.total", "quota.limit", "data.limit", "data.total"],
      "总额度"
    );
    const usedRaw = firstNumber(
      response,
      ["used", "quota.used", "data.used"],
      "已用额度"
    );
    const resetAt = normalizeResetAt(firstValue(response, ["reset_at", "resetAt", "quota.reset_at"]));
    if (balanceRaw !== null || limitRaw !== null || usedRaw !== null) {
      const limit = limitRaw !== null && limitRaw > 0 ? roundDecimal(limitRaw * multiplier) : null;
      let used = usedRaw !== null ? roundDecimal(usedRaw * multiplier) : null;
      let remaining = balanceRaw !== null ? roundDecimal(balanceRaw * multiplier) : null;
      if (remaining === null && limit !== null && used !== null) {
        remaining = roundDecimal(limit - used);
      }
      if (used === null && limit !== null && remaining !== null) {
        used = roundDecimal(Math.max(0, limit - remaining));
      }
      if (remaining !== null || used !== null) {
        pushMeter(balanceMeter("balance", "可用余额", remaining, unit, { used, limit, resetAt }));
      }
    }
  }

  if (response.sub2api && typeof response.sub2api === "object" && !Array.isArray(response.sub2api)) {
    pushMeter(
      buildSub2ApiWindowMeter(
        "sub2api-daily",
        "每日订阅额度",
        response.sub2api,
        ["daily_used_usd", "daily_usage_usd"],
        ["daily_limit_usd"],
        ["daily_remaining_usd"],
        ["reset_at", "resetAt"],
        unit,
        multiplier
      )
    );
  }

  const sub =
    response.subscription && typeof response.subscription === "object" && !Array.isArray(response.subscription)
      ? response.subscription
      : null;
  if (sub) {
    const windowSpecs = [
      ["sub-daily", "每日订阅额度", sub, ["daily_usage_usd", "daily_used_usd"], ["daily_limit_usd"], ["daily_remaining_usd"], ["daily_reset_at", "reset_at", "expires_at"]],
      ["sub-daily", "每日订阅额度", sub.daily, ["used", "usage", "used_usd"], ["limit", "limit_usd", "total"], ["remaining", "remaining_usd"], ["reset_at", "resetAt"]],
      ["sub-weekly", "每周订阅额度", sub, ["weekly_usage_usd", "weekly_used_usd"], ["weekly_limit_usd"], ["weekly_remaining_usd"], ["weekly_reset_at", "expires_at"]],
      ["sub-weekly", "每周订阅额度", sub.weekly, ["used", "usage", "used_usd"], ["limit", "limit_usd", "total"], ["remaining", "remaining_usd"], ["reset_at", "resetAt"]],
      ["sub-monthly", "每月订阅额度", sub, ["monthly_usage_usd", "monthly_used_usd"], ["monthly_limit_usd"], ["monthly_remaining_usd"], ["monthly_reset_at", "expires_at"]],
      ["sub-monthly", "每月订阅额度", sub.monthly, ["used", "usage", "used_usd"], ["limit", "limit_usd", "total"], ["remaining", "remaining_usd"], ["reset_at", "resetAt"]]
    ];
    for (const [id, label, source, usedPaths, limitPaths, remainingPaths, resetPaths] of windowSpecs) {
      pushMeter(
        buildSub2ApiWindowMeter(id, label, source, usedPaths, limitPaths, remainingPaths, resetPaths, unit, multiplier)
      );
    }
  }

  asArray(response.rate_limits).forEach((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return;
    }
    const windowLabel = firstString(item, ["window", "label", "name"], `窗口 ${index + 1}`);
    const itemUnit = firstString(item, ["unit"], unit);
    const isPercent = itemUnit === "%";
    const scale = isPercent ? 1 : multiplier;
    const limitRaw = firstNumber(item, ["limit", "total"], `${windowLabel}总额度`);
    const usedRaw = firstNumber(item, ["used", "usage"], `${windowLabel}已用额度`);
    const remainingRaw = firstNumber(item, ["remaining", "remain"], `${windowLabel}剩余额度`);
    const limit = limitRaw !== null && limitRaw > 0 ? roundDecimal(limitRaw * scale) : null;
    let used = usedRaw !== null ? roundDecimal(usedRaw * scale) : null;
    let remaining = remainingRaw !== null ? roundDecimal(remainingRaw * scale) : null;
    if (remaining === null && limit !== null && used !== null) {
      remaining = roundDecimal(Math.max(0, limit - used));
    }
    if (used === null && limit !== null && remaining !== null) {
      used = roundDecimal(Math.max(0, limit - remaining));
    }
    if (remaining !== null || used !== null) {
      pushMeter({
        id: `rate-limit-${index + 1}`,
        label: `速率窗口 · ${windowLabel}`,
        kind: "quota",
        remaining,
        used,
        limit,
        unit: itemUnit,
        resetAt: normalizeResetAt(firstValue(item, ["reset_at", "resetAt"])),
        aggregate: false
      });
    }
  });

  const primaryWindow =
    response.rate_limit &&
    response.rate_limit.primary_window &&
    typeof response.rate_limit.primary_window === "object"
      ? response.rate_limit.primary_window
      : null;
  if (primaryWindow) {
    const usedPct = firstNumber(primaryWindow, ["used_percent", "usedPercent"], "窗口已用比例");
    if (usedPct !== null) {
      const clampedUsed = Math.max(0, Math.min(100, usedPct));
      pushMeter({
        id: "rate-limit-primary",
        label: "窗口额度",
        kind: "quota",
        remaining: roundDecimal(Math.max(0, 100 - clampedUsed)),
        used: clampedUsed,
        limit: 100,
        unit: "%",
        resetAt: normalizeResetAt(firstValue(primaryWindow, ["reset_at", "resetAt"])),
        aggregate: false
      });
    }
  }

  if (!meters.length) {
    throw new Error("Sub2API 响应缺少可识别的额度信息");
  }

  const preferredBalance = meters.find((meter) => meter.kind === "balance" && meter.aggregate);
  return {
    primaryMeterId: preferredBalance ? preferredBalance.id : meters[0].id,
    meters
  };
}

function parseNewApiToken(response, settings) {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    throw new Error("New API 令牌响应格式无效");
  }
  if (response.code === false || response.success === false) {
    throw new Error("New API 令牌额度查询未成功，请检查 API Key");
  }
  const data = response.data && typeof response.data === "object" && !Array.isArray(response.data) ? response.data : response;
  const multiplier = normalizePriceMultiplier(settings && settings.priceMultiplier);
  const scale = (1 / 500000) * multiplier;
  const usedRaw = firstNumber(data, ["total_used", "used_quota", "used"], "令牌已用额度");
  const availRaw = firstNumber(data, ["total_available", "remain_quota", "remaining"], "令牌可用额度");
  const grantedRaw = firstNumber(data, ["total_granted", "granted_quota", "quota"], "令牌总额度");
  const resetAt = normalizeResetAt(firstValue(data, ["expires_at", "expiresAt"]));

  if (data.unlimited_quota === true) {
    const used = usedRaw !== null ? roundDecimal(usedRaw * scale) : 0;
    return {
      primaryMeterId: "token-quota",
      meters: [
        {
          id: "token-quota",
          label: "令牌额度（无限）",
          kind: "quota",
          remaining: null,
          used,
          limit: null,
          unit: "USD",
          resetAt,
          aggregate: false
        }
      ]
    };
  }

  if (availRaw === null && usedRaw === null && grantedRaw === null) {
    throw new Error("New API 令牌响应缺少额度字段");
  }

  const used = usedRaw !== null ? roundDecimal(usedRaw * scale) : null;
  const limit = grantedRaw !== null && grantedRaw > 0 ? roundDecimal(grantedRaw * scale) : null;
  let remaining = availRaw !== null ? roundDecimal(availRaw * scale) : null;
  if (remaining === null && limit !== null && used !== null) {
    remaining = roundDecimal(limit - used);
  }
  if (remaining === null && used === null) {
    throw new Error("New API 令牌响应缺少额度字段");
  }

  return {
    primaryMeterId: "balance",
    meters: [
      balanceMeter("balance", "令牌可用余额", remaining, "USD", { used, limit, resetAt })
    ]
  };
}

function parseNewApiUser(response, settings) {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    throw new Error("New API 账户响应格式无效");
  }
  if (response.success === false) {
    throw new Error("New API 账户余额查询未成功，请检查系统访问令牌与 User ID");
  }
  const data = response.data && typeof response.data === "object" && !Array.isArray(response.data) ? response.data : response;
  const multiplier = normalizePriceMultiplier(settings && settings.priceMultiplier);
  const scale = (1 / 500000) * multiplier;
  const remainRaw = firstNumber(data, ["remain_quota", "quota"], "账户可用余额");
  const usedRaw = firstNumber(data, ["used_quota", "usedQuota"], "账户已用额度");

  if (remainRaw === null && usedRaw === null) {
    throw new Error("New API 账户响应缺少余额字段");
  }

  const remaining = remainRaw !== null ? roundDecimal(remainRaw * scale) : null;
  const used = usedRaw !== null ? roundDecimal(usedRaw * scale) : null;

  return {
    primaryMeterId: "balance",
    meters: [
      balanceMeter("balance", "账户可用余额", remaining, "USD", { used })
    ]
  };
}

function parseOpenAiBilling(responses, settings) {
  const source = responses && typeof responses === "object" ? responses : {};
  const sub =
    source.subscription && typeof source.subscription === "object" && !Array.isArray(source.subscription)
      ? source.subscription
      : source;
  const usage =
    source.usage && typeof source.usage === "object" && !Array.isArray(source.usage)
      ? source.usage
      : null;

  const multiplier = normalizePriceMultiplier(settings && settings.priceMultiplier);
  const limitRaw = firstNumber(
    sub,
    ["hard_limit_usd", "system_hard_limit_usd", "soft_limit_usd", "hard_limit"],
    "账单总额度"
  );
  const limit = limitRaw !== null ? roundDecimal(limitRaw * multiplier) : null;
  const resetAt = normalizeResetAt(firstValue(sub, ["access_until", "expires_at", "reset_at"]));
  const usageRaw = usage ? numberValue(firstValue(usage, ["total_usage", "totalUsage"]), "累计已用额度") : null;
  const used = usageRaw !== null ? roundDecimal((usageRaw / 100) * multiplier) : null;

  if (limit !== null && used !== null) {
    return {
      primaryMeterId: "balance",
      meters: [
        balanceMeter("balance", "可用额度", roundDecimal(limit - used), "USD", {
          used,
          limit,
          resetAt
        })
      ]
    };
  }
  if (limit !== null) {
    return {
      primaryMeterId: "balance",
      meters: [
        balanceMeter("balance", "可用额度", limit, "USD", { resetAt })
      ]
    };
  }
  if (used !== null) {
    return {
      primaryMeterId: "balance",
      meters: [
        {
          id: "balance",
          label: "已用额度",
          kind: "spend",
          remaining: null,
          used,
          limit: null,
          unit: "USD",
          resetAt,
          aggregate: false
        }
      ]
    };
  }

  throw new Error("OpenAI 账单接口响应缺少额度信息");
}

function parseLiteLlmKey(response, settings) {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    throw new Error("LiteLLM 响应格式无效");
  }
  const info =
    (response.info && typeof response.info === "object" && !Array.isArray(response.info) && response.info) ||
    (response.key_info && typeof response.key_info === "object" && !Array.isArray(response.key_info) && response.key_info) ||
    response;
  const multiplier = normalizePriceMultiplier(settings && settings.priceMultiplier);
  const spendRaw = firstNumber(info, ["spend"], "已用预算");
  const maxBudgetRaw = firstNumber(info, ["max_budget", "maxBudget"], "预算上限");
  const resetAt = normalizeResetAt(
    firstValue(info, ["budget_reset_at", "budgetResetAt", "expires"])
  );

  if (spendRaw === null && maxBudgetRaw === null) {
    throw new Error("LiteLLM 响应缺少预算与消费信息");
  }

  const used = spendRaw !== null ? roundDecimal(spendRaw * multiplier) : 0;
  if (maxBudgetRaw !== null) {
    const limit = roundDecimal(maxBudgetRaw * multiplier);
    const remaining = roundDecimal(limit - used);
    return {
      primaryMeterId: "key-budget",
      meters: [
        balanceMeter("key-budget", "Key 剩余预算", remaining, "USD", { used, limit, resetAt })
      ]
    };
  }

  return {
    primaryMeterId: "key-spend",
    meters: [
      {
        id: "key-spend",
        label: "Key 累计消费",
        kind: "spend",
        remaining: null,
        used,
        limit: null,
        unit: "USD",
        resetAt,
        aggregate: false
      }
    ]
  };
}

function formatUtcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

const RELAY_PRESETS = [
  {
    id: "sub2api",
    name: "Sub2API",
    description: "标准 Sub2API 网关接口（GET /v1/usage）",
    credentialLabel: "API Key",
    credentialPlaceholder: "sk-...",
    credentialHelp: "使用 Sub2API 分配的 API Key，自动解析钱包余额、订阅日/周/月额度与速率窗口",
    defaultUnit: "USD",
    supportsManualLimit: true,
    supportsCurrencyOverride: true,
    supportsPriceMultiplier: true,
    parse: parseSub2Api,
    async execute(context) {
      const response = await context.requestJson({
        url: `${context.baseUrl}/v1/usage`,
        method: "GET",
        headers: bearerHeaders(context.apiKey, { "User-Agent": "cc-switch/1.0" })
      });
      return parseSub2Api(response, context.settings);
    }
  },
  {
    id: "new-api-token",
    name: "New API / One API（令牌额度）",
    description: "查询单个令牌限额与剩余用量（GET /api/usage/token）",
    credentialLabel: "API Key",
    credentialPlaceholder: "sk-...",
    credentialHelp: "使用 sk- 令牌查询自身剩余与已用额度（默认 500,000 配额 = 1 USD），兼容 Veloera / Done Hub / One Hub",
    defaultUnit: "USD",
    supportsManualLimit: true,
    supportsCurrencyOverride: true,
    supportsPriceMultiplier: true,
    parse: parseNewApiToken,
    async execute(context) {
      const response = await context.requestJson({
        url: `${context.baseUrl}/api/usage/token`,
        method: "GET",
        headers: bearerHeaders(context.apiKey)
      });
      return parseNewApiToken(response, context.settings);
    }
  },
  {
    id: "new-api-user",
    name: "New API / One API（账户余额）",
    description: "查询控制台账户总余额（GET /api/user/self）",
    credentialLabel: "系统访问令牌",
    credentialPlaceholder: "System Access Token",
    credentialHelp: "需在控制台「个人设置」生成的系统访问令牌（非 sk- 推理 Key）",
    secondaryCredential: {
      key: "userId",
      label: "User ID（可选）",
      placeholder: "例如：1",
      help: "New API / Veloera / Rix API 需填写控制台个人数字 User ID；旧版 One API 可留空",
      required: false,
      sensitive: false
    },
    defaultUnit: "USD",
    supportsManualLimit: true,
    supportsCurrencyOverride: true,
    supportsPriceMultiplier: true,
    parse: parseNewApiUser,
    async execute(context) {
      const cleanUserId = assertSafeHeaderValue(context.secondaryCredential, "User ID");
      const extraHeaders = cleanUserId
        ? {
            "New-Api-User": cleanUserId,
            "Rix-Api-User": cleanUserId,
            "Veloera-User": cleanUserId
          }
        : null;
      const response = await context.requestJson({
        url: `${context.baseUrl}/api/user/self`,
        method: "GET",
        headers: bearerHeaders(context.apiKey, extraHeaders)
      });
      return parseNewApiUser(response, context.settings);
    }
  },
  {
    id: "openai-billing",
    name: "OpenAI 账单兼容",
    description: "传统 /v1/dashboard/billing/* 兼容中转站",
    credentialLabel: "API Key",
    credentialPlaceholder: "sk-...",
    credentialHelp: "查询 /v1/dashboard/billing/subscription 与近 100 天 usage 汇总计算剩余额度",
    defaultUnit: "USD",
    supportsManualLimit: true,
    supportsCurrencyOverride: true,
    supportsPriceMultiplier: true,
    parse: parseOpenAiBilling,
    async execute(context) {
      const nowMs = Date.now();
      const startDate = formatUtcDate(nowMs - 99 * DAY_MS);
      const endDate = formatUtcDate(nowMs + DAY_MS);
      const headers = bearerHeaders(context.apiKey);

      const [subResult, usageResult] = await Promise.allSettled([
        context.requestJson({
          url: `${context.baseUrl}/v1/dashboard/billing/subscription`,
          method: "GET",
          headers
        }),
        context.requestJson({
          url: `${context.baseUrl}/v1/dashboard/billing/usage?start_date=${startDate}&end_date=${endDate}`,
          method: "GET",
          headers
        })
      ]);

      if (subResult.status === "rejected") {
        throw subResult.reason;
      }

      let usage = null;
      if (usageResult.status === "fulfilled") {
        usage = usageResult.value;
      } else {
        const status = Number(usageResult.reason && usageResult.reason.statusCode);
        if (![404, 405, 501].includes(status)) {
          throw usageResult.reason;
        }
      }

      return parseOpenAiBilling({ subscription: subResult.value, usage }, context.settings);
    }
  },
  {
    id: "litellm-key",
    name: "LiteLLM Proxy",
    description: "LiteLLM 代理 Key 预算查询（GET /key/info）",
    credentialLabel: "Virtual API Key",
    credentialPlaceholder: "sk-...",
    credentialHelp: "使用 LiteLLM Proxy 颁发的 Virtual Key 查询预算上限（max_budget）与当前消费（spend）",
    defaultUnit: "USD",
    supportsManualLimit: true,
    supportsCurrencyOverride: true,
    supportsPriceMultiplier: true,
    parse: parseLiteLlmKey,
    async execute(context) {
      const response = await context.requestJson({
        url: `${context.baseUrl}/key/info`,
        method: "GET",
        headers: bearerHeaders(context.apiKey)
      });
      return parseLiteLlmKey(response, context.settings);
    }
  }
];

const presetsById = new Map(RELAY_PRESETS.map((preset) => [preset.id, preset]));

function getRelayProviderPreset(id) {
  return presetsById.get(String(id || "").trim()) || null;
}

function getRelayProviderPresetSummary(preset) {
  const secondaryCredential = normalizeSecondaryCredentialSpec(preset.secondaryCredential);
  return {
    id: preset.id,
    name: preset.name,
    description: preset.description || "",
    credentialLabel: preset.credentialLabel || "API Key",
    credentialPlaceholder: preset.credentialPlaceholder || "sk-...",
    credentialHelp: preset.credentialHelp || "",
    credentialFieldCount: secondaryCredential ? 2 : 1,
    secondaryCredential,
    defaultUnit: preset.defaultUnit || "USD",
    supportsManualLimit: preset.supportsManualLimit !== false,
    supportsCurrencyOverride: preset.supportsCurrencyOverride !== false,
    supportsPriceMultiplier: preset.supportsPriceMultiplier !== false
  };
}

function listRelayProviderPresets() {
  return RELAY_PRESETS.map(getRelayProviderPresetSummary);
}

function normalizeRelayProviderInput(input, options) {
  const source = input || {};
  const preset = getRelayProviderPreset(source.relayPresetId);
  const isUpdate = Boolean(options && options.isUpdate);
  const apiKey = String(source.apiKey || "").trim();

  if (!preset) {
    throw new Error("请选择有效的中转站类型");
  }

  const requestedAllowInsecureHttp = Boolean(source.allowInsecureHttp);
  const baseUrl = normalizeBaseUrl(source.baseUrl, { allowInsecureHttp: requestedAllowInsecureHttp });
  const allowInsecureHttp = requestedAllowInsecureHttp && isNonLocalHttpUrl(baseUrl);
  const secondarySpec = normalizeSecondaryCredentialSpec(preset.secondaryCredential);
  const secondaryCredential = secondarySpec ? String(source.secondaryCredential || "").trim() : "";
  const clearSecondaryCredential = secondarySpec ? Boolean(source.clearSecondaryCredential) : false;

  if (!isUpdate && !apiKey) {
    throw new Error(`请填写${preset.credentialLabel || "API Key"}`);
  }
  if (
    secondarySpec &&
    secondarySpec.required &&
    ((!isUpdate && !secondaryCredential) || (isUpdate && clearSecondaryCredential && !secondaryCredential))
  ) {
    throw new Error(`请填写${secondarySpec.label}`);
  }
  if (secondaryCredential && secondarySpec && secondarySpec.key === "userId") {
    assertSafeHeaderValue(secondaryCredential, secondarySpec.label);
  }

  return {
    mode: "relay",
    relayPresetId: preset.id,
    name: String(source.name || "").trim() || preset.name,
    baseUrl,
    allowInsecureHttp,
    apiKey,
    secondaryCredential,
    clearSecondaryCredential,
    manualLimit: preset.supportsManualLimit === false ? null : normalizeManualLimit(source.manualLimit),
    currencyOverride:
      preset.supportsCurrencyOverride === false ? "" : normalizeCurrencyOverride(source.currencyOverride),
    defaultUnit: preset.defaultUnit || "USD",
    priceMultiplier:
      preset.supportsPriceMultiplier === false ? 1 : normalizePriceMultiplier(source.priceMultiplier),
    refreshIntervalMinutes: clampRefreshInterval(source.refreshIntervalMinutes)
  };
}

function finalizeRelaySnapshot(preset, snapshot, settings) {
  return normalizeQuotaSnapshot(snapshot, {
    defaultUnit: preset.defaultUnit || "USD",
    manualLimit: preset.supportsManualLimit === false ? null : settings && settings.manualLimit,
    currencyOverride:
      preset.supportsCurrencyOverride === false ? "" : settings && settings.currencyOverride
  });
}

function parseRelayProviderResponse(presetId, response, settings) {
  const preset = getRelayProviderPreset(presetId);
  if (!preset) {
    throw new Error("所选中转站类型不可用");
  }
  return finalizeRelaySnapshot(preset, preset.parse(response, settings || {}), settings || {});
}

async function executeRelayProvider(presetId, baseUrl, credentials, requestJson, settings) {
  const preset = getRelayProviderPreset(presetId);
  const allowInsecureHttp = Boolean(settings && settings.allowInsecureHttp);
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl, { allowInsecureHttp });
  const resolved = normalizeExecutionCredentials(credentials);

  if (!preset) {
    throw new Error("所选中转站类型不可用");
  }
  if (!resolved.primary) {
    throw new Error(`请填写${preset.credentialLabel || "API Key"}`);
  }
  const secondarySpec = normalizeSecondaryCredentialSpec(preset.secondaryCredential);
  if (secondarySpec && secondarySpec.required && !resolved.secondary) {
    throw new Error(`请填写${secondarySpec.label}`);
  }
  if (resolved.secondary && secondarySpec && secondarySpec.key === "userId") {
    assertSafeHeaderValue(resolved.secondary, secondarySpec.label);
  }
  if (typeof requestJson !== "function") {
    throw new TypeError("requestJson 必须是函数");
  }

  const snapshot = await preset.execute({
    baseUrl: normalizedBaseUrl,
    apiKey: resolved.primary,
    secondaryCredential: resolved.secondary,
    credentials: { primary: resolved.primary, secondary: resolved.secondary },
    settings: settings || {},
    requestJson
  });
  return finalizeRelaySnapshot(preset, snapshot, settings || {});
}

module.exports = {
  RELAY_PRESETS,
  buildRelayTargetKey,
  listRelayProviderPresets,
  getRelayProviderPreset,
  getRelayProviderPresetSummary,
  normalizeRelayProviderInput,
  parseRelayProviderResponse,
  executeRelayProvider
};
