import {
  createDefaultFloatingPrefs,
  createDefaultGlobalAlertSettings,
  createDefaultProviderAlertConfig
} from "./bridge";
import type {
  FloatingBridge,
  FloatingDockEdge,
  FloatingPrefs,
  FocusIntent,
  GlobalAlertSettings,
  OfficialProviderPresetSummary,
  ProviderAlertConfig,
  ProviderAlertEvaluation,
  ProviderInput,
  QuotaBridge,
  QuotaMeter,
  QuotaProvider,
  QuotaSnapshot,
  RelayProviderPresetSummary,
  UsageHistorySample
} from "./types";
import "../styles/visual-fixture.css";

type VisualFixtureScenario = "default" | "empty" | "error" | "loading" | "one" | "two";

interface VisualFixtureMessage {
  type: "providers" | "alert-settings" | "floating-prefs";
  providers?: QuotaProvider[];
  alertSettings?: GlobalAlertSettings;
  floatingPrefs?: FloatingPrefs;
}

const NOW_MS = Date.now();
const CHECKED_AT = new Date(NOW_MS - 4 * 60_000).toISOString();
const RESET_SOON_AT = new Date(NOW_MS + 2 * 3600_000 + 35 * 60_000).toISOString();
const RESET_WEEK_AT = new Date(NOW_MS + 3 * 24 * 3600_000 + 6 * 3600_000).toISOString();
const RESET_MONTH_AT = new Date(NOW_MS + 12 * 24 * 3600_000).toISOString();

function preset(
  base: Pick<OfficialProviderPresetSummary, "id" | "name" | "category" | "defaultUnit"> &
    Partial<OfficialProviderPresetSummary>
): OfficialProviderPresetSummary {
  const secondaryCredential = base.secondaryCredential ?? null;
  return {
    id: base.id,
    name: base.name,
    category: base.category,
    categoryLabel: base.category === "api" ? "按量 API" : "Coding / Token Plan",
    credentialLabel: base.credentialLabel || "API Key",
    credentialPlaceholder: base.credentialPlaceholder || "sk-...",
    credentialHelp: base.credentialHelp || "",
    credentialFieldCount: secondaryCredential ? 2 : 1,
    secondaryCredential,
    defaultUnit: base.defaultUnit,
    supportsManualLimit: base.supportsManualLimit ?? base.category !== "plan",
    supportsCurrencyOverride: base.supportsCurrencyOverride ?? base.category !== "plan"
  };
}

