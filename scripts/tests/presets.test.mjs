import assert from "node:assert/strict";
import test from "node:test";
import { require } from "./helpers.mjs";

const {
  executeOfficialProvider,
  getOfficialProviderPreset,
  getRetiredOfficialProvider,
  listOfficialProviderPresets,
  normalizeOfficialProviderInput,
  parseOfficialProviderResponse
} = require("../../public/libs/official-provider-presets.js");

const {
  normalizeResetAt,
  numberValue
} = require("../../public/libs/official-provider-helpers.js");

const { API_PRESETS } = require("../../public/libs/official-provider-api-presets.js");
const { PLAN_PRESETS } = require("../../public/libs/official-provider-plan-presets.js");
const { meterRemainingPercent } = require("../../public/libs/quota-core.js");

const EXPECTED_ACTIVE_IDS = [
  "deepseek-api",
  "kimi-api-cn",
  "kimi-api-global",
  "stepfun-api",
  "stepfun-api-global",
  "ppio",
  "novita-ai",
  "openrouter-credits",
  "openrouter-key",
  "xai-billing",
  "vercel-ai-gateway",
  "zenmux-api",
  "aihubmix",
  "venice-ai",
  "nanogpt-api",
  "fal-ai",
  "elevenlabs",
  "poe-api",
  "firecrawl",
  "minimax-token-plan-cn",
  "minimax-token-plan",
  "glm-coding-plan-cn",
  "zai-coding-plan",
  "kimi-code-cn",
  "kimi-code-global",
  "zenmux-plan",
  "nanogpt-plan"
];

const EXPECTED_RETIRED_IDS = [
  "siliconflow-cn",
  "siliconflow-global",
  "302ai",
  "openai-organization",
  "anthropic-organization"
];

test("preset index preserves order, safe summaries, 2-field contracts, and retirements", () => {
  const presets = listOfficialProviderPresets();
  assert.equal(presets.length, API_PRESETS.length + PLAN_PRESETS.length, "PRESET_ORDER must include every API & Plan preset");
  assert.deepEqual(
    presets.map((preset) => preset.id),
    EXPECTED_ACTIVE_IDS
  );
  assert.ok(presets.every((preset) => !("url" in preset) && !("headers" in preset) && !("parse" in preset)));
  assert.ok(presets.every((preset) => preset.credentialFieldCount === 1 || preset.credentialFieldCount === 2));

  const aihubmix = presets.find((preset) => preset.id === "aihubmix");
  assert.equal(aihubmix.credentialLabel, "System Access Token");
  assert.match(aihubmix.credentialHelp, /Manage Key/);

  const openRouterKey = presets.find((preset) => preset.id === "openrouter-key");
  assert.equal(openRouterKey.credentialPlaceholder, "sk-or-...");

  const ppio = presets.find((preset) => preset.id === "ppio");
  assert.equal(ppio.credentialPlaceholder, "ppsk_...");
  assert.equal(ppio.defaultUnit, "CNY");

  const xai = presets.find((preset) => preset.id === "xai-billing");
  assert.equal(xai.credentialFieldCount, 2);
  assert.deepEqual(xai.secondaryCredential, {
    key: "teamId",
    label: "Team ID（可选）",
    placeholder: "留空将自动识别 Team ID",
    help: "Team 级密钥可留空自动识别；组织级密钥请填写目标 Team ID",
    required: false,
    sensitive: false
  });

  const deepseek = presets.find((preset) => preset.id === "deepseek-api");
  assert.equal(deepseek.credentialFieldCount, 1);
  assert.equal(deepseek.secondaryCredential, null);

  for (const id of ["elevenlabs", "poe-api", "firecrawl"]) {
    assert.equal(presets.find((preset) => preset.id === id).supportsCurrencyOverride, false, id);
  }

  for (const retiredId of EXPECTED_RETIRED_IDS) {
    assert.equal(getOfficialProviderPreset(retiredId), null, `${retiredId} must not be executable`);
    assert.ok(getRetiredOfficialProvider(retiredId)?.reason, `${retiredId} must preserve retired metadata`);
    assert.throws(() => parseOfficialProviderResponse(retiredId, {}), /不可用/);
  }
  assert.equal(getRetiredOfficialProvider("openrouter-credits"), null);
  assert.equal(getRetiredOfficialProvider("xai-billing"), null);
});

test("shared helpers strictly reject non-numeric types and non-positive reset timestamps", () => {
  assert.equal(numberValue(null, "字段"), null);
  assert.equal(numberValue(undefined, "字段"), null);
  assert.equal(numberValue("   ", "字段"), null);
  assert.equal(numberValue(0, "字段"), 0);
  assert.equal(numberValue("42.5", "字段"), 42.5);

  for (const bad of [false, true, [], [1], {}, NaN, Infinity, "abc"]) {
    assert.throws(() => numberValue(bad, "余额字段"), /不是有效数字/);
  }

  assert.equal(normalizeResetAt(0), null);
  assert.equal(normalizeResetAt(-100), null);
  assert.equal(normalizeResetAt(false), null);
  assert.equal(normalizeResetAt([]), null);
  assert.equal(normalizeResetAt(1738356858), new Date(1738356858 * 1000).toISOString());
  assert.equal(normalizeResetAt(1788652800000), new Date(1788652800000).toISOString());
  assert.equal(normalizeResetAt("2025-12-23T05:24:18.443553353Z"), "2025-12-23T05:24:18.443Z");
});

