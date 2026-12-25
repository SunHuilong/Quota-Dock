<p align="center">
  <img src="public/logo.png" width="96" alt="Quota Dock Logo" />
</p>

<h1 align="center">Quota Dock</h1>

<p align="center">
  集中查询、展示、告警和监控多个 AI 平台余额与套餐额度的 uTools 插件。
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.1-red.svg" alt="License: MITNC-1.1" /></a>
</p>

## 项目简介

Quota Dock 面向同时使用多个 AI API、Coding / Token Plan 或中转站的用户，将分散在不同平台的账户余额、已用额度、总额度、重置倒计时与消耗趋势汇总到一个看板中。项目提供主面板、多形态桌面浮窗、uTools 搜索框速查（`mainPush` 与站点动态指令）以及 uTools MCP 工具四种使用方式，支持低额度告警与定时自动刷新。

## 主要功能

- **多平台集中管理**：内置 27 个官方平台预设（19 个按量 API + 8 个 Coding / Token Plan），支持单凭证及双字段管理凭证（如 xAI Management Key + 可选 Team ID），并提供中转站标准模板（Sub2API、New API / One API 令牌与账户余额、OpenAI 账单兼容、LiteLLM Proxy）。
- **精准额度与趋势展示**：按币种/单位汇总余额，展示多子项额度、对齐的剩余比例进度条、实时重置倒计时（到期后自动触发刷新），以及本地 30 天用量历史驱动的今日 / 近 7 日消耗与预计可用天数趋势。
- **低额度与异常告警**：支持全局与单站点/分项双重阈值（按剩余金额或剩余比例分级警告/告急）、提醒冷却、5% 恢复滞回、免打扰时段、24 小时快速静音与批量合并系统通知。
- **uTools 深度集成**：
  - 搜索框直接输入 `余额` / `额度` / `quota` / `yd` 通过 `mainPush` 速查站点余额与告警状态，回车定位并刷新；
  - 可选自动同步各站点动态指令（直接输入站点名速查）与浮窗快捷键直达；
  - 插件内支持 `subInput` 搜索过滤（支持 `!alert`、`!error`）；
  - 在 uTools v8 环境下支持后台定时巡检（`requestSchedule`）。
- **桌面浮窗**：支持详细 / 紧凑两档视图、透明度调节、置顶切换、快捷移至屏幕四角与多屏记忆、单站点刷新、仅看告警筛选及一键回跳主面板定位。
- **外观与同步**：支持跟随系统 / 浅色 / 深色显示模式（主面板与浮窗实时同步），展示 uTools 云同步状态。
- **uTools MCP 工具**：向支持 MCP 的 AI Agent 提供脱敏后的额度总览、站点详情、健康检查、按需刷新与浮窗控制能力。

## 支持平台

### 按量 API（19 个）

| 平台 | 默认单位 | 鉴权说明 |
| --- | --- | --- |
| DeepSeek API | CNY / USD（固定顺序） | API Key |
| Kimi API（国内） | CNY | 国内站（`platform.kimi.com`）API Key |
| Kimi API（国际） | USD | 国际站（`platform.kimi.ai`）API Key |
| 阶跃星辰 StepFun API（国内） | CNY | 国内站（`platform.stepfun.com`）API Key |
| 阶跃星辰 StepFun API（国际） | USD | 国际站（`platform.stepfun.ai`）API Key |
| PPIO 派欧算力 | CNY | `ppsk_...` API Key |
| Novita AI | USD | API Key |
| OpenRouter 账户余额 | USD | 个人可用 API Key / Management Key；组织需 Management Key |
| OpenRouter API Key 额度 | USD | `sk-or-...` API Key（支持 BYOK 与有效预算护栏） |
| xAI / Grok 余额 | USD | Management Key + 可选 Team ID（支持自动识别 Team） |
| Vercel AI Gateway | USD | `vck_...` AI Gateway API Key |
| ZenMux 按量余额 | USD | 新版 Management API Key |
| AIHubMix | USD | `fd...` Manage Key / System Access Token |
| Venice AI | USD | Admin API Key（含 DIEM 周期额度） |
| NanoGPT 按量余额 | USD | UUID API Key（`x-api-key`） |
| Fal.ai | USD | 含 `billing:usage:read` 权限的 API Key |
| ElevenLabs | Credits | 含 `user_read` 权限的 API Key（`xi-api-key`） |
| Poe API | Points | Poe API Key |
| Firecrawl | Credits | `fc-...` API Key |

### Coding / Token Plan（8 个）

