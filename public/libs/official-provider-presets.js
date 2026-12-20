"use strict";

const { API_PRESETS } = require("./official-provider-api-presets.js");
const { PLAN_PRESETS } = require("./official-provider-plan-presets.js");
const {
  clampRefreshInterval,
  normalizeCurrencyOverride,
  normalizeManualLimit,
  normalizeQuotaSnapshot
} = require("./quota-core.js");

const PRESET_ORDER = [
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
const presetsById = new Map(
  [...API_PRESETS, ...PLAN_PRESETS].map((preset) => [preset.id, preset])
);
const PRESETS = PRESET_ORDER.map((id) => presetsById.get(id)).filter(Boolean);
const CATEGORY_LABELS = {
  api: "按量 API",
  plan: "Coding / Token Plan"
};

// Names and explanations only: retired presets must never retain executable queries.
const RETIRED_PRESETS = new Map([
  ["siliconflow-cn", {
    name: "硅基流动（国内）",
    reason: "国内余额接口已于 2026-08-14 停服，暂停查询，仅展示历史数据"
  }],
  ["siliconflow-global", {
    name: "SiliconFlow（国际）",
    reason: "国际余额接口已下线（HTTP 410 / code 20092），暂停查询，仅展示历史数据"
  }],
  ["302ai", {
    name: "302.AI",
    reason: "余额查询接口全域名返回 404，暂停查询，仅展示历史数据"
  }],
  ["openai-organization", { name: "OpenAI Organization", reason: "该账单查询已移除，仅展示历史数据" }],
  ["anthropic-organization", { name: "Anthropic Organization", reason: "该账单查询已移除，仅展示历史数据" }]
]);

function normalizeSecondaryCredentialSpec(spec) {
  if (!spec || typeof spec !== "object") {
    return null;
  }
  return {
    key: String(spec.key || "secondaryCredential").trim() || "secondaryCredential",
    label: String(spec.label || "附加凭证").trim() || "附加凭证",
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

function getRetiredOfficialProvider(id) {
  return RETIRED_PRESETS.get(String(id || "").trim()) || null;
}

function getOfficialProviderPreset(id) {
  return presetsById.get(String(id || "").trim()) || null;
}

function getOfficialProviderPresetSummary(preset) {
  const secondaryCredential = normalizeSecondaryCredentialSpec(preset.secondaryCredential);
  return {
    id: preset.id,
    name: preset.name,
    category: preset.category,
    categoryLabel: CATEGORY_LABELS[preset.category],
    credentialLabel: preset.credentialLabel || "API Key",
    credentialPlaceholder: preset.credentialPlaceholder || "sk-...",
    credentialHelp: preset.credentialHelp || "",
    credentialFieldCount: secondaryCredential ? 2 : 1,
    secondaryCredential,
    defaultUnit: preset.defaultUnit || "USD",
    supportsManualLimit: preset.supportsManualLimit !== false,
    supportsCurrencyOverride: preset.category !== "plan" && preset.supportsCurrencyOverride !== false
  };
}

function listOfficialProviderPresets() {
  return PRESETS.map(getOfficialProviderPresetSummary);
}

function normalizeOfficialProviderInput(input, options) {
  const source = input || {};
  const preset = getOfficialProviderPreset(source.officialPresetId);
  const isUpdate = Boolean(options && options.isUpdate);
  const apiKey = String(source.apiKey || "").trim();
  if (!preset) {
    throw new Error("所选预设平台不可用");
  }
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
  return {
    mode: "official",
    officialPresetId: preset.id,
    name: String(source.name || "").trim() || preset.name,
    apiKey,
    secondaryCredential,
    clearSecondaryCredential,
    manualLimit: preset.supportsManualLimit === false ? null : normalizeManualLimit(source.manualLimit),
    currencyOverride: getOfficialProviderPresetSummary(preset).supportsCurrencyOverride
      ? normalizeCurrencyOverride(source.currencyOverride) : "",
    refreshIntervalMinutes: clampRefreshInterval(source.refreshIntervalMinutes)
  };
}

function finalizePresetSnapshot(preset, snapshot, settings) {
  return normalizeQuotaSnapshot(snapshot, {
    defaultUnit: preset.defaultUnit || "USD",
    manualLimit: preset.supportsManualLimit === false ? null : settings && settings.manualLimit,
    currencyOverride: getOfficialProviderPresetSummary(preset).supportsCurrencyOverride
      ? settings && settings.currencyOverride : ""
  });
}

function parseOfficialProviderResponse(presetId, response, settings) {
  const preset = getOfficialProviderPreset(presetId);
  if (!preset) {
    throw new Error("预设平台不可用");
  }
  return finalizePresetSnapshot(preset, preset.parse(response), settings || {});
}

async function executeOfficialProvider(presetId, credentials, requestJson, settings) {
  const preset = getOfficialProviderPreset(presetId);
  const resolved = normalizeExecutionCredentials(credentials);
  if (!preset) {
    throw new Error("预设平台不可用");
  }
  if (!resolved.primary) {
    throw new Error(`请填写${preset.credentialLabel || "API Key"}`);
  }
  const secondarySpec = normalizeSecondaryCredentialSpec(preset.secondaryCredential);
  if (secondarySpec && secondarySpec.required && !resolved.secondary) {
    throw new Error(`请填写${secondarySpec.label}`);
  }
  if (typeof requestJson !== "function") {
    throw new TypeError("requestJson 必须是函数");
  }
  const snapshot = await preset.execute({
    apiKey: resolved.primary,
    secondaryCredential: resolved.secondary,
    credentials: { primary: resolved.primary, secondary: resolved.secondary },
    requestJson
  });
  return finalizePresetSnapshot(preset, snapshot, settings || {});
}

module.exports = {
  listOfficialProviderPresets,
  getOfficialProviderPreset,
  getRetiredOfficialProvider,
  getOfficialProviderPresetSummary,
  normalizeOfficialProviderInput,
  parseOfficialProviderResponse,
  executeOfficialProvider
};