test("official input normalization applies preset capabilities and secondary credentials", () => {
  assert.deepEqual(
    normalizeOfficialProviderInput({
      officialPresetId: "deepseek-api",
      name: "",
      apiKey: " key ",
      secondaryCredential: "ignored-on-1-field",
      clearSecondaryCredential: true,
      manualLimit: "100",
      currencyOverride: " cny ",
      refreshIntervalMinutes: 45
    }),
    {
      mode: "official",
      officialPresetId: "deepseek-api",
      name: "DeepSeek API",
      apiKey: "key",
      secondaryCredential: "",
      clearSecondaryCredential: false,
      manualLimit: 100,
      currencyOverride: "",
      refreshIntervalMinutes: 45
    }
  );

  const xaiOptional = normalizeOfficialProviderInput({
    officialPresetId: "xai-billing",
    apiKey: " xai-mgmt ",
    secondaryCredential: "",
    refreshIntervalMinutes: 30
  });
  assert.equal(xaiOptional.apiKey, "xai-mgmt");
  assert.equal(xaiOptional.secondaryCredential, "");
  assert.equal(xaiOptional.clearSecondaryCredential, false);

  const xaiWithTeam = normalizeOfficialProviderInput({
    officialPresetId: "xai-billing",
    apiKey: "xai-mgmt",
    secondaryCredential: " team-123 ",
    clearSecondaryCredential: false,
    refreshIntervalMinutes: 30
  });
  assert.equal(xaiWithTeam.secondaryCredential, "team-123");

  const xaiClearTeam = normalizeOfficialProviderInput(
    {
      officialPresetId: "xai-billing",
      apiKey: "",
      secondaryCredential: "",
      clearSecondaryCredential: true,
      refreshIntervalMinutes: 30
    },
    { isUpdate: true }
  );
  assert.equal(xaiClearTeam.clearSecondaryCredential, true);

  const plan = normalizeOfficialProviderInput({
    officialPresetId: "minimax-token-plan",
    apiKey: "key",
    manualLimit: 100,
    currencyOverride: "USD",
    refreshIntervalMinutes: 30
  });
  assert.equal(plan.manualLimit, null);
  assert.equal(plan.currencyOverride, "");

  assert.throws(() => normalizeOfficialProviderInput({ officialPresetId: "siliconflow-global", apiKey: "key" }), /不可用/);
  assert.throws(() => normalizeOfficialProviderInput({ officialPresetId: "302ai", apiKey: "key" }), /不可用/);
  assert.throws(() => normalizeOfficialProviderInput({ officialPresetId: "missing", apiKey: "key" }), /不可用/);
});

test("active pay-as-you-go API parsers handle core schemas and bugfixes", () => {
  const deepSeek = parseOfficialProviderResponse(
    "deepseek-api",
    {
      is_available: true,
      balance_infos: [
        { currency: "USD", total_balance: "3.25" },
        { currency: "CNY", total_balance: "88.5" }
      ]
    },
    { manualLimit: 100 }
  );
  assert.equal(deepSeek.meters.length, 2);
  assert.equal(deepSeek.meters[0].unit, "CNY");
  assert.equal(deepSeek.meters[0].limit, 100);

  // StepFun prefers top-level `balance` over legacy nested fields.
  const stepFunTop = parseOfficialProviderResponse("stepfun-api", {
    balance: "42.5",
    data: { balance: "999" }
  });
  assert.equal(stepFunTop.meters[0].remaining, 42.5);
  assert.equal(stepFunTop.meters[0].unit, "CNY");

  const stepFunGlobal = parseOfficialProviderResponse("stepfun-api-global", { balance: 18.25 });
  assert.equal(stepFunGlobal.meters[0].remaining, 18.25);
  assert.equal(stepFunGlobal.meters[0].unit, "USD");

  // AIHubMix divides quota by 500000, but NEVER divides USD balance fallback by 500000.
  assert.equal(parseOfficialProviderResponse("aihubmix", { data: { quota: 2500000 } }).meters[0].remaining, 5);
  assert.equal(parseOfficialProviderResponse("aihubmix", { data: { balance: 12.5 } }).meters[0].remaining, 12.5);
  assert.equal(parseOfficialProviderResponse("aihubmix", { balance: "7.25" }).meters[0].remaining, 7.25);

  const simpleFixtures = [
    ["kimi-api-cn", { code: 0, status: true, data: { available_balance: "12.5" } }, 12.5, "CNY"],
    ["kimi-api-global", { code: "0", status: true, data: { balance: 9 } }, 9, "USD"],
    ["ppio", { availableBalance: "1000000" }, 100, "CNY"],
    ["novita-ai", { availableBalance: 123400 }, 12.34, "USD"],
    ["zenmux-api", { success: true, data: { currency: "usd", total_credits: 482.74, top_up_credits: 35, bonus_credits: 447.74 } }, 482.74, "USD"],
    ["fal-ai", { username: "my-team", credits: { current_balance: 24.5, currency: "USD" } }, 24.5, "USD"],
    ["poe-api", { current_point_balance: 1500 }, 1500, "Points"],
    ["nanogpt-api", { usd_balance: "129.46956147", nano_balance: "26.71" }, 129.46956147, "USD"]
  ];
  for (const [id, fixture, remaining, unit] of simpleFixtures) {
    const snapshot = parseOfficialProviderResponse(id, fixture);
    assert.equal(snapshot.meters[0].remaining, remaining, id);
    assert.equal(snapshot.meters[0].unit, unit, id);
  }
  assert.equal(parseOfficialProviderResponse("poe-api", { current_point_balance: 1500 }).meters[0].aggregate, false);

  // Vercel AI Gateway balance + optional Token Pass
  const vercel = parseOfficialProviderResponse("vercel-ai-gateway", {
    balance: "95.50",
    total_used: "4.50",
    token_pass: { remaining: "12.34", resets_at: "2026-12-01T00:00:00.000Z" }
  });
  assert.equal(vercel.meters.length, 2);
  assert.deepEqual(
    [vercel.meters[0].remaining, vercel.meters[0].used, vercel.meters[0].aggregate],
    [95.5, 4.5, true]
  );
  assert.deepEqual(
    [vercel.meters[1].id, vercel.meters[1].remaining, vercel.meters[1].resetAt, vercel.meters[1].aggregate],
    ["token-pass", 12.34, "2026-12-01T00:00:00.000Z", false]
  );

  // ElevenLabs subscription credits + reset timestamp + overage clamp
  const eleven = parseOfficialProviderResponse("elevenlabs", {
    tier: "creator",
    character_count: 1000,
    character_limit: 10000,
    next_character_count_reset_unix: 1738356858
  });
  assert.deepEqual(
    [eleven.meters[0].remaining, eleven.meters[0].used, eleven.meters[0].limit, eleven.meters[0].unit, eleven.meters[0].aggregate],
    [9000, 1000, 10000, "Credits", false]
  );
  assert.equal(eleven.meters[0].resetAt, new Date(1738356858 * 1000).toISOString());

  const elevenOverage = parseOfficialProviderResponse("elevenlabs", {
    character_count: 12000,
    character_limit: 10000
  });
  assert.deepEqual([elevenOverage.meters[0].remaining, elevenOverage.meters[0].used], [0, 12000]);

  // Firecrawl credits + billingPeriodEnd + extra credits clamp
  const firecrawl = parseOfficialProviderResponse("firecrawl", {
    success: true,
    data: {
      remainingCredits: 1000,
      planCredits: 500000,
      billingPeriodStart: "2026-12-01T00:00:00Z",
      billingPeriodEnd: "2026-12-31T23:59:59Z"
    }
  });
  assert.deepEqual(
    [firecrawl.meters[0].remaining, firecrawl.meters[0].used, firecrawl.meters[0].limit, firecrawl.meters[0].unit, firecrawl.meters[0].aggregate],
    [1000, 499000, 500000, "Credits", false]
  );
  assert.equal(firecrawl.meters[0].resetAt, "2026-12-31T23:59:59.000Z");

  const firecrawlExtra = parseOfficialProviderResponse("firecrawl", {
    success: true,
    data: { remainingCredits: 600000, planCredits: 500000 }
  });
  assert.equal(firecrawlExtra.meters[0].used, 0);
  assert.equal(meterRemainingPercent(firecrawlExtra.meters[0]), 100);

  // Venice AI: USD primary + optional DIEM secondary, plus null USD = 0 per OpenAPI
  const venice = parseOfficialProviderResponse("venice-ai", {
    canConsume: true,
    consumptionCurrency: "DIEM",
    balances: { diem: 90.5, usd: 25, bundledCredits: 10, earnedCredits: 5 },
    diemEpochAllocation: 100
  });
  assert.equal(venice.meters.length, 2);
  assert.deepEqual([venice.meters[0].remaining, venice.meters[0].unit, venice.meters[0].aggregate], [25, "USD", true]);
  assert.deepEqual(
    [venice.meters[1].id, venice.meters[1].remaining, venice.meters[1].used, venice.meters[1].limit, venice.meters[1].unit, venice.meters[1].aggregate],
    ["diem", 90.5, 9.5, 100, "DIEM", false]
  );

  const veniceZeroUsd = parseOfficialProviderResponse("venice-ai", {
    canConsume: true,
    balances: { diem: null, usd: null },
    diemEpochAllocation: 0
  });
  assert.equal(veniceZeroUsd.meters.length, 1);
  assert.equal(veniceZeroUsd.meters[0].remaining, 0);
  assert.throws(() => parseOfficialProviderResponse("venice-ai", {}), /缺少余额信息/);
});