| 平台 | 默认单位 | 鉴权说明 |
| --- | --- | --- |
| MiniMax Token Plan（国内） | 次 / % | 国内站 Token Plan / M Plan 密钥 |
| MiniMax Token Plan（国际） | 次 / % | 国际站（`minimax.io`）Token Plan / M Plan 密钥 |
| 智谱 GLM Coding Plan（国内） | % / 次 | Coding Plan API Key |
| Z.AI Coding Plan（国际） | % / 次 | Coding Plan API Key |
| Kimi Code（国内） | % | `sk-kimi-...` 国内站密钥 |
| Kimi Code（国际） | % | `sk-kimi-...` 国际站密钥 |
| ZenMux Builder 订阅 | Flows / % | 新版 Management API Key |
| NanoGPT 订阅套餐 | Tokens / 张 | UUID API Key（`x-api-key`） |

### 已停用预设（5 个，历史只读）

以下平台因官方余额接口下线、停服或无公开预付余额接口，已迁入停用列表：`硅基流动（国内）`、`SiliconFlow（国际）`、`302.AI`、`OpenAI Organization`、`Anthropic Organization`。

已有停用站点会保留配置、凭证和历史快照，显示不可用原因，不再发起查询，也不计入余额汇总；仍可删除站点或切换浮窗展示。完整接口核对依据见 [平台接口审计](docs/provider-api-audit.md)。

## 快速开始

### 环境要求

