# 火山方舟模型列表与套餐额度

**普通按量付费**（`volcengine-paygo`）只使用普通方舟 API Key，通过 `GET https://ark.cn-beijing.volces.com/api/v3/models` 查询模型。不使用以下套餐控制面接口、查询凭据或额度查询。调用模型按量计费，价格以方舟账单为准。

[Magpie（yetone/magpie）源码](https://github.com/yetone/magpie/blob/main/internal/provider/volcengine_usage.go)按推理地址区分 Coding Plan（`/api/coding`）与 Agent Plan（`/api/plan`）。它直接查询额度时用账号的 Access Key ID 和 Secret Access Key（AK/SK）签名，请求 `open.volcengineapi.com`，不是用模型 API Key。另有本地 arkcli 查询路径，本插件不读取其登录状态，也不使用控制台 Cookie 或 SSO。

插件只查询所选套餐。请为查询身份按需授权下列只读操作；推理凭据与这些权限分开管理。所有请求均为 HTTPS `POST /?Action=操作名&Version=2024-01-01`，使用 [火山引擎 Go SDK 的 V4 签名规则](https://github.com/volcengine/volc-sdk-golang/blob/master/base/sign.go)（`cn-beijing/ark`），禁止跟随重定向。

## 模型列表

- Agent Plan 使用 [ListArkAgentPlanModel](https://docs.volcengine.com/docs/zh/ark/list-ark-agent-plan-model-api.md)。个人版传 `{"Edition":"personal"}`，企业版传 `{"Edition":"enterprise"}`。企业版查询模型不需要席位 ID。
- Coding Plan 使用 [ListArkCodingPlanModel](https://docs.volcengine.com/docs/zh/ark/list-ark-coding-plan-model-api.md)，请求体 `{}`。
- 仅配置模型 API Key 时使用内置列表，不发送控制面请求。配置 AK/SK 后可按套餐获取模型。模型与额度权限彼此独立，不必为查询模型授予额度权限。

接口文档只列出 `Datas[].ModelID`。2026-12-23 查询上述三个版本时，还收到了 `ModelCapability` 和动态负载 `Load`。插件按接口原样保留 ID，包括个人版的 `kimi-k2.8-preview` 和另外两个版本的 `kimi-k2-8-preview`。仅含 ID 的记录只匹配本套餐已知模型；缺少可用结果时不将空列表视为套餐没有模型。

模型选择器保留 `ark-code-latest`（Auto），对话模型要求支持文本输入和文本输出，排除 `kimi-k2.7-code` 和 `glm-5.3`，不按瞬时负载过滤。Auto 的实际模型由控制台决定，接口没有返回能力参数，插件按文本输入、131072 上下文和 65536 输出保守配置。

另按 `OutputModalities` 和模型 ID 注册[图片生成与向量化](../README.md#图片生成与向量化)：Agent Plan 的三款 Seedream 对应 `image`，三个套餐的 `doubao-embedding-vision` 对应 `embedding`。向量化只声明 OMP 原生接口支持的文本输入。OMP 要求非对话模型也填入窗口和输出字段，缺失时采用 OMP 的默认数值；这些数值不是生图尺寸或向量维度，不会作为生成预算发给方舟。

对话模型 `ModelCapability` 的映射规则：

- `ContextWindow` 是总窗口，不等于输入上限。OMP 的上下文取 `MaxInputTokens` 和 `ContextWindow` 的较小值，不把更大的总窗口当作可选输入窗口。输出取 `MaxCompletionTokens`，不超过总窗口。单位均为 token。
- 输入按 `InputModalities` 启用文本、图片和音频，不声明视频输入。
- 推理强度按 `Effort.SupportedLevels` 映射为 OMP 支持的档位；仅在默认值属于这些档位时使用 `DefaultLevel`。`none` 表示可关闭推理，不作为深度档位。没有 `none` 的可调模型在关闭时使用最低支持档位。

## 套餐额度

| 套餐 | 查询方式 | 额度与重置时间 |
| --- | --- | --- |
| Agent Plan 个人版 | [GetAFPUsage](https://docs.volcengine.com/docs/ark/get-afp-usage-api?lang=zh)，请求体 `{}` | `Quota` 为总 AFP，`Used` 为已用 AFP；`ResetTime` 为毫秒 |
| Agent Plan 企业版 | [GetSeatAFPUsage](https://docs.volcengine.com/docs/zh/ark/get-seat-afp-usage-api.md)，`SeatIDs` 必填；只取指定席位 | 同上，读取 `SeatAFPUsages` 中对应 `SeatID` 的记录 |
| Coding Plan 个人版 | [GetCodingPlanUsage](https://github.com/volcengine/ark-cli/blob/main/skills/arkcli-usage/references/arkcli-usage-plan.md)，[请求与响应字段参考 Magpie](https://github.com/yetone/magpie/blob/main/internal/provider/volcengine_usage.go)，请求体 `{}` | `QuotaUsage` 中 `Percent` 为已用百分比，`ResetTimestamp` 为秒，转换为毫秒；不推算 AFP 或请求数 |

Coding Plan 用量采用 Magpie 的 `open.volcengineapi.com` 入口；其余操作采用方舟文档的 `ark.cn-beijing.volcengineapi.com`。档位优先读取 `PlanType`，兼容 [Magpie 的 `Tier` 字段](https://github.com/yetone/magpie/blob/main/internal/provider/volcengine_usage.go)。个人版有用量但缺少档位时，另查 [GetPersonalPlan](https://docs.volcengine.com/docs/zh/ark/get-personal-plan-api.md)，`Plan` 传 `AgentPlan` 或 `CodingPlan`。无该权限仍展示已取得的用量。详情中的账号或席位短码来自本地摘要，并非真实账号或席位 ID。

按[官方 CLI 的窗口口径](https://github.com/volcengine/ark-cli/blob/main/skills/arkcli-usage/references/arkcli-usage-plan.md)显示 5 小时、7 天和月额度，不展示日额度。只展示有效窗口；零用量有效，零总额度不计。未返回重置时间时不估算，刷新时间也不是套餐到期时间。查询失败或没有有效窗口不表示额度无限。

签名测试使用 [Magpie 公布的 Go SDK 测试向量](https://github.com/yetone/magpie/blob/main/internal/provider/volcengine_usage_test.go)，不需要真实账号。未使用真实凭据验证额度接口的线上响应。
