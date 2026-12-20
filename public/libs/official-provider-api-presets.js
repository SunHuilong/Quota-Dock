"use strict";

const {
  apiKeyHeaders,
  asArray,
  balanceMeter,
  bearerHeaders,
  firstNumber,
  firstString,
  firstValue,
  keyAuthorizationHeaders,
  normalizeResetAt,
  rawAuthorizationHeaders,
  requireNumber,
  simplePreset,
  singleBalanceSnapshot,
  slug
} = require("./official-provider-helpers.js");

function parseDeepSeek(response) {
  const balances = asArray(response && response.balance_infos);
  if (!balances.length) {
    throw new Error("DeepSeek 响应缺少余额信息");
  }
  const meters = balances.map((item, index) => {
    const unit = String(item.currency || "CNY").trim().toUpperCase() || "CNY";
    return balanceMeter(
      `balance-${slug(unit, String(index + 1))}`,
      balances.length > 1 ? `${unit} 可用余额` : "可用余额",
      requireNumber(item.total_balance, "DeepSeek 余额"),
      unit
    );
  }).sort((left, right) => {
    const priority = { CNY: 0, USD: 1 };
    return (priority[left.unit] ?? 2) - (priority[right.unit] ?? 2) || left.unit.localeCompare(right.unit);
  });
  return { primaryMeterId: meters[0].id, meters };
}

function isStrictZeroCode(code) {
  if (typeof code === "number") {
    return code === 0;
  }
  if (typeof code === "string") {
    const trimmed = code.trim();
    return Boolean(trimmed) && Number(trimmed) === 0;
  }
  return false;
}

function parseKimi(response, unit) {
  const hasCode = response && response.code !== undefined && response.code !== null;
  if (response && (response.status === false || (hasCode && !isStrictZeroCode(response.code)))) {
    throw new Error("Kimi 余额查询未成功，请检查凭证与账户状态");
  }
  return singleBalanceSnapshot(response, {
    paths: ["data.available_balance", "available_balance", "data.balance", "balance"],
    unit,
    label: "可用余额"
  });
}

function parseStepFun(response, unit) {
  return singleBalanceSnapshot(response, {
    paths: ["balance", "data.balance", "data.available_balance", "data[0].balance", "accounts[0].balance", "account.balance"],
    unit,
    label: "可用余额"
  });
}

function parseBalanceDetail(response, unit) {
  return singleBalanceSnapshot(response, {
    paths: [
      "availableBalance",
      "data.availableBalance",
      "data.balance",
      "balance",
      "data.available_balance",
      "available_balance"
    ],
    unit,
    multiplier: 1 / 10000,
    label: "可用余额"
  });
}

function roundDecimal(value) {
  return Number(value.toFixed(6));
}

function parseOpenRouterCredits(response) {
  const data = response && response.data ? response.data : response;
  const limit = requireNumber(firstValue(data, ["total_credits", "totalCredits"]), "累计充值额度");
  const used = requireNumber(firstValue(data, ["total_usage", "totalUsage"]), "累计已用额度");
  const meters = [
    balanceMeter("account-credits", "账户余额", roundDecimal(limit - used), "USD", { used, limit })
  ];
  const grantCredits = firstNumber(data, ["grant_credits", "grantCredits"], "赠金总额度");
  const grantUsage = firstNumber(data, ["grant_usage", "grantUsage"], "赠金已用额度");
  if (grantCredits !== null && grantCredits > 0) {
    const usedGrant = grantUsage === null ? 0 : grantUsage;
    meters.push({
      id: "grant-credits",
      label: "赠金余额",
      kind: "quota",
      remaining: roundDecimal(Math.max(0, grantCredits - usedGrant)),
      used: usedGrant,
      limit: grantCredits,
      unit: "USD",
      resetAt: null,
      aggregate: false
    });
  }
  return { primaryMeterId: "account-credits", meters };
}