const PRESETS: OfficialProviderPresetSummary[] = [
  // 19 Active API Presets
  preset({ id: "deepseek-api", name: "DeepSeek API", category: "api", defaultUnit: "CNY", supportsCurrencyOverride: false, credentialHelp: "使用 DeepSeek 开放平台创建的 API Key。" }),
  preset({ id: "kimi-api-cn", name: "Kimi API（国内）", category: "api", defaultUnit: "CNY", credentialHelp: "请使用 Kimi 国内开放平台（platform.kimi.com）API Key，与国际站不互通" }),
  preset({ id: "kimi-api-global", name: "Kimi API（国际）", category: "api", defaultUnit: "USD", credentialHelp: "请使用 Kimi 国际开放平台（platform.kimi.ai）API Key，与国内站不互通" }),
  preset({ id: "stepfun-api", name: "阶跃星辰 StepFun API（国内）", category: "api", defaultUnit: "CNY", credentialHelp: "请使用阶跃星辰国内站（platform.stepfun.com）API Key，与国际站不互通" }),
  preset({ id: "stepfun-api-global", name: "阶跃星辰 StepFun API（国际）", category: "api", defaultUnit: "USD", credentialHelp: "请使用阶跃星辰国际站（platform.stepfun.ai）API Key，与国内站不互通" }),
  preset({ id: "ppio", name: "PPIO 派欧算力", category: "api", defaultUnit: "CNY", credentialPlaceholder: "ppsk_..." }),
  preset({ id: "novita-ai", name: "Novita AI", category: "api", defaultUnit: "USD" }),
  preset({ id: "openrouter-credits", name: "OpenRouter 账户余额", category: "api", defaultUnit: "USD", credentialLabel: "API Key / Management Key", credentialPlaceholder: "sk-or-...", credentialHelp: "个人账户可用普通 API Key 或 Management Key；组织账户需使用组织 Management Key" }),
  preset({ id: "openrouter-key", name: "OpenRouter API Key 额度", category: "api", defaultUnit: "USD", credentialPlaceholder: "sk-or-...", credentialHelp: "查询单个 API Key 限额与有效预算；如需账户总余额请使用 OpenRouter 账户余额" }),
  preset({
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
    }
  }),
  preset({ id: "vercel-ai-gateway", name: "Vercel AI Gateway", category: "api", defaultUnit: "USD", credentialLabel: "AI Gateway API Key", credentialPlaceholder: "vck_..." }),
  preset({ id: "zenmux-api", name: "ZenMux 按量余额", category: "api", defaultUnit: "USD", credentialLabel: "Management API Key", credentialPlaceholder: "Management API Key", credentialHelp: "需使用 2026-11-10 后的新版 Management API Key（普通 API Key 与旧版 sk-mg-v1-* 不可用）" }),
  preset({ id: "aihubmix", name: "AIHubMix", category: "api", defaultUnit: "USD", credentialLabel: "System Access Token", credentialPlaceholder: "fd...", credentialHelp: "请使用 fd 开头的 Manage Key / System Access Token，普通 API Key 无法查询账户额度" }),
  preset({ id: "venice-ai", name: "Venice AI", category: "api", defaultUnit: "USD", credentialLabel: "Admin API Key", credentialPlaceholder: "Admin API Key", credentialHelp: "需使用 Admin API Key（普通推理 Key 会返回 401）" }),
  preset({ id: "nanogpt-api", name: "NanoGPT 按量余额", category: "api", defaultUnit: "USD", credentialPlaceholder: "UUID API Key" }),
  preset({ id: "fal-ai", name: "Fal.ai", category: "api", defaultUnit: "USD", credentialHelp: "需包含 billing:usage:read 权限（如 BILLING / READONLY / FULL 密钥）" }),
  preset({ id: "elevenlabs", name: "ElevenLabs", category: "api", defaultUnit: "Credits", supportsCurrencyOverride: false, credentialPlaceholder: "sk_...", credentialHelp: "通过 xi-api-key 鉴权，需包含 user_read 权限" }),
  preset({ id: "poe-api", name: "Poe API", category: "api", defaultUnit: "Points", supportsCurrencyOverride: false, credentialPlaceholder: "Poe API Key" }),
  preset({ id: "firecrawl", name: "Firecrawl", category: "api", defaultUnit: "Credits", supportsCurrencyOverride: false, credentialPlaceholder: "fc-..." }),
  // 8 Active Coding / Token Plan Presets
  preset({ id: "minimax-token-plan-cn", name: "MiniMax Token Plan（国内）", category: "plan", defaultUnit: "次", credentialHelp: "请使用 MiniMax 国内站 Token Plan / M Plan 密钥，与国际站不互通" }),
  preset({ id: "minimax-token-plan", name: "MiniMax Token Plan（国际）", category: "plan", defaultUnit: "次", credentialHelp: "请使用 MiniMax 国际站（minimax.io）Token Plan / M Plan 密钥，与国内站不互通" }),
  preset({ id: "glm-coding-plan-cn", name: "智谱 GLM Coding Plan（国内）", category: "plan", defaultUnit: "次" }),
  preset({ id: "zai-coding-plan", name: "Z.AI Coding Plan（国际）", category: "plan", defaultUnit: "次" }),
  preset({ id: "kimi-code-cn", name: "Kimi Code（国内）", category: "plan", defaultUnit: "%", credentialPlaceholder: "sk-kimi-...", credentialHelp: "请使用 Kimi Code 国内 API Key（与国际站不互通）" }),
  preset({ id: "kimi-code-global", name: "Kimi Code（国际）", category: "plan", defaultUnit: "%", credentialPlaceholder: "sk-kimi-...", credentialHelp: "请使用 Kimi Code 国际 API Key（与国内站不互通）" }),
  preset({ id: "zenmux-plan", name: "ZenMux Builder 订阅", category: "plan", defaultUnit: "Flows", credentialLabel: "Management API Key", credentialPlaceholder: "Management API Key", credentialHelp: "需使用 2026-11-10 后的新版 Management API Key（普通 API Key 与旧版 sk-mg-v1-* 不可用）" }),
  preset({ id: "nanogpt-plan", name: "NanoGPT 订阅套餐", category: "plan", defaultUnit: "Tokens", credentialPlaceholder: "UUID API Key" })
];