test("revived openrouter-credits and xai-billing handle grants, inverted ledger, and 2-field execution", async () => {
  // OpenRouter Credits with grants
  const creditsWithGrant = parseOfficialProviderResponse("openrouter-credits", {
    data: { total_credits: 100, total_usage: 35.5, grant_credits: 20, grant_usage: 5 }
  });
  assert.equal(creditsWithGrant.meters.length, 2);
  assert.deepEqual(
    [creditsWithGrant.meters[0].id, creditsWithGrant.meters[0].remaining, creditsWithGrant.meters[0].used, creditsWithGrant.meters[0].limit, creditsWithGrant.meters[0].aggregate],
    ["account-credits", 64.5, 35.5, 100, true]
  );
  assert.deepEqual(
    [creditsWithGrant.meters[1].id, creditsWithGrant.meters[1].remaining, creditsWithGrant.meters[1].used, creditsWithGrant.meters[1].limit, creditsWithGrant.meters[1].aggregate],
    ["grant-credits", 15, 5, 20, false]
  );

  const creditsNoGrant = parseOfficialProviderResponse("openrouter-credits", {
    data: { total_credits: 50, total_usage: 10, grant_credits: 0, grant_usage: 0 }
  });
  assert.equal(creditsNoGrant.meters.length, 1);

  // xAI Billing: CRITICAL sign fix (-prepaidRaw / 100, NOT Math.abs)
  const xaiPositive = parseOfficialProviderResponse("xai-billing", {
    prepaid: { total: { val: "-2433" } },
    preview: { effectiveSpendingLimit: 5000, coreInvoice: { totalWithCorr: { val: "1250" } } }
  });
  assert.equal(xaiPositive.meters.length, 2);
  assert.deepEqual([xaiPositive.meters[0].id, xaiPositive.meters[0].remaining, xaiPositive.meters[0].aggregate], ["prepaid", 24.33, true]);
  assert.deepEqual([xaiPositive.meters[1].id, xaiPositive.meters[1].remaining, xaiPositive.meters[1].used, xaiPositive.meters[1].limit, xaiPositive.meters[1].aggregate], ["postpaid", 37.5, 12.5, 50, false]);

  const xaiDeficit = parseOfficialProviderResponse("xai-billing", {
    prepaid: { total: { val: "500" } }
  });
  assert.equal(xaiDeficit.meters[0].remaining, -5);

  const xaiZero = parseOfficialProviderResponse("xai-billing", {
    prepaid: { total: { val: "0" } }
  });
  assert.ok(Object.is(xaiZero.meters[0].remaining, 0));

  // Auto-discover scopeId when Team ID omitted + Promise.allSettled partial failure tolerance
  const autoUrls = [];
  const autoResult = await executeOfficialProvider("xai-billing", "xai-mgmt-key", async (config) => {
    autoUrls.push(config.url);
    if (config.url.endsWith("/validation")) {
      return { scope: "SCOPE_TEAM", scopeId: "team-auto-1" };
    }
    if (config.url.includes("/prepaid/balance")) {
      return { total: { val: "-1500" } };
    }
    throw Object.assign(new Error("not found"), { statusCode: 404 });
  });
  assert.equal(autoUrls.length, 3);
  assert.ok(autoUrls[1].includes("/teams/team-auto-1/prepaid/balance"));
  assert.equal(autoResult.meters.length, 1);
  assert.equal(autoResult.meters[0].remaining, 15);

  // Explicit Team ID skips /validation round-trip
  const explicitUrls = [];
  const explicitResult = await executeOfficialProvider(
    "xai-billing",
    { primary: "xai-org-key", secondary: "team-explicit-9" },
    async (config) => {
      explicitUrls.push(config.url);
      if (config.url.includes("/prepaid/balance")) {
        return { total: { val: "-3200" } };
      }
      return { effectiveSpendingLimit: 10000, coreInvoice: { totalWithCorr: { val: "2000" } } };
    }
  );
  assert.equal(explicitUrls.length, 2);
  assert.ok(explicitUrls.every((url) => url.includes("/teams/team-explicit-9/")));
  assert.equal(explicitResult.meters[0].remaining, 32);

  // Org-scoped key without Team ID must NOT send org scopeId as teamId
  await assert.rejects(
    executeOfficialProvider("xai-billing", "xai-org-key", async () => ({
      scope: "SCOPE_ORG",
      scopeId: "org-999"
    })),
    /Team ID/
  );

  // Postpaid-only team succeeds when prepaid 404s; rejects when both fail
  const postpaidOnly = await executeOfficialProvider(
    "xai-billing",
    { primary: "xai-key", secondary: "team-post" },
    async ({ url }) => {
      if (url.includes("/prepaid/balance")) {
        throw Object.assign(new Error("no prepaid"), { statusCode: 404 });
      }
      return { effectiveSpendingLimit: 2000, coreInvoice: { totalWithCorr: { val: "500" } } };
    }
  );
  assert.equal(postpaidOnly.meters.length, 1);
  assert.equal(postpaidOnly.meters[0].id, "postpaid");

  await assert.rejects(
    executeOfficialProvider("xai-billing", { primary: "xai-key", secondary: "team-bad" }, async () => {
      throw new Error("forbidden");
    }),
    /forbidden/
  );

  // Execution contract validation for empty primary & non-function requestJson
  await assert.rejects(
    executeOfficialProvider("xai-billing", { primary: "", secondary: "team-1" }, async () => ({})),
    /请填写/
  );
  await assert.rejects(
    executeOfficialProvider("deepseek-api", "k", null),
    TypeError
  );
});

