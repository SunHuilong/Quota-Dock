# 平台查询接口核对

核对日期：2026-12-16。范围为 Quota Dock 内置的官方按量 API 余额、Key 额度与 Coding / Token Plan 订阅查询。依据官方文档、OpenAPI 规范、官方客户端源码与只读空鉴权/假凭证实时探活（2026-12-16）；解析验证使用本地模拟响应，未使用真实账户凭证调用上游。

## 按量 API 预设（19 个）

| 预设 ID | 平台 | 请求与鉴权 | 核对结果与适配 |
| --- | --- | --- | --- |
| `deepseek-api` | DeepSeek API | `GET https://api.deepseek.com/user/balance`，Bearer API Key | `balance_infos` 按 CNY、USD 排序展示，CNY 为主额度，合法零余额有效；禁用币种覆盖。[官方文档](https://api-docs.deepseek.com/api/get-user-balance/) |
| `kimi-api-cn` | Kimi API（国内） | `GET https://api.moonshot.cn/v1/users/me/balance`，Bearer API Key | 读取 `data.available_balance`（CNY）；严格校验数字 `code === 0`（拒绝 `""`/`false` 隐式转 0）与 `status !== false`。国内与国际 Key 不互通。[官方文档](https://platform.kimi.com/docs/api/balance) |
| `kimi-api-global` | Kimi API（国际） | `GET https://api.moonshot.ai/v1/users/me/balance`，Bearer API Key | 同上，单位 USD。[官方文档](https://platform.kimi.ai/docs/api/balance) |
| `stepfun-api` | 阶跃星辰 StepFun API（国内） | `GET https://api.stepfun.com/v1/accounts`，Bearer API Key | 优先读取顶层 `balance`（CNY），保留旧嵌套结构兼容。[官方文档](https://platform.stepfun.com/docs/zh/api-reference/accounts/get) |
| `stepfun-api-global` | 阶跃星辰 StepFun API（国际） | `GET https://api.stepfun.ai/v1/accounts`，Bearer API Key | 新增国际站预设；优先读取顶层 `balance`（USD），与国内站 Key 不互通。[官方文档](https://platform.stepfun.com/docs/en/api-reference/accounts/get) |
| `ppio` | PPIO 派欧算力 | `GET https://api.ppio.com/openapi/v1/billing/balance/detail`，Bearer `ppsk_...` + `Content-Type: application/json` | 新增国内算力平台；读取 `availableBalance / 10000`（CNY）。[官方文档](https://ppio.com/docs/management/reference-billing-get-balance-detail) |
| `novita-ai` | Novita AI | `GET https://api.novita.ai/openapi/v1/billing/balance/detail`，Bearer API Key + `Content-Type: application/json` | 读取 `availableBalance / 10000`（USD）。[官方文档](https://docs.novita.ai/api-reference/basic-get-user-balance) |
| `openrouter-credits` | OpenRouter 账户余额 | `GET https://openrouter.ai/api/v1/credits`，Bearer API Key / Management Key | 重新启用；主指标为 `total_credits - total_usage`（USD，`aggregate: true`），若存在 `grant_credits > 0` 则附加 `grant-credits` 次级指标（`aggregate: false`）。个人账号可用普通 API Key，组织账号需 Management Key。[官方文档](https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits) |
| `openrouter-key` | OpenRouter API Key 额度 | `GET https://openrouter.ai/api/v1/key`，Bearer `sk-or-...` | 修复 `resetAt`（依次读取 `budgets[key_limit].resets_at`、`effective_budget.resets_at`、旧 `reset_at`）；支持 `include_byok_in_limit: true` 计入同周期 `byok_usage_*`（优先采用 `key_limit.spend_usd`）；`limit: null` 时回退 `effective_budget`，并列存在非 `key_limit` 有效预算时附加 `effective-budget` 护栏指标；仅 `is_free_tier === true` 时展示 `free_model_daily_requests`。[官方文档](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key) |
| `xai-billing` | xAI / Grok 余额 | `GET https://management-api.x.ai/v1/billing/teams/{team_id}/{prepaid/balance,postpaid/invoice/preview}`，Bearer Management Key + 可选 Team ID | 重新启用（双字段，Team ID 可选）；省略 Team ID 时调用 `/auth/management-keys/validation` 自动识别 `SCOPE_TEAM` 的 `scopeId`/`teamId`（不将组织 `scopeId` 误当 Team ID）；通过 `Promise.allSettled` 容错单项 404/403；修复记账符号缺陷，采用 `-prepaidRaw / 100`（负值表示剩余预付额度，正值表示欠费，禁用 `Math.abs`）。[官方文档](https://docs.grok.com/developers/rest-api-reference/management) |
| `vercel-ai-gateway` | Vercel AI Gateway | `GET https://ai-gateway.vercel.sh/v1/credits`，Bearer AI Gateway API Key | 新增；读取 `balance` 与 `total_used`（USD，`aggregate: true`），若返回 `token_pass.remaining` 则附加次级 `token-pass` 指标（`aggregate: false`）。[官方文档](https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api#check-credit-balance) |
| `zenmux-api` | ZenMux 按量余额 | `GET https://zenmux.ai/api/v1/management/payg/balance`，Bearer Management API Key | 新增；校验 `success !== false`，读取 `data.total_credits`（USD）。需使用 2026-11-10 后新版 Management Key（旧 `sk-mg-v1-*` 已停用）。[官方文档](https://zenmux.ai/docs/api/platform/payg-balance) |
| `aihubmix` | AIHubMix | `GET https://aihubmix.com/api/user/self`，原始 `Authorization`（`fd...` Manage Key / System Access Token）+ `Content-Type: application/json` | 修复换算风险：仅对 `data.quota`/`quota` 除以 `500000`，不对美元 `balance` 回退值误除 `500000`；拒绝 `success: false`。[官方文档](https://docs.aihubmix.com/cn/api/CliEndpoints/get-self)、[官方 CLI](https://github.com/AIhubmix/platfrom-cli/blob/main/internal/api/client.go) |
| `venice-ai` | Venice AI | `GET https://api.venice.ai/api/v1/billing/balance`，Bearer Admin API Key | 新增；读取 `balances.usd` 作为主指标（OpenAPI 规定零余额时为 `null`，按 `0` 处理，`aggregate: true`），若存在质押 DIEM / `diemEpochAllocation` 则附加次级 `diem` 指标（`aggregate: false`）。[官方文档](https://docs.venice.ai/api-reference/endpoint/billing/balance) |
| `nanogpt-api` | NanoGPT 按量余额 | `POST https://api.nano-gpt.com/api/check-balance`，`x-api-key` 请求头 | 新增；读取 `usd_balance`（USD，`aggregate: true`）。[官方文档](https://docs.nano-gpt.com/api-reference/endpoint/check-balance) |
| `fal-ai` | Fal.ai | `GET https://api.fal.ai/v1/account/billing?expand=credits`，`Authorization: Key <API_KEY>` | 新增；读取 `credits.current_balance` 与 `credits.currency`（USD，`aggregate: true`），需 `billing:usage:read` 权限。[官方文档](https://fal.ai/docs/platform-apis/v1/account/billing) |
| `elevenlabs` | ElevenLabs | `GET https://api.elevenlabs.io/v1/user/subscription`，`xi-api-key` 请求头 | 新增；读取 `character_limit - character_count`（`Credits`，`aggregate: false`，禁用币种覆盖）与 `next_character_count_reset_unix`。[官方文档](https://elevenlabs.io/docs/api-reference/user/subscription/get) |
| `poe-api` | Poe API | `GET https://api.poe.com/usage/current_balance`，Bearer API Key | 新增；读取 `current_point_balance`（`Points`，`aggregate: false`，禁用币种覆盖）。[官方文档](https://creator.poe.com/docs/external-applications/usage-api) |
| `firecrawl` | Firecrawl | `GET https://api.firecrawl.dev/v2/team/credit-usage`，Bearer `fc-...` | 新增；校验 `success !== false`，读取 `remainingCredits`、`planCredits` 与 `billingPeriodEnd`（`Credits`，`aggregate: false`，禁用币种覆盖）。[官方文档](https://docs.firecrawl.dev/api-reference/endpoint/credit-usage) |

## Coding / Token Plan 预设（8 个）

| 预设 ID | 平台 | 请求与鉴权 | 核对结果与适配 |
| --- | --- | --- | --- |
| `minimax-token-plan-cn` | MiniMax Token Plan（国内） | `GET https://api.minimax.cn/v1/token_plan/remains`，Bearer Key + `Content-Type: application/json` | 新增国内站官方路由（不使用需 Cookie 的旧 `/coding_plan/remains`），共享新版 MiniMax 解析器。[官方 CLI](https://github.com/MiniMax-AI/cli/blob/main/src/client/endpoints.ts) |
| `minimax-token-plan` | MiniMax Token Plan（国际） | `GET https://api.minimax.io/v1/token_plan/remains`，Bearer Key + `Content-Type: application/json` | 迁移至官方规范域名 `api.minimax.io` 并补充 JSON Content-Type；移植 `MiniMax-AI/cli` 的 `resolveQuotaCounts` 修复新旧 `*_usage_count` 语义反转；修复零总额 + `remaining_percent` 桶（输出 `%` 而非 `0/0 次`，并跳过无百分比空桶）；修复 `isUnavailablePlan`（双窗口 `total=0` 且 `status=3` 时跳过而非误标无限）；在周标签展示 `weekly_boost_permille` 倍率同时保证 `remainingPercent <= 100`。[官方 CLI quota.ts](https://github.com/MiniMax-AI/cli/blob/main/src/utils/quota.ts)、[quota-table.ts](https://github.com/MiniMax-AI/cli/blob/main/src/output/quota-table.ts) |
| `glm-coding-plan-cn` | 智谱 GLM Coding Plan（国内） | `GET https://open.bigmodel.cn/api/monitor/usage/quota/limit`，原始 Authorization（失败时单次重试 Bearer） | 仅请求权威主接口 `quota/limit`（移除无实效的 `model-usage`/`tool-usage` 冗余请求）；修复死代码 Bearer 回退（HTTP 200 返回 `{ success: false }` 或 `code: 401/403` 且原凭证非 Bearer 时触发单次重试）；支持纯百分比 `TIME_LIMIT`（`unit: 5` 无次数时按 `%` 展示）；严格校验非 200 `code`。[官方脚本](https://github.com/zai-org/zai-coding-plugins/blob/main/plugins/glm-plan-usage/skills/usage-query-skill/scripts/query-usage.mjs) |
| `zai-coding-plan` | Z.AI Coding Plan（国际） | `GET https://api.z.ai/api/monitor/usage/quota/limit`，原始 Authorization（失败时单次重试 Bearer） | 与 `glm-coding-plan-cn` 共享鉴权重试与解析逻辑。[官方脚本](https://github.com/zai-org/zai-coding-plugins/blob/main/plugins/glm-plan-usage/skills/usage-query-skill/scripts/query-usage.mjs) |
| `kimi-code-cn` | Kimi Code（国内） | `GET https://api.kimi.com/coding/v1/usages`，Bearer `sk-kimi-...` | 新增；与官方 `kimi-cli`（`usage.py`）保持一致，解析 `usage`（每周额度）与 `limits[].{window, detail}`（如 300 分钟 -> 5 小时额度）并按剩余比例换算为 `%` 指标，兼容纳秒 ISO `resetTime`。[官方 CLI](https://github.com/MoonshotAI/kimi-cli/blob/main/src/kimi_cli/ui/shell/usage.py) |
| `kimi-code-global` | Kimi Code（国际） | `GET https://api.kimi.ai/coding/v1/usages`，Bearer `sk-kimi-...` | 同上，独立国际站端点。[官方 CLI](https://github.com/MoonshotAI/kimi-cli/blob/main/src/kimi_cli/ui/shell/usage.py) |
| `zenmux-plan` | ZenMux Builder 订阅 | `GET https://zenmux.ai/api/v1/management/subscription/detail`，Bearer Management API Key | 新增；解析 `quota_5_hour` 与 `quota_7_day`，优先输出 Flows（`max_flows`/`used_flows`/`remaining_flows`），无 Flows 上限时按 0–1 比例 `usage_percentage` 输出 `%`。[官方文档](https://zenmux.ai/docs/api/platform/subscription-detail) |
| `nanogpt-plan` | NanoGPT 订阅套餐 | `GET https://api.nano-gpt.com/api/subscription/v1/usage`，`x-api-key` 请求头 | 新增；解析 `dailyInputTokens`、`weeklyInputTokens`、`dailyImages` 与试用 `tokens`（毫秒级 `resetAt`），遇到 `degraded: true` 空计数或 `active: false` 时明确报错而不伪造满额。[官方文档](https://docs.nano-gpt.com/api-reference/endpoint/subscription-usage) |

## 通用解析加固与双凭证契约

- `official-provider-helpers.js`：`numberValue` 严格限定仅接受 `number` 或 `string`（拒绝 `boolean`、空数组 `[]` 与对象隐式转为 `0`）；`normalizeResetAt` 过滤非正数时间戳（`<= 0` 返回 `null`，避免出现 1970 假重置时间）；`simplePreset` 支持自定义 `method`（如 NanoGPT `POST`）。
- 双凭证契约：`getOfficialProviderPresetSummary` 暴露 `credentialFieldCount`（`1 | 2`）与 `secondaryCredential` 描述对象；`normalizeOfficialProviderInput` 与 `executeOfficialProvider` 兼容单凭证字符串或 `{ primary, secondary }` 对象。

## 停用与未收录说明

- **继续停用（保留历史只读展示，移除执行与新增入口）**：
  - `siliconflow-cn`：国内 `/v1/user/info` 于 2026-08-14 停服，截至 2026-12-16 仍无公开替代接口。[国内发布日志](https://docs.siliconflow.cn/docs/release-notes/overview)
  - `siliconflow-global`：2026-12-16 实时探活返回 `HTTP 410 Gone`（`code: 20092`），国际余额接口已正式下线且无替代接口，本次移除并迁入停用列表。
  - `302ai`：2026-12-16 实时探活在 `api.302.ai` / `api.302ai.com` / `api.302ai.cn` 上均返回 `HTTP 404 Not Found`，无法确认有效，本次移除并迁入停用列表。
  - `openai-organization`、`anthropic-organization`：截至 2026-12-16 官方仍未提供预付余额接口（仅有组织级历史花费报表），保持停用。
- **未纳入官方固定预设**：
  - 自建中转站（Sub2API、New API / One API / Veloera / Done Hub / One Hub、OpenAI 账单兼容、LiteLLM Proxy）由「中转站」5 类标准模板承载（非本机地址默认要求 HTTPS，可在可选设置中显式开启非本机 HTTP），不再提供自由自定义请求路径或字段映射。
  - Chutes.ai、DeepInfra、Synthetic、MiniMax PAYG（`/account/query_balance`）等文档/返回结构暂未完全确认的平台按严格标准暂不收录。