function parseOpenRouterBudgetValues(budget, labelPrefix) {
  const limit = firstNumber(budget, ["limit_usd"], `${labelPrefix}总额度`);
  let used = firstNumber(budget, ["spend_usd"], `${labelPrefix}已用额度`);
  let remaining = firstNumber(budget, ["remaining_usd"], `${labelPrefix}剩余额度`);
  if (remaining === null && limit !== null && used !== null) {
    remaining = roundDecimal(limit - used);
  }
  if (used === null && limit !== null && remaining !== null) {
    used = roundDecimal(limit - remaining);
  }
  return {
    limit,
    used,
    remaining,
    resetAt: normalizeResetAt(firstValue(budget, ["resets_at", "reset_at"]))
  };
}

function parseOpenRouterKey(response) {
  const data = response && response.data ? response.data : response;
  const budgets = asArray(data && data.budgets);
  const keyLimitBudget = budgets.find((item) => item && typeof item === "object" && item.scope === "key_limit") || null;
  const effectiveBudget =
    data && data.effective_budget && typeof data.effective_budget === "object" && !Array.isArray(data.effective_budget)
      ? data.effective_budget
      : null;

  const limit = firstNumber(data, ["limit"], "Key 总额度");
  const limitReset = firstString(data, ["limit_reset"], "").toLowerCase();
  const periodUsagePath = {
    daily: "usage_daily",
    weekly: "usage_weekly",
    monthly: "usage_monthly"
  }[limitReset];
  const periodByokPath = {
    daily: "byok_usage_daily",
    weekly: "byok_usage_weekly",
    monthly: "byok_usage_monthly"
  }[limitReset];

  const meters = [];
  let usedEffectiveBudgetAsPrimary = false;

  if (limit === null && effectiveBudget) {
    const budgetValues = parseOpenRouterBudgetValues(effectiveBudget, "有效预算");
    if (budgetValues.remaining !== null || budgetValues.used !== null) {
      usedEffectiveBudgetAsPrimary = true;
      meters.push({
        id: "key-quota",
        label: budgetValues.remaining === null ? "有效预算已用额度" : "有效预算剩余额度",
        kind: "quota",
        remaining: budgetValues.remaining,
        used: budgetValues.used,
        limit: budgetValues.limit,
        unit: "USD",
        resetAt: budgetValues.resetAt || normalizeResetAt(firstValue(data, ["reset_at"])),
        aggregate: false
      });
    }
  }

  if (!usedEffectiveBudgetAsPrimary) {
    const budgetSpend = keyLimitBudget ? firstNumber(keyLimitBudget, ["spend_usd"], "Key 已用额度") : null;
    const usedPaths = periodUsagePath
      ? [periodUsagePath, "usage"]
      : ["usage", "usage_monthly", "usage_weekly", "usage_daily"];
    let used = budgetSpend;
    if (used === null) {
      used = firstNumber(data, usedPaths, "Key 已用额度");
      if (data && data.include_byok_in_limit === true) {
        const byokPaths = periodByokPath
          ? [periodByokPath, "byok_usage"]
          : ["byok_usage", "byok_usage_monthly", "byok_usage_weekly", "byok_usage_daily"];
        const byokUsed = firstNumber(data, byokPaths, "BYOK 已用额度");
        if (byokUsed !== null) {
          used = roundDecimal((used === null ? 0 : used) + byokUsed);
        }
      }
    }

    let remaining = firstNumber(data, ["limit_remaining", "remaining"], "Key 剩余额度");
    if (remaining === null && keyLimitBudget) {
      remaining = firstNumber(keyLimitBudget, ["remaining_usd"], "Key 剩余额度");
    }
    if (remaining === null && limit !== null && used !== null) {
      remaining = roundDecimal(limit - used);
    }
    if (used === null && limit !== null && remaining !== null) {
      used = roundDecimal(limit - remaining);
    }
    if (remaining === null && used === null) {
      throw new Error("OpenRouter 响应缺少 Key 额度信息");
    }

    const resetAt = normalizeResetAt(
      firstValue(keyLimitBudget, ["resets_at"]) ??
      firstValue(effectiveBudget, ["resets_at"]) ??
      firstValue(data, ["reset_at"])
    );
    meters.push({
      id: "key-quota",
      label: remaining === null ? "Key 已用额度" : "Key 剩余额度",
      kind: "quota",
      remaining,
      used,
      limit,
      unit: "USD",
      resetAt,
      aggregate: false
    });

    if (effectiveBudget && effectiveBudget.scope !== "key_limit") {
      const guardrail = parseOpenRouterBudgetValues(effectiveBudget, "有效预算");
      if (guardrail.remaining !== null || guardrail.used !== null) {
        meters.push({
          id: "effective-budget",
          label: "有效预算护栏",
          kind: "quota",
          remaining: guardrail.remaining,
          used: guardrail.used,
          limit: guardrail.limit,
          unit: "USD",
          resetAt: guardrail.resetAt,
          aggregate: false
        });
      }
    }
  }

  if (
    data &&
    data.is_free_tier === true &&
    data.free_model_daily_requests &&
    typeof data.free_model_daily_requests === "object" &&
    !Array.isArray(data.free_model_daily_requests)
  ) {
    const freeQuota = data.free_model_daily_requests;
    const freeLimit = firstNumber(freeQuota, ["limit"], "免费模型每日额度");
    let freeUsed = firstNumber(freeQuota, ["used"], "免费模型每日已用");
    let freeRemaining = firstNumber(freeQuota, ["remaining"], "免费模型每日剩余");
    if (freeRemaining === null && freeLimit !== null && freeUsed !== null) {
      freeRemaining = Math.max(0, freeLimit - freeUsed);
    }
    if (freeUsed === null && freeLimit !== null && freeRemaining !== null) {
      freeUsed = Math.max(0, freeLimit - freeRemaining);
    }
    if (freeRemaining !== null || freeUsed !== null) {
      meters.push({
        id: "free-model-daily-requests",
        label: "免费模型每日次数",
        kind: "quota",
        remaining: freeRemaining,
        used: freeUsed,
        limit: freeLimit,
        unit: "次",
        resetAt: null,
        aggregate: false
      });
    }
  }

  return { primaryMeterId: "key-quota", meters };
}