const RELAY_PRESETS: RelayProviderPresetSummary[] = [
  {
    id: "sub2api",
    name: "Sub2API",
    description: "标准 Sub2API 网关接口（GET /v1/usage）",
    credentialLabel: "API Key",
    credentialPlaceholder: "sk-...",
    credentialHelp: "使用 Sub2API 分配的 API Key，自动解析钱包余额、订阅日/周/月额度与速率窗口",
    credentialFieldCount: 1,
    secondaryCredential: null,
    defaultUnit: "USD",
    supportsManualLimit: true,
    supportsCurrencyOverride: true,
    supportsPriceMultiplier: true
  },
  {
    id: "new-api-token",
    name: "New API / One API（令牌额度）",
    description: "查询单个令牌限额与剩余用量（GET /api/usage/token）",
    credentialLabel: "API Key",
    credentialPlaceholder: "sk-...",
    credentialHelp: "使用 sk- 令牌查询自身剩余与已用额度（默认 500,000 配额 = 1 USD），兼容 Veloera / Done Hub / One Hub",
    credentialFieldCount: 1,
    secondaryCredential: null,
    defaultUnit: "USD",
    supportsManualLimit: true,
    supportsCurrencyOverride: true,
    supportsPriceMultiplier: true
  },
  {
    id: "new-api-user",
    name: "New API / One API（账户余额）",
    description: "查询控制台账户总余额（GET /api/user/self）",
    credentialLabel: "系统访问令牌",
    credentialPlaceholder: "System Access Token",
    credentialHelp: "需在控制台「个人设置」生成的系统访问令牌（非 sk- 推理 Key）",
    credentialFieldCount: 2,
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
    supportsPriceMultiplier: true
  },
  {
    id: "openai-billing",
    name: "OpenAI 账单兼容",
    description: "传统 /v1/dashboard/billing/* 兼容中转站",
    credentialLabel: "API Key",
    credentialPlaceholder: "sk-...",
    credentialHelp: "查询 /v1/dashboard/billing/subscription 与近 100 天 usage 汇总计算剩余额度",
    credentialFieldCount: 1,
    secondaryCredential: null,
    defaultUnit: "USD",
    supportsManualLimit: true,
    supportsCurrencyOverride: true,
    supportsPriceMultiplier: true
  },
  {
    id: "litellm-key",
    name: "LiteLLM Proxy",
    description: "LiteLLM 代理 Key 预算查询（GET /key/info）",
    credentialLabel: "Virtual API Key",
    credentialPlaceholder: "sk-...",
    credentialHelp: "使用 LiteLLM Proxy 颁发的 Virtual Key 查询预算上限（max_budget）与当前消费（spend）",
    credentialFieldCount: 1,
    secondaryCredential: null,
    defaultUnit: "USD",
    supportsManualLimit: true,
    supportsCurrencyOverride: true,
    supportsPriceMultiplier: true
  }
];

function meter(
  id: string,
  label: string,
  remaining: number | null,
  used: number | null,
  limit: number | null,
  unit: string,
  kind: QuotaMeter["kind"] = "quota",
  aggregate = false,
  resetAt: string | null = limit === null ? null : RESET_SOON_AT
): QuotaMeter {
  const remainingValue = remaining ?? (limit !== null && used !== null ? limit - used : null);
  const remainingPercent =
    limit !== null && limit > 0 && remainingValue !== null
      ? Math.max(0, Math.min(100, (remainingValue / limit) * 100))
      : null;
  return {
    id,
    label,
    remaining,
    used,
    limit,
    unit,
    kind,
    aggregate,
    resetAt,
    remainingPercent
  };
}

