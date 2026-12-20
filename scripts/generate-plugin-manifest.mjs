import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  floatingDensity,
  nonNegativeInteger,
  nullableString,
  strictObject,
  withSchemaDefs
} from "./mcp-schema-fragments.mjs";

const rootDir = resolve(import.meta.dirname, "..");
const packageJson = JSON.parse(readFileSync(resolve(rootDir, "package.json"), "utf8"));
const manifestPath = resolve(rootDir, "public/plugin.json");
const providerId = { type: "string", minLength: 1, maxLength: 256 };
const scope = { type: "string", enum: ["due", "all", "selected"] };
const category = { type: "string", enum: ["api", "plan"] };

const overviewOutput = withSchemaDefs(
  strictObject({
    generatedAt: { type: "string" },
    providerCount: nonNegativeInteger,
    configuredCount: nonNegativeInteger,
    statusCounts: { $ref: "#/$defs/statusCounts" },
    totalsByUnit: { type: "array", items: { $ref: "#/$defs/unitTotal" } },
    providers: { type: "array", items: { $ref: "#/$defs/providerSummary" } },
    refresh: { $ref: "#/$defs/refreshBatch" }
  }),
  ["statusCounts", "unitTotal", "providerSummary", "refreshBatch"]
);

const refreshOutput = withSchemaDefs(
  strictObject({
    generatedAt: { type: "string" },
    scope,
    requestedCount: nonNegativeInteger,
    successCount: nonNegativeInteger,
    failureCount: nonNegativeInteger,
    results: { type: "array", items: { $ref: "#/$defs/refreshOutcome" } }
  }),
  ["refreshOutcome"]
);

const platform = strictObject({
  id: { type: "string" },
  name: { type: "string" },
  category,
  categoryLabel: { type: "string" },
  credentialLabel: { type: "string" },
  credentialHelp: { type: "string" },
  credentialFieldCount: { type: "integer", enum: [1, 2] },
  secondaryCredentialLabel: nullableString,
  defaultUnit: { type: "string" },
  supportsManualLimit: { type: "boolean" },
  supportsCurrencyOverride: { type: "boolean" }
});