function parseXaiBilling(responses) {
  const source = responses || {};
  const prepaidRaw = firstNumber(source.prepaid, ["total.val", "total"], "预付余额");
  const preview = source.preview || {};
  const limitRaw = firstNumber(preview, ["effectiveSpendingLimit"], "后付费上限");
  const usedRaw = firstNumber(
    preview,
    ["coreInvoice.totalWithCorr.val", "coreInvoice.amountAfterVat", "coreInvoice.amountBeforeVat"],
    "后付费已用额度"
  );
  const meters = [];
  if (prepaidRaw !== null) {
    // xAI uses an inverted accounting ledger in USD cents: negative = credit remaining, positive = owed.
    const remaining = prepaidRaw === 0 ? 0 : -prepaidRaw / 100;
    meters.push(balanceMeter("prepaid", "预付余额", remaining, "USD"));
  }
  if (limitRaw !== null || usedRaw !== null) {
    const limit = limitRaw === null ? null : limitRaw / 100;
    const used = usedRaw === null ? null : usedRaw / 100;
    meters.push({
      id: "postpaid",
      label: "本月后付费额度",
      kind: "spend",
      remaining: limit !== null && used !== null ? roundDecimal(limit - used) : null,
      used,
      limit,
      unit: "USD",
      resetAt: null,
      aggregate: false
    });
  }
  if (!meters.length) {
    throw new Error("xAI 响应缺少账单额度信息");
  }
  return { primaryMeterId: meters[0].id, meters };
}

function parseAiHubMix(response) {
  if (response && response.success === false) {
    throw new Error("AIHubMix 余额查询未成功，请检查系统访问令牌");
  }
  const rawQuota = firstValue(response, ["data.quota", "quota"]);
  if (rawQuota !== null) {
    const quota = requireNumber(rawQuota, "AIHubMix 余额");
    return {
      primaryMeterId: "balance",
      meters: [balanceMeter("balance", "可用余额", quota / 500000, "USD")]
    };
  }
  const balance = requireNumber(firstValue(response, ["data.balance", "balance"]), "AIHubMix 余额");
  return {
    primaryMeterId: "balance",
    meters: [balanceMeter("balance", "可用余额", balance, "USD")]
  };
}

