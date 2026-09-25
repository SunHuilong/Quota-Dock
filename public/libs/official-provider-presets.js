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
  "siliconflow-global",
  "302ai",
  "novita-ai",
  "openrouter-key",
  "minimax-token-plan",
  "glm-coding-plan-cn",
  "zai-coding-plan",
  "aihubmix"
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
  ["xai-billing", { name: "xAI / Grok 账单", reason: "该账单查询已移除，仅展示历史数据" }],
  ["openai-organization", { name: "OpenAI Organization", reason: "该账单查询已移除，仅展示历史数据" }],
  ["anthropic-organization", { name: "Anthropic Organization", reason: "该账单查询已移除，仅展示历史数据" }],
  ["openrouter-credits", { name: "OpenRouter Account Credits", reason: "该账单查询已移除，仅展示历史数据" }],
  ["siliconflow-cn", {
    name: "硅基流动（国内）",
    reason: "国内余额接口已于 2026-08-14 停服，暂停查询，仅展示历史数据"
  }]
]);

function getRetiredOfficialProvider(id) {
  return RETIRED_PRESETS.get(String(id || "").trim()) || null;
}

function getOfficialProviderPreset(id) {
  return presetsById.get(String(id || "").trim()) || null;
}

function getOfficialProviderPresetSummary(preset) {
  return {
    id: preset.id,
    name: preset.name,
    category: preset.category,
    categoryLabel: CATEGORY_LABELS[preset.category],
    credentialLabel: preset.credentialLabel || "API Key",
    credentialPlaceholder: preset.credentialPlaceholder || "sk-...",
    credentialHelp: preset.credentialHelp || "",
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
  if (!isUpdate && !apiKey) {
    throw new Error(`请填写${preset.credentialLabel || "API Key"}`);
  }
  return {
    mode: "official",
    officialPresetId: preset.id,
    name: String(source.name || "").trim() || preset.name,
    apiKey,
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

async function executeOfficialProvider(presetId, apiKey, requestJson, settings) {
  const preset = getOfficialProviderPreset(presetId);
  const key = String(apiKey || "").trim();
  if (!preset) {
    throw new Error("预设平台不可用");
  }
  if (!key) {
    throw new Error(`请填写${preset.credentialLabel || "API Key"}`);
  }
  if (typeof requestJson !== "function") {
    throw new TypeError("requestJson 必须是函数");
  }
  const snapshot = await preset.execute({ apiKey: key, requestJson });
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