test("OpenRouter key handles BYOK limits, budgets resets_at, effective_budget, and free tier", () => {
  // Existing period usage without include_byok_in_limit ignores byok_usage_*
  for (const period of ["daily", "weekly", "monthly"]) {
    const snapshot = parseOfficialProviderResponse("openrouter-key", {
      data: {
        limit: 20,
        limit_remaining: 12,
        usage: 900,
        [`usage_${period}`]: 3,
        limit_reset: period,
        byok_usage: 100,
        byok_usage_daily: 100
      }
    });
    const meter = snapshot.meters[0];
    assert.deepEqual([meter.remaining, meter.used, meter.resetAt, meter.aggregate], [12, 3, null, false]);
  }

  // include_byok_in_limit: true adds matching period byok_usage_* when budgets absent
  const byokTopLevel = parseOfficialProviderResponse("openrouter-key", {
    data: {
      limit: 100,
      limit_remaining: 57.12,
      usage_monthly: 25.5,
      byok_usage_monthly: 17.38,
      include_byok_in_limit: true,
      limit_reset: "monthly"
    }
  });
  assert.equal(byokTopLevel.meters[0].used, 42.88);
  assert.equal(byokTopLevel.meters[0].remaining, 57.12);

  // budgets key_limit spend_usd & resets_at + secondary workspace effective_budget guardrail + paid hides free tier
  const withBudgets = parseOfficialProviderResponse("openrouter-key", {
    data: {
      limit: 100,
      limit_remaining: 57.12,
      usage_monthly: 25.5,
      include_byok_in_limit: true,
      is_free_tier: false,
      free_model_daily_requests: { limit: 50, remaining: 50, used: 0 },
      budgets: [
        {
          scope: "key_limit",
          limit_usd: 100,
          spend_usd: 42.88,
          remaining_usd: 57.12,
          resets_at: "2027-01-01T00:00:00Z"
        }
      ],
      effective_budget: {
        scope: "workspace",
        limit_usd: 50,
        spend_usd: 32.5,
        remaining_usd: 17.5,
        resets_at: "2026-12-31T00:00:00Z"
      }
    }
  });
  assert.equal(withBudgets.meters.length, 2);
  assert.deepEqual(
    [withBudgets.meters[0].used, withBudgets.meters[0].remaining, withBudgets.meters[0].resetAt],
    [42.88, 57.12, "2027-01-01T00:00:00.000Z"]
  );
  assert.deepEqual(
    [withBudgets.meters[1].id, withBudgets.meters[1].remaining, withBudgets.meters[1].limit, withBudgets.meters[1].resetAt],
    ["effective-budget", 17.5, 50, "2026-12-31T00:00:00.000Z"]
  );

  // limit === null falls back to effective_budget without duplicating guardrail
  const fallbackEffective = parseOfficialProviderResponse("openrouter-key", {
    data: {
      limit: null,
      limit_remaining: null,
      usage: 12,
      is_free_tier: true,
      free_model_daily_requests: { limit: 50, remaining: 42, used: 8 },
      effective_budget: {
        scope: "member",
        limit_usd: 40,
        spend_usd: 12,
        remaining_usd: 28,
        resets_at: "2026-12-25T00:00:00Z"
      }
    }
  });
  assert.equal(fallbackEffective.meters.length, 2);
  assert.deepEqual(
    [fallbackEffective.meters[0].id, fallbackEffective.meters[0].remaining, fallbackEffective.meters[0].limit, fallbackEffective.meters[0].resetAt],
    ["key-quota", 28, 40, "2026-12-25T00:00:00.000Z"]
  );
  assert.deepEqual(
    [fallbackEffective.meters[1].id, fallbackEffective.meters[1].remaining, fallbackEffective.meters[1].used, fallbackEffective.meters[1].limit, fallbackEffective.meters[1].unit],
    ["free-model-daily-requests", 42, 8, 50, "次"]
  );

  // Unlimited key with no effective_budget still works
  const unlimited = parseOfficialProviderResponse("openrouter-key", {
    data: { limit: null, limit_remaining: null, usage: 0, limit_reset: null, effective_budget: null }
  }).meters[0];
  assert.deepEqual([unlimited.remaining, unlimited.used, unlimited.limit], [null, 0, null]);

  // effective_budget with scope === "key_limit" is not duplicated as a secondary guardrail
  const keyLimitEffective = parseOfficialProviderResponse("openrouter-key", {
    data: {
      limit: 100,
      usage_monthly: 25.5,
      byok_usage_monthly: 17.38,
      include_byok_in_limit: true,
      limit_reset: "monthly",
      effective_budget: {
        scope: "key_limit",
        limit_usd: 100,
        spend_usd: 42.88,
        remaining_usd: 57.12,
        resets_at: "2027-01-01T00:00:00Z"
      }
    }
  });
  assert.equal(keyLimitEffective.meters.length, 1);
  assert.deepEqual(
    [keyLimitEffective.meters[0].remaining, keyLimitEffective.meters[0].used, keyLimitEffective.meters[0].resetAt],
    [57.12, 42.88, "2027-01-01T00:00:00.000Z"]
  );
});