function parseVercelAiGateway(response) {
  const remaining = requireNumber(
    firstValue(response, ["balance", "data.balance"]),
    "Vercel AI Gateway 余额"
  );
  const used = firstNumber(response, ["total_used", "data.total_used"], "累计已用额度");
  const meters = [balanceMeter("balance", "可用余额", remaining, "USD", { used })];
  const tokenPass =
    response && response.token_pass && typeof response.token_pass === "object" && !Array.isArray(response.token_pass)
      ? response.token_pass
      : null;
  if (tokenPass) {
    const passRemaining = firstNumber(tokenPass, ["remaining"], "Token Pass 剩余额度");
    if (passRemaining !== null) {
      meters.push({
        id: "token-pass",
        label: "Token Pass 额度",
        kind: "quota",
        remaining: passRemaining,
        used: null,
        limit: null,
        unit: "USD",
        resetAt: normalizeResetAt(firstValue(tokenPass, ["resets_at", "reset_at"])),
        aggregate: false
      });
    }
  }
  return { primaryMeterId: "balance", meters };
}

function parseZenMuxApi(response) {
  if (response && response.success === false) {
    throw new Error("ZenMux 余额查询未成功，请检查 Management API Key");
  }
  const data = response && response.data ? response.data : response;
  const remaining = requireNumber(
    firstValue(data, ["total_credits", "totalCredits"]),
    "ZenMux 余额"
  );
  const unit = firstString(data, ["currency"], "USD").toUpperCase();
  return {
    primaryMeterId: "balance",
    meters: [balanceMeter("balance", "可用余额", remaining, unit)]
  };
}

function parseElevenLabs(response) {
  const limit = requireNumber(
    firstValue(response, ["character_limit", "characterLimit"]),
    "ElevenLabs 总额度"
  );
  const used = requireNumber(
    firstValue(response, ["character_count", "characterCount"]),
    "ElevenLabs 已用额度"
  );
  return {
    primaryMeterId: "subscription-credits",
    meters: [
      {
        id: "subscription-credits",
        label: "订阅额度",
        kind: "quota",
        remaining: Math.max(0, limit - used),
        used,
        limit,
        unit: "Credits",
        resetAt: normalizeResetAt(
          firstValue(response, ["next_character_count_reset_unix", "nextCharacterCountResetUnix"])
        ),
        aggregate: false
      }
    ]
  };
}

function parseFalAi(response) {
  const remaining = requireNumber(
    firstValue(response, ["credits.current_balance", "current_balance"]),
    "Fal.ai 余额"
  );
  const unit = firstString(response, ["credits.currency", "currency"], "USD").toUpperCase();
  return {
    primaryMeterId: "balance",
    meters: [balanceMeter("balance", "可用余额", remaining, unit)]
  };
}

function parsePoeApi(response) {
  const remaining = requireNumber(
    firstValue(response, ["current_point_balance", "data.current_point_balance"]),
    "Poe 积分余额"
  );
  return {
    primaryMeterId: "balance",
    meters: [balanceMeter("balance", "可用积分", remaining, "Points", { aggregate: false })]
  };
}