- [Node.js](https://nodejs.org/) 与 npm
- [uTools](https://www.u.tools/)
- uTools 插件应用开发者工具

### 构建并加载

在项目根目录执行：

```bash
npm install
npm run build
```

构建产物会生成到 `dist/`。在 uTools 插件应用开发者工具中载入 `dist/plugin.json`，然后运行插件即可。

> Quota Dock 依赖 uTools 的 preload、数据库、加密存储和窗口 API。直接在普通浏览器中打开页面只能加载前端界面；如需离线视觉预览，可运行 `npx vite` 后访问 `/index.html?visual-fixture=default` 或 `/floating.html?visual-fixture=default`。

## 使用方法

1. 打开 Quota Dock，点击“添加站点”。
2. 选择“官方”并搜索挑选内置平台，或选择“中转站”选用对应网关模板并填写 `Base URL`。
3. 填写 API Key（以及平台要求的可选/必填辅助凭证），按需展开“低额度提醒”配置阈值。
4. 点击“测试”确认额度能够正确解析后保存；插件会立即刷新，并按更新间隔持续检查。
5. 点击顶部铃铛图标可配置全局告警、免打扰时段、动态指令与后台巡检（uTools v8）。
6. 点击顶部“浮窗”打开桌面监控窗口，通过每个站点的“浮窗”开关控制展示范围。

## 中转站

中转站模式内置 5 类标准接口模板，无需手动编写 Path、Headers JSON 或 JSON 字段路径：

| 模板 | 对应接口 | 适用范围 |
| --- | --- | --- |
| `Sub2API` | `GET /v1/usage` | Sub2API 网关钱包余额、订阅日/周/月额度与速率窗口 |
| `New API / One API（令牌额度）` | `GET /api/usage/token` | 查询单个令牌限额与剩余额度（兼容 Veloera / Done Hub / One Hub） |
| `New API / One API（账户余额）` | `GET /api/user/self` | 系统访问令牌 + 可选 User ID 查询账户总余额 |
| `OpenAI 账单兼容` | `GET /v1/dashboard/billing/*` | 传统 OpenAI Billing 兼容中转站 |
| `LiteLLM Proxy` | `GET /key/info` | LiteLLM Proxy Virtual Key 预算与消费查询 |

保存与测试时，密钥将与选定的中转站类型及 `Base URL` 目标强绑定；修改目标地址或类型时必须重新填写密钥，测试仅返回解析后的最终额度结果，不暴露原始响应体。非本机地址默认要求使用 HTTPS（仅 `localhost`、`127.0.0.1`、`[::1]` 直接允许 HTTP）；如确需访问可信局域网 HTTP 中转站，可在编辑器「可选设置」中显式开启「允许非本机 HTTP」。

## MCP 工具

插件注册了以下 uTools MCP 工具，供支持 MCP 的 AI Agent 调用：

| 工具 | 用途 |
| --- | --- |
| `quota_overview` | 刷新全部站点并返回额度总览、状态统计和分单位汇总 |
| `quota_provider_detail` | 刷新并返回指定站点的全部额度项 |
| `quota_refresh` | 按到期、全部或指定站点范围刷新额度 |
| `quota_health_check` | 检查缺少凭证、刷新失败、数据过期和低剩余额度等问题 |
| `quota_supported_platforms` | 查询内置平台预设及其安全摘要（含双字段凭证元信息） |
| `quota_floating_window` | 打开或关闭桌面浮窗 |
| `quota_set_floating_visibility` | 设置指定站点是否显示在浮窗中 |

MCP 查询结果经过脱敏，不包含 API Key、辅助凭证、请求 URL、请求配置或原始上游响应。单个站点刷新失败时，批量查询仍会继续处理其他站点。

## 数据与安全

- API Key 及双字段辅助凭证统一使用 uTools `dbCryptoStorage` 加密保存，并与站点目标（预设 ID 或中转站类型 + `Base URL`）绑定，不写入普通站点配置文档。
- 仅用户主动保存的站点配置与全局告警设置写入 uTools 云同步数据库（`schemaVersion: 3`）；定期/自动/手动刷新的额度快照、错误信息与检查时间统一缓存在插件本地数据目录的 `refresh-cache.json`，不触发同步库周期性写入。
- 告警防抖/静音状态（`alert-state.json`）、浮窗偏好（`floating-prefs.json`）、焦点意图（`focus-intent.json`）与 30 天用量历史（`usage-history.json`）同样仅保存在本地目录。
- 删除站点时会同时清理对应加密凭证、本地刷新缓存、告警状态与用量历史，并保留删除标记以处理云端旧数据回流。
- 额度请求由插件 preload 按固定官方预设或中转站标准模板发送，错误消息经过脱敏处理；测试请求仅返回解析后的额度数据。

## 开发命令

| 命令 | 说明 |
| --- | --- |
| `npm run manifest:generate` | 根据 `package.json` 版本和共享 Schema 片段生成 `public/plugin.json` |
| `npm run manifest:check` | 检查插件清单是否与生成器、共享 Schema 及项目版本一致 |
| `npm run test` | 使用 Node 内置测试运行器执行领域逻辑、迁移、接口适配、告警、历史趋势、浮窗、MCP 与界面回归测试 |
| `npm run build` | 执行 TypeScript 类型检查并构建主面板与浮窗 |
| `npm run verify` | 校验 Manifest，运行全部测试，并完成 TypeScript 检查与生产构建 |

`public/plugin.json` 是受管生成物。修改 MCP 工具 Schema 或入口命令时，请编辑 `scripts/mcp-schema-fragments.mjs` 或 `scripts/generate-plugin-manifest.mjs`，再执行 `npm run manifest:generate`。

## 技术栈

- Vue 3
- TypeScript
- Vite 6
- Lucide Vue
- Ajv 8（开发期 MCP Schema 验证）
- Node.js 内置测试运行器
- uTools preload、数据库、加密存储、搜索推送、动态指令、窗口与 MCP API

## 项目结构

```text
Quota-Dock/
├─ docs/
│  └─ provider-api-audit.md          # 官方平台查询接口核对记录
├─ public/
│  ├─ libs/
│  │  ├─ quota-core.js               # 额度模型、请求配置、解析与领域投影
│  │  ├─ provider-document.js        # v0/v1/v2 兼容解码与 v3 文档编码
│  │  ├─ provider-store.js           # 数据库访问、告警设置与 revision 重试
│  │  ├─ credential-store.js         # 单/双字段加密凭证适配器
│  │  ├─ local-storage.js            # 本地状态与历史文件持久化
│  │  ├─ refresh-cache.js            # 本地刷新缓存（snapshot / 检查时间 / 错误）
│  │  ├─ quota-alerts.js             # 双阈值告警评估、冷却、静音与合并通知
│  │  ├─ usage-history.js            # 本地 30 天用量历史与消耗/续航趋势计算
│  │  ├─ utools-features-sync.js     # mainPush 缓存、动态指令与 v8 后台调度
│  │  ├─ quota-service.js            # 额度刷新、凭证、告警与数据变更编排
│  │  ├─ official-provider-*.js      # 19 个按量 API + 8 个 Plan 官方预设
│  │  ├─ relay-provider-presets.js   # 5 类标准中转站模板（Sub2API / New API / Billing / LiteLLM）
│  │  └─ floating-window-controller.js / http-json-client.js / quota-mcp.js / mcp-handlers.js
│  ├─ plugin.json                    # 由脚本生成的 uTools 清单及 MCP Schema
│  └─ preload.js                     # 组装服务并暴露 quotaBridge / floatingBridge
├─ scripts/
│  ├─ generate-plugin-manifest.mjs   # Manifest 生成与过期检查
│  ├─ mcp-schema-fragments.mjs       # MCP 共享 Schema 片段
│  └─ tests/                         # Node 自动化测试套件
├─ src/
│  ├─ floating/                      # 桌面浮窗入口与组件
│  ├─ renderer/                      # 主看板编排、站点卡片、编辑器与告警设置弹窗
│  ├─ shared/                        # 类型、格式化、主题同步、桥接与离线视觉夹具
│  └─ styles/                        # 基础、主面板、编辑器、浮窗与可访问性样式
├─ floating.html                     # 浮窗构建入口
├─ index.html                        # 主面板构建入口
└─ vite.config.mts                   # Vite 多入口构建配置
```

## 许可协议

本项目采用 [MIT + No Capture License (MITNC-1.1)](LICENSE)（SPDX: `LicenseRef-MITNC-1.1`）许可协议。