test("MiniMax Token Plan fixes resolveQuotaCounts, percent-only buckets, unavailable plans, and weekly boost", async () => {
  // 1. Legacy remaining-count payload: usage_count=3 out of total=3 with remaining_percent=100 => remaining=3, used=0!
  const legacyRemaining = parseOfficialProviderResponse("minimax-token-plan", {
    model_remains: [
      {
        model_name: "MiniMax-M2",
        end_time: 1787148000,
        current_interval_total_count: 3,
        current_interval_usage_count: 3,
        current_interval_remaining_percent: 100,
        current_interval_status: 1,
        current_weekly_total_count: 0,
        current_weekly_usage_count: 0
      }
    ]
  });
  assert.equal(legacyRemaining.meters.length, 1, "empty zero-total weekly bucket must be skipped");
  assert.deepEqual(
    [legacyRemaining.meters[0].remaining, legacyRemaining.meters[0].used, legacyRemaining.meters[0].limit, legacyRemaining.meters[0].unit],
    [3, 0, 3, "次"]
  );

  // 2. Consumed-count payload: usage_count=250 out of total=1000 with remaining_percent=75 => remaining=750, used=250
  const consumedCounts = parseOfficialProviderResponse("minimax-token-plan", {
    model_remains: [
      {
        model_name: "MiniMax-M2",
        end_time: 1787148000,
        current_interval_total_count: 1000,
        current_interval_usage_count: 250,
        current_interval_remaining_percent: 75,
        current_interval_status: 1,
        weekly_end_time: 1787580000,
        current_weekly_total_count: 10000,
        current_weekly_usage_count: 1250,
        current_weekly_status: 3
      }
    ]
  });
  assert.equal(consumedCounts.meters.length, 2);
  assert.deepEqual(
    [consumedCounts.meters[0].remaining, consumedCounts.meters[0].used, consumedCounts.meters[0].limit, consumedCounts.meters[0].unit],
    [750, 250, 1000, "次"]
  );
  assert.deepEqual(
    [consumedCounts.meters[1].remaining, consumedCounts.meters[1].used, consumedCounts.meters[1].limit],
    [null, 1250, null]
  );
  assert.match(consumedCounts.meters[1].label, /无限额度/);

  // 3. CN / M Plan percent-only zero-total buckets + weekly_boost_permille (clamped <= 100%) + unavailable model filtered
  const cnPercentAndUnavailable = parseOfficialProviderResponse("minimax-token-plan-cn", {
    base_resp: { status_code: 0 },
    model_remains: [
      {
        model_name: "MiniMax-NotInPlan",
        current_interval_total_count: 0,
        current_interval_usage_count: 0,
        current_interval_status: 3,
        current_weekly_total_count: 0,
        current_weekly_usage_count: 0,
        current_weekly_status: 3
      },
      {
        model_name: "general",
        end_time: 1787148000,
        current_interval_total_count: 0,
        current_interval_usage_count: 0,
        current_interval_remaining_percent: 94,
        current_interval_status: 1,
        weekly_end_time: 1787580000,
        current_weekly_total_count: 0,
        current_weekly_usage_count: 0,
        current_weekly_remaining_percent: 98,
        current_weekly_status: 1,
        weekly_boost_permille: 1500
      }
    ]
  });
  assert.equal(cnPercentAndUnavailable.meters.length, 2);
  assert.deepEqual(
    [cnPercentAndUnavailable.meters[0].remaining, cnPercentAndUnavailable.meters[0].used, cnPercentAndUnavailable.meters[0].limit, cnPercentAndUnavailable.meters[0].unit],
    [94, 6, 100, "%"]
  );
  assert.match(cnPercentAndUnavailable.meters[1].label, /1\.5x 加成/);
  assert.deepEqual(
    [cnPercentAndUnavailable.meters[1].remaining, cnPercentAndUnavailable.meters[1].used, cnPercentAndUnavailable.meters[1].limit, cnPercentAndUnavailable.meters[1].unit],
    [98, 2, 100, "%"]
  );
  assert.ok(meterRemainingPercent(cnPercentAndUnavailable.meters[1]) <= 100);

  // Legacy without remaining_percent preserves remaining-count semantics; mismatched count falls back to %
  const legacyNoPercent = parseOfficialProviderResponse("minimax-token-plan", {
    model_remains: [
      {
        model_name: "MiniMax-Legacy",
        end_time: 0,
        current_interval_total_count: 100,
        current_interval_usage_count: 80
      },
      {
        model_name: "MiniMax-Mismatch",
        current_interval_total_count: 100,
        current_interval_usage_count: 10,
        current_interval_remaining_percent: 50
      }
    ]
  });
  assert.deepEqual(
    [legacyNoPercent.meters[0].remaining, legacyNoPercent.meters[0].used, legacyNoPercent.meters[0].resetAt, legacyNoPercent.meters[0].unit],
    [80, 20, null, "次"]
  );
  assert.deepEqual(
    [legacyNoPercent.meters[1].remaining, legacyNoPercent.meters[1].used, legacyNoPercent.meters[1].limit, legacyNoPercent.meters[1].unit],
    [50, 50, 100, "%"]
  );

  // All-unavailable response must NOT render as unlimited; must throw missing quota error
  assert.throws(
    () => parseOfficialProviderResponse("minimax-token-plan", {
      model_remains: [
        {
          model_name: "Unavailable-Model",
          current_interval_total_count: 0,
          current_interval_status: 3,
          current_weekly_total_count: 0,
          current_weekly_status: 3
        }
      ]
    }),
    /缺少套餐额度信息/
  );

  // Legacy services & remains compatibility preserved
  const minimaxLegacy = parseOfficialProviderResponse("minimax-token-plan", {
    data: { remains: [{ model_name: "MiniMax-M2", total_count: 1000, used_count: 250, remain_count: 750 }] }
  });
  assert.equal(minimaxLegacy.meters[0].remaining, 750);

  const minimaxServices = parseOfficialProviderResponse("minimax-token-plan", {
    data: {
      services: [
        {
          service_type: "Text Generation",
          window_type: "5 hours",
          time_range: "2026/08/19 10:00 - 2026/08/19 15:00 (UTC+8)",
          usage: 2,
          limit: 10
        }
      ]
    }
  });
  assert.equal(minimaxServices.meters[0].remaining, 8);
  assert.equal(minimaxServices.meters[0].resetAt, "2026-08-19T07:00:00.000Z");

  // Executors use canonical api.minimax.io and api.minimax.cn with Content-Type: application/json
  for (const [id, expectedUrl] of [
    ["minimax-token-plan", "https://api.minimax.io/v1/token_plan/remains"],
    ["minimax-token-plan-cn", "https://api.minimax.cn/v1/token_plan/remains"]
  ]) {
    const reqs = [];
    await executeOfficialProvider(id, "mm-key", async (config) => {
      reqs.push(config);
      return {
        base_resp: { status_code: 0 },
        model_remains: [{ model_name: "general", current_interval_total_count: 0, current_interval_remaining_percent: 80 }]
      };
    });
    assert.equal(reqs.length, 1);
    assert.equal(reqs[0].url, expectedUrl);
    assert.equal(reqs[0].headers.Authorization, "Bearer mm-key");
    assert.equal(reqs[0].headers["Content-Type"], "application/json");
  }
});