function parseVeniceAi(response) {
  const balances =
    response && response.balances && typeof response.balances === "object" && !Array.isArray(response.balances)
      ? response.balances
      : null;
  if (!balances) {
    throw new Error("Venice AI 响应缺少余额信息");
  }
  const hasUsdField = Object.prototype.hasOwnProperty.call(balances, "usd");
  const usd = firstNumber(balances, ["usd"], "Venice USD 余额");
  const diem = firstNumber(balances, ["diem"], "Venice DIEM 余额");
  const diemAllocation = firstNumber(
    response,
    ["diemEpochAllocation", "diem_epoch_allocation"],
    "Venice DIEM 周期总额度"
  );
  if (usd === null && !hasUsdField && diem === null) {
    throw new Error("Venice AI 响应缺少余额信息");
  }
  // Venice OpenAPI specifies balances.usd is null when zero.
  const meters = [balanceMeter("balance-usd", "USD 可用余额", usd === null ? 0 : usd, "USD")];
  if (diem !== null || (diemAllocation !== null && diemAllocation > 0)) {
    const diemLimit = diemAllocation !== null && diemAllocation > 0 ? diemAllocation : null;
    const diemRemaining = diem === null ? 0 : diem;
    const diemUsed = diemLimit !== null ? roundDecimal(Math.max(0, diemLimit - diemRemaining)) : null;
    meters.push({
      id: "diem",
      label: "DIEM 周期额度",
      kind: "quota",
      remaining: diemRemaining,
      used: diemUsed,
      limit: diemLimit,
      unit: "DIEM",
      resetAt: null,
      aggregate: false
    });
  }
  return { primaryMeterId: "balance-usd", meters };
}

function parseNanoGptApi(response) {
  if (response && response.error !== undefined && response.error !== null && response.usd_balance === undefined) {
    throw new Error("NanoGPT 余额查询未成功，请检查 API Key");
  }
  const remaining = requireNumber(
    firstValue(response, ["usd_balance", "data.usd_balance"]),
    "NanoGPT 余额"
  );
  return {
    primaryMeterId: "balance",
    meters: [balanceMeter("balance", "可用余额", remaining, "USD")]
  };
}

function parseFirecrawl(response) {
  if (response && response.success === false) {
    throw new Error("Firecrawl 额度查询未成功，请检查 API Key");
  }
  const data = response && response.data ? response.data : response;
  const remaining = requireNumber(
    firstValue(data, ["remainingCredits", "remaining_credits"]),
    "Firecrawl 剩余额度"
  );
  const rawLimit = firstNumber(data, ["planCredits", "plan_credits"], "Firecrawl 套餐额度");
  const limit = rawLimit !== null && rawLimit > 0 ? rawLimit : null;
  const used = limit !== null ? Math.max(0, limit - remaining) : null;
  return {
    primaryMeterId: "credits",
    meters: [
      {
        id: "credits",
        label: "可用 Credits",
        kind: "quota",
        remaining,
        used,
        limit,
        unit: "Credits",
        resetAt: normalizeResetAt(firstValue(data, ["billingPeriodEnd", "billing_period_end"])),
        aggregate: false
      }
    ]
  };
}

