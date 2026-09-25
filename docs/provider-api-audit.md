# 平台查询接口核对

核对日期：2026-09-26。范围为 Quota Dock 内置且仍保留的官方余额、Key 额度与 Coding Plan 查询。依据官方接口文档和官方客户端源码；验证使用本地模拟响应，没有使用真实账户凭证调用上游。文档可用不等于已验证所有账户、地区和权限组合。

## 保留的查询

| 平台 | 请求与鉴权 | 核对结果与适配 |
| --- | --- | --- |
| DeepSeek | `GET https://api.deepseek.com/user/balance`，Bearer API Key | `balance_infos` 固定按 CNY、USD 顺序展示，使用币种生成稳定 ID；CNY 为主额度，即使为 0。只有单币种时显示实际返回币种。`is_available: false` 表示不足以推理，合法的零余额仍有效。禁用币种覆盖，旧覆盖值在成功刷新后清除。[官方文档](https://api-docs.deepseek.com/api/get-user-balance/) |
| Kimi 国内 | `GET https://api.moonshot.cn/v1/users/me/balance`，Bearer API Key | 保留 `data.available_balance` 和 CNY；拒绝明确失败的 `status` / 非零 `code`，兼容原有余额字段。[官方文档](https://platform.kimi.com/docs/api/balance) |
| Kimi 国际 | `GET https://api.moonshot.ai/v1/users/me/balance`，Bearer API Key | 同上，单位 USD。[官方文档](https://platform.kimi.ai/docs/api/balance) |
| StepFun | `GET https://api.stepfun.com/v1/accounts`，Bearer API Key | 官方余额字段为 `balance`，单位 CNY；现有解析已兼容该字段及旧包装结构。[官方文档](https://platform.stepfun.com/docs/zh/api-reference/accounts/get) |
| SiliconFlow 国际 | `GET https://api.siliconflow.com/v1/user/info`，Bearer API Key | 国际文档仍列出该接口，保留 `data.totalBalance` / USD。拒绝失败状态或非 `20000` 的业务码。国内停服公告不作为国际接口停服证据。[国际文档](https://docs.siliconflow.com/en/api-reference/userinfo/get-user-info) |
| 302.AI | `GET https://api.302.ai/dashboard/balance`，Bearer API Key | 保留 `data.balance` / USD，Key 需开启余额查询权限。[官方文档](https://doc.302.ai/262796252e0) |
| Novita | `GET https://api.novita.ai/openapi/v1/billing/balance/detail`，Bearer API Key | 保留 `availableBalance / 10000` 换算为 USD，补充 `Content-Type: application/json`。[官方文档](https://docs.novita.ai/api-reference/basic-get-user-balance) |
| OpenRouter Key | `GET https://openrouter.ai/api/v1/key`，Bearer API Key | 优先采用 `limit_remaining`；按 `limit_reset` 选择 daily/weekly/monthly 用量，缺失时兼容累计用量。无限额度不推算余额；Key 配额不加入账户余额汇总。`limit_reset` 是周期枚举，不作为时间戳；保留旧 `reset_at` 兼容。[官方文档](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key) |
| AIHubMix | `GET https://aihubmix.com/api/user/self`，fd 系统访问令牌 | 保留 `quota / 500000` 换算为 USD，拒绝 `success: false`，补充 JSON Content-Type。文档示例与客户端鉴权存在差异：沿用官方 CLI 的原始 `Authorization` 令牌形式；未凭猜测更换为 Bearer。[接口文档](https://docs.aihubmix.com/cn/api/CliEndpoints/get-self)、[凭证说明](https://docs.aihubmix.com/cn/api/aihubmix-cli)、[官方客户端](https://github.com/AIhubmix/platfrom-cli/blob/main/internal/api/client.go) |
| MiniMax Token Plan | `GET https://www.minimax.io/v1/token_plan/remains`，Bearer API Key | 保留当前地址，兼容 `model_remains`、滚动/每周额度、无限额度、`services` 和旧 `remains` 结构，次数单位为“次”；拒绝非零 `base_resp.status_code`。[官方套餐页面](https://platform.minimax.io/subscribe/token-plan?tab=individual__monthly) |
| GLM 国内 | `https://open.bigmodel.cn/api/monitor/usage/` 下的 GET 查询 | 主接口 `quota/limit`；辅助接口 `model-usage`、`tool-usage` 附日期范围。沿用官方脚本的原始 Authorization，只有主查询 HTTP 401/403 时重试 Bearer。无 unit 的历史 TOKENS_LIMIT 百分比按 5 小时、TIME_LIMIT 次数按每月解析。辅助请求失败、业务失败或单项数据损坏不覆盖有效主额度。[官方脚本](https://github.com/zai-org/zai-coding-plugins/blob/main/plugins/glm-plan-usage/skills/usage-query-skill/scripts/query-usage.mjs) |
| Z.AI 国际 | `https://api.z.ai/api/monitor/usage/` 下的 GET 查询 | 与 GLM 相同的主/辅助接口及降级规则。主额度缺失仍报错，不以辅助用量冒充套餐额度。[官方脚本](https://github.com/zai-org/zai-coding-plugins/blob/main/plugins/glm-plan-usage/skills/usage-query-skill/scripts/query-usage.mjs) |

## 移除与停用

- 移除 `xai-billing`、`openai-organization`、`anthropic-organization`、`openrouter-credits` 的执行代码、解析器与新增入口。OpenRouter Key 查询继续保留。
- 硅基流动国内发布日志于 2026-08-11 公告 `/user/info` 在 2026-08-14 停服，因此停用 `siliconflow-cn`。核对材料未提供可直接替换的公开余额接口，不推测新地址。[国内发布日志](https://docs.siliconflow.cn/docs/release-notes/overview)
- 旧站点保留名称、配置、凭证、历史快照及原检查时间，显示不可用原因。手动刷新直接返回历史记录；all/due 跳过；MCP selected/detail 返回 `preset_unavailable`。上述刷新不发起网络请求、不改写文档，主面板和 MCP 汇总均排除其余额。
- 停用站点禁止编辑和测试，仍可删除或切换浮窗展示。未知预设也沿用不可用处理。`spend` 数据模型继续兼容历史账单快照。

## 专业模式兼容

- 移除模板列表、桥接 API 和模板选择 UI，新旧专业站点统一显示“专业模式”，保留用户名称。
- 新建直接配置请求；默认 `GET /v1/usage`、Bearer Header、空 Body、空字段映射、USD、倍率 1、30 分钟刷新。
- 只有文档解码层识别历史 Sub2API 模板，补齐缺失映射；显式保存的映射（包括空字符串）、Headers、Body 等继续保留。未知模板不引入配置错误。
- 保持 `schemaVersion: 2`；后续写入将模板默认值实体化，并保留 `templateId: "custom"` 兼容旧版读取。启动不批量改写数据，运行时和界面不再使用模板 ID。
- 用户自定义 URL 不在此次官方接口核对范围内，不自动更换其服务地址或响应映射。

## 验证

- `npm run verify`：Manifest 一致性、Node 回归测试、TypeScript 类型检查和生产构建。
- 重点覆盖：DeepSeek 反转响应顺序/零余额/单币种/重载；各平台路由与鉴权；业务失败及 GLM 辅助失败；旧模板迁移/凭证保留；停用站点所有刷新入口无请求、无写入；历史余额汇总排除；MCP 输出 Schema 及分类约束。
- 修复专项测试暴露的既有 MCP 状态错误：`ok` 不再被空值回退误判为 `not_checked`，刷新成功计数与界面状态一致。
- 已生成使用模拟数据的离线界面页；浏览器安全策略禁止打开本地文件，因此未完成浏览器交互及截图验收。
- 真实 uTools 宿主的云同步、桌面浮窗及各平台真实账户权限仍需发布前在宿主环境抽查。