const manifest = {
  pluginName: "Quota Dock - AI额度看板",
  description:
    "Quota Dock 用于集中查询和监控 AI API 平台的账户余额与套餐额度。\n\n支持查询\n账户余额与多货币汇总\n总额度、已用额度与消耗趋势\nCoding / Token Plan 套餐额度与重置倒计时\n低余额与低额度告警通知\n\n主要功能\n集中管理 27 个官方平台与 5 类标准中转站模板（Sub2API、New API / One API、OpenAI 账单兼容、LiteLLM Proxy）\nuTools 搜索框实时速查余额（mainPush）与动态站点指令\n支持详细 / 紧凑切换、置顶、快捷移角与透明度调节的桌面浮窗\n通过 uTools MCP 向 AI Agent 提供安全的额度查询、健康检查和浮窗控制能力",
  author: "Codex",
  homepage: "",
  version: packageJson.version,
  logo: "logo.png",
  main: "index.html",
  preload: "preload.js",
  pluginSetting: { height: 520 },
  tools: {
    quota_overview: {
      description: "刷新全部已配置站点，并返回不含凭证和请求配置的额度总览、状态统计、告警状态及按币种汇总。单个站点失败不会中断其他站点。",
      inputSchema: strictObject({}, []),
      outputSchema: overviewOutput
    },
    quota_provider_detail: {
      description: "刷新指定站点并返回该站点的全部额度项与当前告警。返回值经过脱敏，不包含 API Key、辅助凭证、URL、请求配置或原始上游响应。",
      inputSchema: strictObject({ providerId }, ["providerId"]),
      outputSchema: withSchemaDefs(
        strictObject({
          generatedAt: { type: "string" },
          refresh: { $ref: "#/$defs/refreshBatch" },
          provider: { $ref: "#/$defs/providerDetail" }
        }),
        ["refreshBatch", "providerDetail"]
      )
    },
    quota_refresh: {
      description: "按 due、all 或 selected 范围刷新站点额度。selected 必须提供有效且不重复的 providerIds；返回逐站点成功或失败结果。",
      inputSchema: strictObject(
        {
          scope,
          providerIds: { type: "array", minItems: 1, maxItems: 100, items: providerId }
        },
        ["scope"]
      ),
      outputSchema: refreshOutput
    },
    quota_health_check: {
      description: "刷新全部站点并检查缺少凭证、预设不可用、刷新失败、未查询、数据过期、低余额与低剩余比例。默认启用站点自定义告警规则，回退阈值为 20% 与 60 分钟。",
      inputSchema: strictObject(
        {
          remainingPercentBelow: { type: "number", minimum: 0, maximum: 100 },
          staleAfterMinutes: { type: "number", exclusiveMinimum: 0, maximum: 525600 },
          useProviderAlertRules: { type: "boolean" }
        },
        []
      ),
      outputSchema: withSchemaDefs(
        strictObject({
          generatedAt: { type: "string" },
          thresholds: { $ref: "#/$defs/thresholds" },
          healthy: { type: "boolean" },
          issueCount: nonNegativeInteger,
          issues: { type: "array", items: { $ref: "#/$defs/healthIssue" } },
          providers: { type: "array", items: { $ref: "#/$defs/providerSummary" } },
          refresh: { $ref: "#/$defs/refreshBatch" }
        }),
        ["thresholds", "healthIssue", "providerSummary", "refreshBatch"]
      )
    },
    quota_supported_platforms: {
      description: "返回 Quota Dock 内置的官方预设平台及其安全摘要，可按类别筛选。此工具不读取凭证，也不会发起网络请求。",
      inputSchema: strictObject({ category }, []),
      outputSchema: strictObject({
        generatedAt: { type: "string" },
        category: { ...nullableString, enum: [null, "api", "plan"] },
        platformCount: nonNegativeInteger,
        platforms: { type: "array", items: platform }
      })
    },
    quota_floating_window: {
      description: "打开或关闭 Quota Dock 桌面浮窗，可选切换展示密度（expanded/compact）。关闭不存在的浮窗会按成功处理，并返回当前状态与站点展示配置。",
      inputSchema: strictObject(
        {
          action: { type: "string", enum: ["open", "close"] },
          density: floatingDensity
        },
        ["action"]
      ),
      outputSchema: withSchemaDefs(
        strictObject({
          isOpen: { type: "boolean" },
          density: floatingDensity,
          providers: { type: "array", items: { $ref: "#/$defs/floatingProvider" } }
        }),
        ["floatingProvider"]
      )
    },
    quota_set_floating_visibility: {
      description: "设置指定站点是否显示在桌面浮窗中，保存后立即同步现有浮窗。返回当前浮窗状态和脱敏后的展示配置。",
      inputSchema: strictObject({ providerId, visible: { type: "boolean" } }, ["providerId", "visible"]),
      outputSchema: withSchemaDefs(
        strictObject({
          isOpen: { type: "boolean" },
          providers: { type: "array", items: { $ref: "#/$defs/floatingProvider" } },
          provider: { $ref: "#/$defs/floatingProvider" }
        }),
        ["floatingProvider"]
      )
    }
  },
  features: [
    {
      code: "quota-inquiry",
      explain: "Quota Dock - AI额度看板",
      description: "Quota Dock - AI额度看板",
      cmds: ["Quota Dock", "AI额度看板", "余额查询", "额度查询", "中转站余额"]
    },
    {
      code: "quota-quick-peek",
      explain: "在 uTools 搜索框直接速查 AI 余额与套餐额度",
      description: "在 uTools 搜索框直接速查 AI 余额与套餐额度",
      mainPush: true,
      cmds: [
        "余额",
        "额度",
        "quota",
        {
          type: "regex",
          label: "速查 AI 额度",
          match: "/^(?:余额|额度|quota|yd)\\s+.+$/i",
          minLength: 3,
          maxLength: 60
        }
      ]
    },
    {
      code: "quota-floating-toggle",
      explain: "打开或关闭 Quota Dock 桌面浮窗",
      description: "打开或关闭 Quota Dock 桌面浮窗",
      mainHide: true,
      cmds: ["AI额度浮窗", "额度浮窗", "Quota Floating"]
    },
    {
      code: "quota-refresh-all",
      explain: "静默刷新全部 AI 站点额度",
      description: "静默刷新全部 AI 站点额度",
      mainHide: true,
      cmds: ["刷新AI额度", "刷新全部额度"]
    }
  ]
};

const generated = `${JSON.stringify(manifest, null, 2)}\n`;
if (process.argv.includes("--check")) {
  const current = readFileSync(manifestPath, "utf8").replace(/\r\n/g, "\n");
  if (current !== generated) {
    console.error("public/plugin.json 已过期，请运行 npm run manifest:generate");
    process.exitCode = 1;
  }
} else {
  writeFileSync(manifestPath, generated, "utf8");
}