function provider(overrides: Partial<QuotaProvider> & Pick<QuotaProvider, "id" | "name">): QuotaProvider {
  const base: QuotaProvider = {
    id: overrides.id,
    mode: "official",
    name: overrides.name,
    officialPresetId: "deepseek-api",
    officialPresetName: "DeepSeek API",
    officialPresetAvailable: true,
    officialPresetUnavailableReason: null,
    relayPresetId: null,
    relayPresetName: null,
    relayPresetAvailable: true,
    relayPresetUnavailableReason: null,
    baseUrl: "",
    allowInsecureHttp: false,
    manualLimit: null,
    currencyOverride: "",
    defaultUnit: "USD",
    priceMultiplier: 1,
    refreshIntervalMinutes: 30,
    showInFloatingWindow: true,
    sortOrder: null,
    group: "",
    alertConfig: createDefaultProviderAlertConfig(),
    snapshot: {
      primaryMeterId: "primary",
      meters: [meter("primary", "可用额度", 88.5, 31.5, 120, "CNY", "balance", true)]
    },
    status: "ok",
    lastCheckedAt: CHECKED_AT,
    lastError: "",
    createdAt: "2026-08-01T08:00:00.000Z",
    updatedAt: CHECKED_AT,
    hasApiKey: true,
    hasSecondaryCredential: false,
    credentialConfigured: true,
    alerts: [],
    alertState: "none",
    activeAlertCount: 0,
    usageTrend: null
  };

  return { ...base, ...overrides };
}