test("GLM & Z.AI fix JSON-200 Bearer retry, percent-only TIME_LIMIT, strict code checks, and single-request flow", async () => {
  // Single authoritative request to /quota/limit (no wasted model-usage/tool-usage calls)
  const rawRequests = [];
  const rawSnapshot = await executeOfficialProvider("glm-coding-plan-cn", "glm-token", async (config) => {
    rawRequests.push(config);
    return {
      code: 200,
      success: true,
      data: {
        limits: [
          { type: "TOKENS_LIMIT", unit: 3, percentage: 20 },
          { type: "TOKENS_LIMIT", unit: 6, percentage: "40" },
          { type: "TIME_LIMIT", unit: 5, percentage: 25, nextResetTime: 1787580000000 }
        ]
      }
    };
  });
  assert.equal(rawRequests.length, 1);
  assert.equal(rawRequests[0].url, "https://open.bigmodel.cn/api/monitor/usage/quota/limit");
  assert.equal(rawRequests[0].headers.Authorization, "glm-token");
  assert.deepEqual(
    rawSnapshot.meters.map((m) => [m.id, m.remaining, m.used, m.limit, m.unit]),
    [
      ["quota-token-5h", 80, 20, 100, "%"],
      ["quota-token-weekly", 60, 40, 100, "%"],
      ["quota-mcp-monthly", 75, 25, 100, "%"]
    ]
  );

  // HTTP 200 JSON-wrapped `{ code: 401, success: false }` triggers 1-time Bearer fallback!
  const json200RetryRequests = [];
  let attempt = 0;
  const retried = await executeOfficialProvider("zai-coding-plan", "zai-token", async (config) => {
    json200RetryRequests.push(config);
    attempt += 1;
    if (attempt === 1) {
      return { code: 401, msg: "token expired or incorrect", success: false };
    }
    return {
      code: 200,
      success: true,
      data: { limits: [{ type: "TIME_LIMIT", unit: 5, usage: 1000, currentValue: 125, remaining: 875 }] }
    };
  });
  assert.equal(json200RetryRequests.length, 2);
  assert.equal(json200RetryRequests[0].headers.Authorization, "zai-token");
  assert.equal(json200RetryRequests[1].headers.Authorization, "Bearer zai-token");
  assert.deepEqual([retried.meters[0].remaining, retried.meters[0].unit], [875, "次"]);

  // HTTP 200 `{ code: 403 }` without `success` also triggers 1-time Bearer fallback
  const code403Reqs = [];
  let code403Attempt = 0;
  await executeOfficialProvider("glm-coding-plan-cn", "glm-raw", async (config) => {
    code403Reqs.push(config);
    code403Attempt += 1;
    if (code403Attempt === 1) {
      return { code: 403 };
    }
    return { code: 200, data: { limits: [{ type: "TOKENS_LIMIT", unit: 3, percentage: 5 }] } };
  });
  assert.equal(code403Reqs.length, 2);
  assert.equal(code403Reqs[1].headers.Authorization, "Bearer glm-raw");

  // HTTP 401 catch also triggers 1-time Bearer fallback
  const http401Requests = [];
  let httpAttempt = 0;
  await executeOfficialProvider("glm-coding-plan-cn", "glm-token", async (config) => {
    http401Requests.push(config);
    httpAttempt += 1;
    if (httpAttempt === 1) {
      throw Object.assign(new Error("unauthorized"), { statusCode: 401 });
    }
    return { data: { limits: [{ type: "TOKENS_LIMIT", unit: 3, percentage: 10 }] } };
  });
  assert.equal(http401Requests.length, 2);
  assert.equal(http401Requests[1].headers.Authorization, "Bearer glm-token");

  // Already-Bearer token does NOT retry on JSON 401
  let bearerAttempts = 0;
  await assert.rejects(
    executeOfficialProvider("glm-coding-plan-cn", "Bearer supplied-token", async () => {
      bearerAttempts += 1;
      return { code: 401, success: false };
    }),
    /未成功/
  );
  assert.equal(bearerAttempts, 1);

  // HTTP 500 does NOT retry
  let serverErrAttempts = 0;
  await assert.rejects(
    executeOfficialProvider("glm-coding-plan-cn", "glm-token", async () => {
      serverErrAttempts += 1;
      throw Object.assign(new Error("server error"), { statusCode: 500 });
    }),
    /server error/
  );
  assert.equal(serverErrAttempts, 1);

  // Optional models/tools passed to parser remain safe
  const parsedWithOptional = parseOfficialProviderResponse("glm-coding-plan-cn", {
    quota: { data: { limits: [{ type: "TOKENS_LIMIT", unit: 3, percentage: 25 }] } },
    models: { code: 500, data: { items: [{ name: "ignored", usage: 50 }] } },
    tools: { data: { items: [{ name: "bad", usage: "nan" }, { name: "Web Search", usage: 8, unit: "次" }] } }
  });
  assert.equal(parsedWithOptional.meters.length, 2);
  assert.equal(parsedWithOptional.meters[1].used, 8);
});