const API_PRESETS = [
  simplePreset({
    id: "deepseek-api",
    name: "DeepSeek API",
    category: "api",
    supportsCurrencyOverride: false,
    defaultUnit: "CNY",
    url: "https://api.deepseek.com/user/balance",
    parse: parseDeepSeek
  }),
  simplePreset({
    id: "kimi-api-cn",
    name: "Kimi API（国内）",
    category: "api",
    defaultUnit: "CNY",
    credentialHelp: "请使用 Kimi 国内开放平台（platform.kimi.com）API Key，与国际站不互通",
    url: "https://api.moonshot.cn/v1/users/me/balance",
    parse: (response) => parseKimi(response, "CNY")
  }),
  simplePreset({
    id: "kimi-api-global",
    name: "Kimi API（国际）",
    category: "api",
    defaultUnit: "USD",
    credentialHelp: "请使用 Kimi 国际开放平台（platform.kimi.ai）API Key，与国内站不互通",
    url: "https://api.moonshot.ai/v1/users/me/balance",
    parse: (response) => parseKimi(response, "USD")
  }),
  simplePreset({
    id: "stepfun-api",
    name: "阶跃星辰 StepFun API（国内）",
    category: "api",
    defaultUnit: "CNY",
    credentialHelp: "请使用阶跃星辰国内站（platform.stepfun.com）API Key，与国际站不互通",
    url: "https://api.stepfun.com/v1/accounts",
    parse: (response) => parseStepFun(response, "CNY")
  }),
  simplePreset({
    id: "stepfun-api-global",
    name: "阶跃星辰 StepFun API（国际）",
    category: "api",
    defaultUnit: "USD",
    credentialHelp: "请使用阶跃星辰国际站（platform.stepfun.ai）API Key，与国内站不互通",
    url: "https://api.stepfun.ai/v1/accounts",
    parse: (response) => parseStepFun(response, "USD")
  }),
  simplePreset({
    id: "ppio",
    name: "PPIO 派欧算力",
    category: "api",
    defaultUnit: "CNY",
    credentialPlaceholder: "ppsk_...",
    url: "https://api.ppio.com/openapi/v1/billing/balance/detail",
    headers: (key) => bearerHeaders(key, { "Content-Type": "application/json" }),
    parse: (response) => parseBalanceDetail(response, "CNY")
  }),
  simplePreset({
    id: "novita-ai",
    name: "Novita AI",
    category: "api",
    defaultUnit: "USD",
    url: "https://api.novita.ai/openapi/v1/billing/balance/detail",
    headers: (key) => bearerHeaders(key, { "Content-Type": "application/json" }),
    parse: (response) => parseBalanceDetail(response, "USD")
  }),
  simplePreset({
    id: "openrouter-credits",
    name: "OpenRouter 账户余额",
    category: "api",
    defaultUnit: "USD",
    credentialLabel: "API Key / Management Key",
    credentialPlaceholder: "sk-or-...",
    credentialHelp: "个人账户可用普通 API Key 或 Management Key；组织账户需使用组织 Management Key",
    url: "https://openrouter.ai/api/v1/credits",
    parse: parseOpenRouterCredits
  }),
  simplePreset({
    id: "openrouter-key",
    name: "OpenRouter API Key 额度",
    category: "api",
    defaultUnit: "USD",
    credentialPlaceholder: "sk-or-...",
    credentialHelp: "查询单个 API Key 限额与有效预算；如需账户总余额请使用 OpenRouter 账户余额",
    url: "https://openrouter.ai/api/v1/key",
    parse: parseOpenRouterKey
  }),
  {
    id: "xai-billing",
    name: "xAI / Grok 余额",
    category: "api",
    defaultUnit: "USD",
    credentialLabel: "Management Key",
    credentialPlaceholder: "xai-...",
    credentialHelp: "需要含账单读取权限的 Management Key；预付余额中当期消耗于账单日结算，可结合后付费预览查看当期消费",
    secondaryCredential: {
      key: "teamId",
      label: "Team ID（可选）",
      placeholder: "留空将自动识别 Team ID",
      help: "Team 级密钥可留空自动识别；组织级密钥请填写目标 Team ID",
      required: false,
      sensitive: false
    },
    parse: parseXaiBilling,
    async execute(context) {
      const headers = bearerHeaders(context.apiKey);
      let teamId = String(context.secondaryCredential || "").trim();
      if (!teamId) {
        const validation = await context.requestJson({
          url: "https://management-api.x.ai/auth/management-keys/validation",
          method: "GET",
          headers
        });
        const paths =
          validation && validation.scope === "SCOPE_TEAM"
            ? ["scopeId", "teamId"]
            : ["teamId"];
        teamId = firstString(validation, paths, "");
        if (!teamId) {
          throw new Error("无法自动识别 xAI Team ID，请使用 Team 范围 Management Key 或填写 Team ID");
        }
      }
      const encodedTeamId = encodeURIComponent(teamId);
      const [prepaidResult, previewResult] = await Promise.allSettled([
        context.requestJson({
          url: `https://management-api.x.ai/v1/billing/teams/${encodedTeamId}/prepaid/balance`,
          method: "GET",
          headers
        }),
        context.requestJson({
          url: `https://management-api.x.ai/v1/billing/teams/${encodedTeamId}/postpaid/invoice/preview`,
          method: "GET",
          headers
        })
      ]);
      if (prepaidResult.status === "rejected" && previewResult.status === "rejected") {
        throw prepaidResult.reason || previewResult.reason;
      }
      return parseXaiBilling({
        prepaid: prepaidResult.status === "fulfilled" ? prepaidResult.value : null,
        preview: previewResult.status === "fulfilled" ? previewResult.value : null
      });
    }
  },
  simplePreset({
    id: "vercel-ai-gateway",
    name: "Vercel AI Gateway",
    category: "api",
    defaultUnit: "USD",
    credentialLabel: "AI Gateway API Key",
    credentialPlaceholder: "vck_...",
    url: "https://ai-gateway.vercel.sh/v1/credits",
    parse: parseVercelAiGateway
  }),
  simplePreset({
    id: "zenmux-api",
    name: "ZenMux 按量余额",
    category: "api",
    defaultUnit: "USD",
    credentialLabel: "Management API Key",
    credentialPlaceholder: "Management API Key",
    credentialHelp: "需使用 2026-11-10 后的新版 Management API Key（普通 API Key 与旧版 sk-mg-v1-* 不可用）",
    url: "https://zenmux.ai/api/v1/management/payg/balance",
    parse: parseZenMuxApi
  }),
  simplePreset({
    id: "aihubmix",
    name: "AIHubMix",
    category: "api",
    defaultUnit: "USD",
    credentialLabel: "System Access Token",
    credentialPlaceholder: "fd...",
    credentialHelp: "请使用 fd 开头的 Manage Key / System Access Token，普通 API Key 无法查询账户额度",
    url: "https://aihubmix.com/api/user/self",
    headers: (key) => rawAuthorizationHeaders(key, { "Content-Type": "application/json" }),
    parse: parseAiHubMix
  }),
  simplePreset({
    id: "venice-ai",
    name: "Venice AI",
    category: "api",
    defaultUnit: "USD",
    credentialLabel: "Admin API Key",
    credentialPlaceholder: "Admin API Key",
    credentialHelp: "需使用 Admin API Key（普通推理 Key 会返回 401）",
    url: "https://api.venice.ai/api/v1/billing/balance",
    parse: parseVeniceAi
  }),
  simplePreset({
    id: "nanogpt-api",
    name: "NanoGPT 按量余额",
    category: "api",
    defaultUnit: "USD",
    credentialPlaceholder: "UUID API Key",
    method: "POST",
    url: "https://api.nano-gpt.com/api/check-balance",
    headers: (key) => apiKeyHeaders(key, null, "x-api-key"),
    parse: parseNanoGptApi
  }),
  simplePreset({
    id: "fal-ai",
    name: "Fal.ai",
    category: "api",
    defaultUnit: "USD",
    credentialHelp: "需包含 billing:usage:read 权限（如 BILLING / READONLY / FULL 密钥）",
    url: "https://api.fal.ai/v1/account/billing?expand=credits",
    headers: (key) => keyAuthorizationHeaders(key),
    parse: parseFalAi
  }),
  simplePreset({
    id: "elevenlabs",
    name: "ElevenLabs",
    category: "api",
    supportsCurrencyOverride: false,
    defaultUnit: "Credits",
    credentialPlaceholder: "sk_...",
    credentialHelp: "通过 xi-api-key 鉴权，需包含 user_read 权限",
    url: "https://api.elevenlabs.io/v1/user/subscription",
    headers: (key) => apiKeyHeaders(key, null, "xi-api-key"),
    parse: parseElevenLabs
  }),
  simplePreset({
    id: "poe-api",
    name: "Poe API",
    category: "api",
    supportsCurrencyOverride: false,
    defaultUnit: "Points",
    credentialPlaceholder: "Poe API Key",
    url: "https://api.poe.com/usage/current_balance",
    parse: parsePoeApi
  }),
  simplePreset({
    id: "firecrawl",
    name: "Firecrawl",
    category: "api",
    supportsCurrencyOverride: false,
    defaultUnit: "Credits",
    credentialPlaceholder: "fc-...",
    url: "https://api.firecrawl.dev/v2/team/credit-usage",
    parse: parseFirecrawl
  })
];

module.exports = { API_PRESETS };