function createProviders(): QuotaProvider[] {
  const glmAlert: ProviderAlertEvaluation = {
    providerId: "glm-plan",
    providerName: "智谱 GLM Coding Plan - 团队研发订阅",
    code: "low_remaining",
    severity: "warning",
    meterId: "quota-token-5h",
    meterLabel: "Token 额度（5 小时）",
    remaining: 18,
    remainingPercent: 18,
    unit: "%",
    threshold: 20,
    resetAt: RESET_SOON_AT,
    snoozedUntil: null,
    message: "剩余比例 18%，低于阈值 20%"
  };

  const xaiAlert: ProviderAlertEvaluation = {
    providerId: "xai-billing",
    providerName: "xAI / Grok 生产团队",
    code: "low_balance",
    severity: "critical",
    meterId: "prepaid",
    meterLabel: "预付余额",
    remaining: -4.25,
    remainingPercent: 0,
    unit: "USD",
    threshold: 5,
    resetAt: null,
    snoozedUntil: null,
    message: "剩余 -4.25 USD，低于阈值 5 USD"
  };

  return [
    provider({
      id: "deepseek",
      name: "DeepSeek 主账户",
      snapshot: {
        primaryMeterId: "balance-cny",
        meters: [
          meter("balance-cny", "CNY 可用余额", 88.5, 31.5, 120, "CNY", "balance", true, null),
          meter("balance-usd", "USD 可用余额", 12.36, null, null, "USD", "balance", true, null)
        ]
      },
      usageTrend: {
        delta24h: 3.6,
        delta7d: 21.4,
        dailyBurnRate: 3.06,
        estimatedRunwayDays: 28.9,
        unit: "CNY",
        sampleCount: 16,
        updatedAt: CHECKED_AT
      }
    }),
    provider({
      id: "glm-plan",
      name: "智谱 GLM Coding Plan - 团队研发订阅",
      officialPresetId: "glm-coding-plan-cn",
      officialPresetName: "智谱 GLM Coding Plan（国内）",
      defaultUnit: "%",
      alertConfig: {
        enabled: true,
        notify: true,
        cooldownMinutes: 240,
        alertOnError: false,
        defaultRule: {
          remainingPercentBelow: 20,
          remainingBelow: null,
          criticalPercentBelow: 10,
          criticalRemainingBelow: null
        },
        meterRules: {}
      },
      alerts: [glmAlert],
      alertState: "warning",
      activeAlertCount: 1,
      snapshot: {
        primaryMeterId: "quota-token-5h",
        meters: [
          meter("quota-token-5h", "Token 额度（5 小时）", 18, 82, 100, "%", "quota", false, RESET_SOON_AT),
          meter("quota-token-weekly", "Token 额度（每周）", 62, 38, 100, "%", "quota", false, RESET_WEEK_AT),
          meter("quota-mcp-monthly", "MCP 额度（每月）", 184, 16, 200, "次", "quota", false, RESET_MONTH_AT)
        ]
      }
    }),
    provider({
      id: "xai-billing",
      name: "xAI / Grok 生产团队",
      officialPresetId: "xai-billing",
      officialPresetName: "xAI / Grok 余额",
      defaultUnit: "USD",
      hasSecondaryCredential: true,
      alertConfig: {
        enabled: true,
        notify: true,
        cooldownMinutes: 60,
        alertOnError: true,
        defaultRule: {
          remainingPercentBelow: 20,
          remainingBelow: 10,
          criticalPercentBelow: 5,
          criticalRemainingBelow: 5
        },
        meterRules: {}
      },
      alerts: [xaiAlert],
      alertState: "critical",
      activeAlertCount: 1,
      snapshot: {
        primaryMeterId: "prepaid",
        meters: [
          meter("prepaid", "预付余额", -4.25, 54.25, 50, "USD", "balance", true, null),
          meter("postpaid", "本月后付费额度", 32.8, 17.2, 50, "USD", "spend", false, RESET_MONTH_AT)
        ]
      },
      usageTrend: {
        delta24h: 2.4,
        delta7d: 14.2,
        dailyBurnRate: 2.03,
        estimatedRunwayDays: 0,
        unit: "USD",
        sampleCount: 12,
        updatedAt: CHECKED_AT
      }
    }),
    provider({
      id: "minimax-cn",
      name: "MiniMax Token Plan（国内）",
      officialPresetId: "minimax-token-plan-cn",
      officialPresetName: "MiniMax Token Plan（国内）",
      defaultUnit: "次",
      snapshot: {
        primaryMeterId: "plan-m25-interval",
        meters: [
          meter("plan-m25-interval", "MiniMax-M2.5 · 滚动窗口额度", 420, 80, 500, "次", "quota", false, RESET_SOON_AT),
          meter("plan-m25-weekly", "MiniMax-M2.5 · 每周额度（2x 加成）", 2400, 600, 3000, "次", "quota", false, RESET_WEEK_AT),
          meter("plan-m25-hs-interval", "MiniMax-M2.5-Highspeed · 滚动窗口额度", 190, 10, 200, "次", "quota", false, RESET_SOON_AT),
          meter("plan-m25-hs-weekly", "MiniMax-M2.5-Highspeed · 每周额度", 80, 20, 100, "%", "quota", false, RESET_WEEK_AT),
          meter("plan-speech-weekly", "MiniMax-Speech · 每周额度（无限额度）", null, 128, null, "次", "quota", false, RESET_WEEK_AT)
        ]
      }
    }),
    provider({
      id: "openrouter-credits",
      name: "OpenRouter 主账户",
      officialPresetId: "openrouter-credits",
      officialPresetName: "OpenRouter 账户余额",
      defaultUnit: "USD",
      snapshot: {
        primaryMeterId: "account-credits",
        meters: [
          meter("account-credits", "账户余额", 24.48, 25.52, 50, "USD", "balance", true, null),
          meter("grant-credits", "赠金余额", 0.0042, 4.9958, 5, "USD", "quota", false, null)
        ]
      },
      usageTrend: {
        delta24h: 2.04,
        delta7d: 14.2,
        dailyBurnRate: 2.03,
        estimatedRunwayDays: 12.1,
        unit: "USD",
        sampleCount: 22,
        updatedAt: CHECKED_AT
      }
    }),
    provider({
      id: "relay-error",
      mode: "relay",
      name: "亚太中转站 / Production Gateway With A Very Long Name",
      officialPresetId: null,
      officialPresetName: null,
      relayPresetId: "sub2api",
      relayPresetName: "Sub2API",
      relayPresetAvailable: true,
      relayPresetUnavailableReason: null,
      baseUrl: "https://gateway.example.com",
      snapshot: {
        primaryMeterId: "primary",
        meters: [meter("primary", "账户余额", 6.4, 13.6, 20, "USD", "balance", true, RESET_SOON_AT)]
      },
      lastError: "请求超时（网关响应超时）",
      status: "error"
    }),
    provider({
      id: "pending",
      name: "OpenRouter 备用 Key",
      officialPresetId: "openrouter-key",
      officialPresetName: "OpenRouter API Key 额度",
      snapshot: null,
      lastCheckedAt: null,
      status: "pending"
    }),
    provider({
      id: "retired-billing",
      name: "硅基流动历史账单",
      officialPresetId: "siliconflow-cn",
      officialPresetName: "硅基流动（国内）",
      officialPresetAvailable: false,
      officialPresetUnavailableReason: "国内余额接口已于 2026-08-14 停服，暂停查询，仅展示历史数据",
      status: "unavailable",
      snapshot: {
        primaryMeterId: "cost",
        meters: [meter("cost", "本月已用", null, 15, null, "USD", "spend", false, null)]
      }
    })
  ];
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function inputToProvider(input: ProviderInput, existing?: QuotaProvider): QuotaProvider {
  const now = CHECKED_AT;
  const presetInfo = input.mode === "official" ? PRESETS.find((item) => item.id === input.officialPresetId) : null;
  const relayPresetInfo = input.mode === "relay" ? RELAY_PRESETS.find((item) => item.id === input.relayPresetId) : null;
  const hasSecondary = input.clearSecondaryCredential
    ? false
    : Boolean(input.secondaryCredential?.trim()) || Boolean(existing?.hasSecondaryCredential);

  return provider({
    ...(existing || {}),
    id: input.id || `fixture-${Date.now()}`,
    mode: input.mode,
    name: input.name || presetInfo?.name || relayPresetInfo?.name || "未命名站点",
    officialPresetId: input.mode === "official" ? input.officialPresetId : null,
    officialPresetName: input.mode === "official" ? presetInfo?.name || null : null,
    officialPresetAvailable: input.mode !== "official" || Boolean(presetInfo),
    relayPresetId: input.mode === "relay" ? input.relayPresetId : null,
    relayPresetName: input.mode === "relay" ? relayPresetInfo?.name || null : null,
    relayPresetAvailable: input.mode !== "relay" || Boolean(relayPresetInfo),
    relayPresetUnavailableReason: null,
    baseUrl: input.mode === "relay" ? input.baseUrl : "",
    allowInsecureHttp: input.mode === "relay" ? Boolean(input.allowInsecureHttp) : false,
    manualLimit: input.manualLimit,
    currencyOverride: input.currencyOverride,
    defaultUnit: input.mode === "relay" ? relayPresetInfo?.defaultUnit || "USD" : presetInfo?.defaultUnit || "USD",
    priceMultiplier: input.mode === "relay" ? input.priceMultiplier : 1,
    refreshIntervalMinutes: input.refreshIntervalMinutes,
    alertConfig: input.alertConfig ? clone(input.alertConfig) : existing?.alertConfig || createDefaultProviderAlertConfig(),
    updatedAt: now,
    hasApiKey: true,
    hasSecondaryCredential: hasSecondary,
    credentialConfigured: true
  });
}

export function installVisualFixture(rawScenario: string | null) {
  const supportedScenarios: VisualFixtureScenario[] = ["default", "empty", "error", "loading", "one", "two"];
  const scenario = supportedScenarios.includes(rawScenario as VisualFixtureScenario)
    ? (rawScenario as VisualFixtureScenario)
    : "default";
  const visualParams = new URLSearchParams(window.location.search);
  const visualTheme = visualParams.get("visual-theme");
  const visualContrast = visualParams.get("visual-contrast");
  const visualMaterial = visualParams.get("visual-material");
  const visualMotion = visualParams.get("visual-motion");
  const fixtureProviders = createProviders();
  let providers =
    scenario === "empty"
      ? []
      : scenario === "one"
        ? fixtureProviders.slice(0, 1)
        : scenario === "two"
          ? fixtureProviders.slice(0, 2)
          : fixtureProviders;
  let alertSettings: GlobalAlertSettings = {
    ...createDefaultGlobalAlertSettings(),
    enabled: true
  };
  let floatingPrefs: FloatingPrefs = createDefaultFloatingPrefs();
  let focusIntent: FocusIntent | null = null;
  const providersUpdatedListeners = new Set<() => void>();
  const focusIntentListeners = new Set<(intent: FocusIntent) => void>();
  const floatingPrefsListeners = new Set<(prefs: FloatingPrefs) => void>();
  const floatingSyncListeners = new Set<() => void>();

  const syncChannel =
    typeof BroadcastChannel === "function"
      ? new BroadcastChannel(`quota-dock-visual-fixture:${scenario}`)
      : null;

  syncChannel?.addEventListener("message", (event: MessageEvent<VisualFixtureMessage>) => {
    if (event.data?.type === "providers" && Array.isArray(event.data.providers)) {
      providers = clone(event.data.providers);
      for (const listener of providersUpdatedListeners) {
        listener();
      }
      for (const listener of floatingSyncListeners) {
        listener();
      }
      const syncProviders = window.__quotaSyncProviders;
      if (typeof syncProviders === "function") {
        void syncProviders();
      }
    } else if (event.data?.type === "alert-settings" && event.data.alertSettings) {
      alertSettings = clone(event.data.alertSettings);
    } else if (event.data?.type === "floating-prefs" && event.data.floatingPrefs) {
      floatingPrefs = clone(event.data.floatingPrefs);
      for (const listener of floatingPrefsListeners) {
        listener(clone(floatingPrefs));
      }
    }
  });

  if (visualTheme === "dark" || visualTheme === "light") {
    document.documentElement.dataset.visualTheme = visualTheme;
    document.documentElement.dataset.theme = visualTheme;
    document.documentElement.style.colorScheme = visualTheme;
  }
  if (visualContrast === "more") {
    document.documentElement.dataset.visualContrast = "more";
  }
  if (visualMaterial === "solid") {
    document.documentElement.dataset.visualMaterial = "solid";
  }
  if (visualMotion === "reduced") {
    document.documentElement.dataset.visualMotion = "reduced";
  }

  function waitForever<T>() {
    return new Promise<T>(() => {});
  }

  function broadcastProviders() {
    syncChannel?.postMessage({ type: "providers", providers: clone(providers) } satisfies VisualFixtureMessage);
  }

  function emitFloatingPrefs() {
    const snap = clone(floatingPrefs);
    syncChannel?.postMessage({ type: "floating-prefs", floatingPrefs: snap } satisfies VisualFixtureMessage);
    for (const listener of floatingPrefsListeners) {
      listener(snap);
    }
    return snap;
  }

  const bridge: QuotaBridge = {
    async getSyncState() {
      return scenario === "error" ? { state: 1, label: "等待同步" } : { state: 0, label: "已同步" };
    },
    async listOfficialProviderPresets() {
      return clone(PRESETS);
    },
    async listRelayProviderPresets() {
      return clone(RELAY_PRESETS);
    },
    async listProviders() {
      if (scenario === "loading") {
        return waitForever<QuotaProvider[]>();
      }
      if (scenario === "error") {
        throw new Error("视觉测试：无法读取站点配置");
      }
      return clone(providers);
    },
    async saveProvider(input) {
      const existingIndex = providers.findIndex((item) => item.id === input.id);
      const saved = inputToProvider(input, existingIndex >= 0 ? providers[existingIndex] : undefined);
      if (existingIndex >= 0) {
        providers.splice(existingIndex, 1, saved);
      } else {
        providers.push(saved);
      }
      broadcastProviders();
      return clone(saved);
    },
    async setProviderFloatingVisibility(id, visible) {
      const current = providers.find((item) => item.id === id);
      if (!current) {
        throw new Error("站点不存在");
      }
      current.showInFloatingWindow = visible;
      current.updatedAt = CHECKED_AT;
      broadcastProviders();
      return clone(current);
    },
    async testRelayProvider(input): Promise<QuotaSnapshot> {
      const unit = input.currencyOverride || "USD";
      return {
        primaryMeterId: "balance",
        meters: [
          meter("balance", "可用余额", 42.36, 57.64, input.manualLimit ?? 100, unit, "balance", true, RESET_SOON_AT)
        ]
      };
    },
    async testOfficialProvider(): Promise<QuotaSnapshot> {
      return {
        primaryMeterId: "primary",
        meters: [
          meter("primary", "可用额度", 42.36, 57.64, 100, "USD", "balance", true, RESET_SOON_AT),
          meter("secondary", "Token 额度（5 小时）", 75, 25, 100, "%", "quota", false, RESET_SOON_AT)
        ]
      };
    },
    async deleteProvider(id) {
      providers = providers.filter((item) => item.id !== id);
      broadcastProviders();
      return true;
    },
    async refreshProvider(id) {
      const current = providers.find((item) => item.id === id);
      if (!current) {
        throw new Error("站点不存在");
      }
      if (!current.officialPresetAvailable) {
        return clone(current);
      }
      current.lastCheckedAt = CHECKED_AT;
      current.lastError = "";
      current.status = "ok";
      broadcastProviders();
      return clone(current);
    },
    async refreshDueProviders() {
      if (scenario === "loading") {
        return waitForever<QuotaProvider[]>();
      }
      if (scenario === "error") {
        throw new Error("视觉测试：浮窗自动刷新失败");
      }
      broadcastProviders();
      return clone(providers);
    },
    async refreshAll() {
      broadcastProviders();
      return clone(providers);
    },
    async openFloatingWindow(options) {
      if (options?.density) {
        floatingPrefs = { ...floatingPrefs, density: options.density };
        emitFloatingPrefs();
      }
      return true;
    },
    async closeFloatingWindow() {
      return true;
    },
    async getAlertSettings() {
      return clone(alertSettings);
    },
    async saveAlertSettings(patch) {
      alertSettings = {
        ...alertSettings,
        ...patch,
        quietHours: {
          ...alertSettings.quietHours,
          ...(patch.quietHours || {})
        }
      };
      syncChannel?.postMessage({ type: "alert-settings", alertSettings: clone(alertSettings) } satisfies VisualFixtureMessage);
      return clone(alertSettings);
    },
    async updateProviderAlertConfig(id, alertConfig: ProviderAlertConfig) {
      const current = providers.find((item) => item.id === id);
      if (!current) {
        throw new Error("站点不存在");
      }
      current.alertConfig = clone(alertConfig);
      broadcastProviders();
      return clone(current);
    },
    async snoozeProviderAlert(id, hours = 24) {
      const current = providers.find((item) => item.id === id);
      if (!current) {
        throw new Error("站点不存在");
      }
      const until = new Date(Date.now() + hours * 3600_000).toISOString();
      current.alerts = current.alerts.map((alert) => ({ ...alert, snoozedUntil: until }));
      broadcastProviders();
      return clone(current);
    },
    async clearProviderAlertSnooze(id) {
      const current = providers.find((item) => item.id === id);
      if (!current) {
        throw new Error("站点不存在");
      }
      current.alerts = current.alerts.map((alert) => ({ ...alert, snoozedUntil: null }));
      broadcastProviders();
      return clone(current);
    },
    async getUsageHistory(_id): Promise<UsageHistorySample[]> {
      return [
        { t: NOW_MS - 7 * 86_400_000, r: 38.68, u: 11.32, l: 50, rst: null },
        { t: NOW_MS - 86_400_000, r: 26.52, u: 23.48, l: 50, rst: null },
        { t: NOW_MS, r: 24.48, u: 25.52, l: 50, rst: null }
      ];
    },
    isBackgroundScheduleSupported() {
      return false;
    },
    getFocusIntent() {
      return focusIntent ? clone(focusIntent) : null;
    },
    consumeFocusIntent() {
      const current = focusIntent ? clone(focusIntent) : null;
      focusIntent = null;
      return current;
    },
    setSubInput() {
      return false;
    },
    removeSubInput() {
      return false;
    },
    setSubInputValue() {
      return false;
    },
    redirectHotKeySetting() {
      // No-op in fixture.
    },
    onProvidersUpdated(listener) {
      providersUpdatedListeners.add(listener);
      return () => providersUpdatedListeners.delete(listener);
    },
    onFocusIntent(listener) {
      focusIntentListeners.add(listener);
      return () => focusIntentListeners.delete(listener);
    }
  };

  const floatingBridge: FloatingBridge = {
    getFloatingPrefs() {
      return clone(floatingPrefs);
    },
    updateFloatingPrefs(patch) {
      floatingPrefs = { ...floatingPrefs, ...(patch || {}) };
      return emitFloatingPrefs();
    },
    reportFloatingLayout() {
      return true;
    },
    openMainPanel(options) {
      if (options && (options.focusProviderId || options.providerId || options.filter)) {
        focusIntent = {
          providerId: options.focusProviderId || options.providerId || null,
          filter: options.filter || null,
          triggerRefresh: Boolean(options.triggerRefresh),
          source: "floating",
          createdAt: Date.now()
        };
        for (const listener of focusIntentListeners) {
          listener(clone(focusIntent));
        }
      }
      return true;
    },
    setFloatingAlwaysOnTop(flag) {
      floatingPrefs = { ...floatingPrefs, alwaysOnTop: Boolean(flag) };
      return emitFloatingPrefs();
    },
    dockFloatingWindow(_edge: FloatingDockEdge) {
      return emitFloatingPrefs();
    },
    notifyProvidersUpdated() {
      broadcastProviders();
      return true;
    },
    closeFloatingWindow() {
      return true;
    },
    onFloatingPrefsUpdated(listener) {
      floatingPrefsListeners.add(listener);
      return () => floatingPrefsListeners.delete(listener);
    },
    onFloatingSyncRequested(listener) {
      floatingSyncListeners.add(listener);
      return () => floatingSyncListeners.delete(listener);
    }
  };

  window.quotaBridge = bridge;
  window.floatingBridge = floatingBridge;
}