test("new Coding / Token Plan presets parse Kimi Code, ZenMux Builder, and NanoGPT subscriptions", async () => {
  // Kimi Code (CN & Global): matches upstream kimi-cli percentage rendering & window labels
  const kimiCode = parseOfficialProviderResponse("kimi-code-cn", {
    usage: {
      limit: "100",
      remaining: "82",
      resetTime: "2026-12-23T05:24:18.443553353Z"
    },
    limits: [
      {
        window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
        detail: {
          limit: "200",
          used: "50",
          remaining: "150",
          resetTime: "2026-12-16T20:00:00Z"
        }
      }
    ]
  });
  assert.equal(kimiCode.meters.length, 2);
  assert.deepEqual(
    [kimiCode.meters[0].label, kimiCode.meters[0].remaining, kimiCode.meters[0].used, kimiCode.meters[0].limit, kimiCode.meters[0].unit, kimiCode.meters[0].resetAt],
    ["每周额度", 82, 18, 100, "%", "2026-12-23T05:24:18.443Z"]
  );
  assert.deepEqual(
    [kimiCode.meters[1].label, kimiCode.meters[1].remaining, kimiCode.meters[1].used, kimiCode.meters[1].limit, kimiCode.meters[1].unit, kimiCode.meters[1].resetAt],
    ["5 小时额度", 75, 25, 100, "%", "2026-12-16T20:00:00.000Z"]
  );

  // ZenMux Builder subscription: Flows primary + 0-1 usage_percentage fallback
  const zenMuxFlows = parseOfficialProviderResponse("zenmux-plan", {
    success: true,
    data: {
      quota_5_hour: {
        usage_percentage: 0.0715,
        resets_at: "2026-12-16T20:00:00.000Z",
        max_flows: 1000,
        used_flows: 71.5,
        remaining_flows: 928.5
      },
      quota_7_day: {
        usage_percentage: 0.25,
        resets_at: null,
        max_flows: 0
      }
    }
  });
  assert.equal(zenMuxFlows.meters.length, 2);
  assert.deepEqual(
    [zenMuxFlows.meters[0].id, zenMuxFlows.meters[0].remaining, zenMuxFlows.meters[0].used, zenMuxFlows.meters[0].limit, zenMuxFlows.meters[0].unit],
    ["quota-5h", 928.5, 71.5, 1000, "Flows"]
  );
  assert.deepEqual(
    [zenMuxFlows.meters[1].id, zenMuxFlows.meters[1].remaining, zenMuxFlows.meters[1].used, zenMuxFlows.meters[1].limit, zenMuxFlows.meters[1].unit],
    ["quota-7d", 75, 25, 100, "%"]
  );

  // NanoGPT subscription usage (epoch ms resetAt, trial fallback, degraded/inactive handling)
  const nanoPlan = parseOfficialProviderResponse("nanogpt-plan", {
    active: true,
    state: "active",
    limits: { dailyInputTokens: 1000000, weeklyInputTokens: 6000000, dailyImages: 10 },
    dailyInputTokens: { used: 250000, remaining: 750000, percentUsed: 0.25, resetAt: 1788652800000 },
    weeklyInputTokens: { used: 1500000, remaining: 4500000, percentUsed: 0.25, resetAt: 1788739200000 },
    dailyImages: { used: 2, remaining: 8, percentUsed: 0.2, resetAt: 1788652800000 }
  });
  assert.equal(nanoPlan.meters.length, 3);
  assert.deepEqual(
    nanoPlan.meters.map((m) => [m.id, m.remaining, m.used, m.limit, m.unit]),
    [
      ["daily-input-tokens", 750000, 250000, 1000000, "Tokens"],
      ["weekly-input-tokens", 4500000, 1500000, 6000000, "Tokens"],
      ["daily-images", 8, 2, 10, "张"]
    ]
  );
  assert.equal(nanoPlan.meters[0].resetAt, new Date(1788652800000).toISOString());

  const nanoTrial = parseOfficialProviderResponse("nanogpt-plan", {
    active: true,
    usageUnits: "tokens",
    tokenLimits: { total: 500000 },
    tokens: { used: 120000, remaining: 380000 },
    period: { currentPeriodEnd: "2026-12-31T00:00:00.000Z" }
  });
  assert.equal(nanoTrial.meters.length, 1);
  assert.deepEqual(
    [nanoTrial.meters[0].id, nanoTrial.meters[0].remaining, nanoTrial.meters[0].limit, nanoTrial.meters[0].resetAt],
    ["trial-tokens", 380000, 500000, "2026-12-31T00:00:00.000Z"]
  );

  assert.throws(
    () => parseOfficialProviderResponse("nanogpt-plan", {
      active: true,
      degraded: true,
      dailyInputTokens: { used: null, remaining: null, percentUsed: null }
    }),
    /降级/
  );
  assert.throws(
    () => parseOfficialProviderResponse("nanogpt-plan", { active: false }),
    /未启用/
  );
});

test("all simple preset executors use documented routes, HTTP methods, and auth headers", async () => {
  const cases = [
    ["deepseek-api", "GET", "https://api.deepseek.com/user/balance", "Authorization", "Bearer k", { balance_infos: [{ currency: "USD", total_balance: "1" }] }],
    ["kimi-api-cn", "GET", "https://api.moonshot.cn/v1/users/me/balance", "Authorization", "Bearer k", { code: 0, status: true, data: { available_balance: 0 } }],
    ["kimi-api-global", "GET", "https://api.moonshot.ai/v1/users/me/balance", "Authorization", "Bearer k", { code: 0, status: true, data: { available_balance: 0 } }],
    ["stepfun-api", "GET", "https://api.stepfun.com/v1/accounts", "Authorization", "Bearer k", { balance: 0 }],
    ["stepfun-api-global", "GET", "https://api.stepfun.ai/v1/accounts", "Authorization", "Bearer k", { balance: 1 }],
    ["ppio", "GET", "https://api.ppio.com/openapi/v1/billing/balance/detail", "Authorization", "Bearer k", { availableBalance: "50000" }],
    ["novita-ai", "GET", "https://api.novita.ai/openapi/v1/billing/balance/detail", "Authorization", "Bearer k", { availableBalance: 25000 }],
    ["openrouter-credits", "GET", "https://openrouter.ai/api/v1/credits", "Authorization", "Bearer k", { data: { total_credits: 10, total_usage: 2 } }],
    ["openrouter-key", "GET", "https://openrouter.ai/api/v1/key", "Authorization", "Bearer k", { data: { limit: null, limit_remaining: null, usage: 0 } }],
    ["vercel-ai-gateway", "GET", "https://ai-gateway.vercel.sh/v1/credits", "Authorization", "Bearer k", { balance: "10.00", total_used: "0.00" }],
    ["zenmux-api", "GET", "https://zenmux.ai/api/v1/management/payg/balance", "Authorization", "Bearer k", { success: true, data: { currency: "usd", total_credits: 10 } }],
    ["aihubmix", "GET", "https://aihubmix.com/api/user/self", "Authorization", "k", { data: { quota: 500000 } }],
    ["venice-ai", "GET", "https://api.venice.ai/api/v1/billing/balance", "Authorization", "Bearer k", { balances: { usd: 5, diem: null }, diemEpochAllocation: 0 }],
    ["nanogpt-api", "POST", "https://api.nano-gpt.com/api/check-balance", "x-api-key", "k", { usd_balance: "12.5" }],
    ["fal-ai", "GET", "https://api.fal.ai/v1/account/billing?expand=credits", "Authorization", "Key k", { credits: { current_balance: 5, currency: "USD" } }],
    ["elevenlabs", "GET", "https://api.elevenlabs.io/v1/user/subscription", "xi-api-key", "k", { character_count: 10, character_limit: 100 }],
    ["poe-api", "GET", "https://api.poe.com/usage/current_balance", "Authorization", "Bearer k", { current_point_balance: 100 }],
    ["firecrawl", "GET", "https://api.firecrawl.dev/v2/team/credit-usage", "Authorization", "Bearer k", { success: true, data: { remainingCredits: 50, planCredits: 100 } }],
    ["kimi-code-cn", "GET", "https://api.kimi.com/coding/v1/usages", "Authorization", "Bearer k", { usage: { limit: "100", remaining: "90" } }],
    ["kimi-code-global", "GET", "https://api.kimi.ai/coding/v1/usages", "Authorization", "Bearer k", { usage: { limit: "100", remaining: "90" } }],
    ["zenmux-plan", "GET", "https://zenmux.ai/api/v1/management/subscription/detail", "Authorization", "Bearer k", { success: true, data: { quota_5_hour: { usage_percentage: 0.1 } } }],
    ["nanogpt-plan", "GET", "https://api.nano-gpt.com/api/subscription/v1/usage", "x-api-key", "k", { active: true, dailyInputTokens: { used: 10, remaining: 90 } }]
  ];

  for (const [id, method, url, headerName, headerValue, response] of cases) {
    let count = 0;
    const snapshot = await executeOfficialProvider(id, "k", async (config) => {
      count += 1;
      assert.equal(config.method, method, `${id} method`);
      assert.equal(config.url, url, `${id} url`);
      assert.equal(config.headers[headerName], headerValue, `${id} header ${headerName}`);
      return response;
    });
    assert.equal(count, 1, id);
    assert.ok(snapshot.meters.length >= 1, id);
  }
});

test("business failures and invalid numeric types are rejected across providers", () => {
  for (const [id, response] of [
    ["kimi-api-cn", { code: 1, data: { available_balance: 0 } }],
    ["kimi-api-cn", { code: "", data: { available_balance: 0 } }],
    ["kimi-api-cn", { code: false, data: { available_balance: 0 } }],
    ["kimi-api-global", { status: false, data: { available_balance: 0 } }],
    ["aihubmix", { success: false, data: { quota: 0 } }],
    ["zenmux-api", { success: false, data: { total_credits: 10 } }],
    ["zenmux-plan", { success: false, data: { quota_5_hour: { usage_percentage: 0.1 } } }],
    ["firecrawl", { success: false, data: { remainingCredits: 10 } }],
    ["minimax-token-plan", { base_resp: { status_code: 1004 }, model_remains: [{ current_interval_total_count: 10, current_interval_usage_count: 5 }] }],
    ["minimax-token-plan", { base_resp: { status_code: "" }, model_remains: [{ current_interval_total_count: 10, current_interval_usage_count: 5 }] }],
    ["zai-coding-plan", { success: false, data: { limits: [{ type: "TOKENS_LIMIT", percentage: 0 }] } }],
    ["glm-coding-plan-cn", { code: 401, data: { limits: [{ type: "TOKENS_LIMIT", percentage: 0 }] } }],
    ["kimi-code-cn", { status: false, usage: { limit: "100", remaining: "50" } }],
    ["nanogpt-api", { error: 401, message: "invalid" }]
  ]) {
    assert.throws(() => parseOfficialProviderResponse(id, response), /未成功/, `${id} ${JSON.stringify(response)}`);
  }

  // Booleans and arrays must NEVER coerce to 0 balance
  assert.throws(() => parseOfficialProviderResponse("stepfun-api", { balance: false }), /不是有效数字/);
  assert.throws(() => parseOfficialProviderResponse("stepfun-api", { balance: [] }), /不是有效数字/);
  assert.throws(() => parseOfficialProviderResponse("poe-api", { current_point_balance: false }), /不是有效数字/);
});
