# 火山方舟 · Oh My Pi

在 [Oh My Pi（OMP）](https://github.com/can1357/oh-my-pi) 中使用 Agent Plan、Coding Plan 或普通按量付费模型。对话走 OpenAI Responses API。套餐用户还可以查看额度和重置时间。

## 安装

在终端执行：

```sh
omp plugin install github:KasakiNova/omp-volcengine-provider
omp plugin list
```

确认列表中有 `omp-volcengine-provider`，然后**重启 OMP**。插件直接加载 TypeScript，无需构建。适配 OMP 19.8.9。

本地开发时，**改用** `omp plugin link .` 链接当前仓库，再重启 OMP。只想试用一次，可在仓库根目录运行 `omp --extension ./index.ts`。

## 快速开始

1. 在 OMP 交互终端输入 `/volcengine`，选择下表中的提供商，在遮罩输入框粘贴对应的 API Key。不要把密钥写进聊天或命令参数。
2. 套餐用户如只需调用模型，在 **Access Key ID** 处直接回车即可。需要动态更新模型或查看额度时，再[配置查询凭据](#套餐用量与查询凭据)。
3. 输入 `/model`，搜索提供商 ID 或模型名。套餐可先选 `ark-code-latest`（Auto，由方舟控制台决定实际模型），也可指定具体模型，例如 `volcengine-agent-plan/doubao-seed-2.1-pro`。

四个提供商独立登录。也可以在 OMP 中直接使用下表的 `/login` 命令。

| 提供商 | 登录命令 | 所需 API Key | 模型列表 |
| --- | --- | --- | --- |
| [Agent Plan 个人版](https://docs.volcengine.com/docs/zh/ark/agent-plan-personal-codex.md) | `/login volcengine-agent-plan` | 个人套餐专属 Key | Auto、内置或动态列表 |
| [Agent Plan 企业版](https://docs.volcengine.com/docs/zh/ark/agent-plan-enterprise-codex.md) | `/login volcengine-agent-plan-team` | 已分配席位的专属 Key | Auto、内置或动态列表 |
| [Coding Plan](https://docs.volcengine.com/docs/zh/ark/coding-plan-personal-ai-codex.md) | `/login volcengine-coding-plan` | Coding Plan 专属 Key | Auto、内置或动态列表 |
| [普通方舟 · 按量付费](https://docs.volcengine.com/docs/ark/api-key) | `/login volcengine-paygo` | 普通方舟 API Key | 仅动态列表 |

> **按量付费不抵扣套餐。** 插件不会在套餐失败时自动改用按量付费提供商。如果在方舟开启了套餐超额后付费，也可能产生额外费用。模型目录不含价格，OMP 显示零费用不代表免费，请以方舟账单为准。

## 模型列表与刷新

- **套餐**：只有套餐 API Key 时，首次使用内置列表。配置 AK/SK 后可向方舟查询最新目录。Auto 按纯文本模型配置，需要图片或音频输入时请选择支持该模态的具体模型。
- **按量付费**：用普通 API Key 请求 [GET /api/v3/models](https://docs.volcengine.com/docs/zh/ark/models-api.md)，只列出明确支持 Responses 的兼容对话模型，如 `volcengine-paygo/doubao-seed-2-2-turbo-261215`。即将下线的版本会在名称中标注。没有内置列表、Auto 或套餐 `/usage`。
- **刷新**：OMP 按当前配置和提供商缓存目录，通常复用两小时。换 Key 或模型未出现时，在 `/model` 中选中**提供商**，按 `F5` 强制刷新。刷新失败时沿用上次成功的列表；按量付费首次加载失败时请检查 Key、权限和网络。能看到模型不代表当前账号或套餐档位已获调用权限。

交互终端检测到已登录的提供商后，插件会优先使用本地图标缓存，必要时匿名下载[火山引擎图标](https://portal.volccdn.com/obj/volcfe/misc/favicon.png)。不会覆盖 `models.yml` 中的自定义图标。图标是否显示取决于客户端，不影响模型调用。

## 图片生成与向量化

- **图片生成**：Agent Plan 个人版和企业版可在 `/model` 的 **Image** 分类中选择 `doubao-seedream-5.0-flash`、`doubao-seedream-5.0-pro` 或 `doubao-seedream-5.5`，分配给 `image` 角色，供 `generate_image` 工具使用。支持文字和参考图，每次生成一张 PNG，默认 1024×1024，也可指定 1536×1024 或 1024×1536。最多 10 张参考图（PNG、JPEG、WebP、GIF），单张不超过 30 MB、3600 万像素，宽高均须大于 14 像素，宽高比在 1:16 至 16:1 之间。[方舟生图说明](https://docs.volcengine.com/docs/zh/ark/agent-plan-personal-visual-models.md)
- **向量化**：三个订阅套餐都可在 **Embedding** 分类中选择 `doubao-embedding-vision`。OMP 原生 `/embeddings` 客户端仅传文本，不传图片或视频。插件不新增 `emb` 聊天角色，也不自动更改 Mnemopi 检索设置。[方舟向量化说明](https://docs.volcengine.com/docs/zh/ark/agent-plan-personal-vectorized-models.md)

两项功能均消耗套餐额度。本插件不为按量付费提供商注册生图或向量模型。

## 套餐用量与查询凭据

运行 `/volcengine`，用同一个套餐 API Key 重新登录。在[火山引擎密钥管理](https://console.volcengine.com/user/security)获取 **Access Key ID 和 Secret Access Key（AK/SK）**，按提示依次填写。企业版查额度还需 **Seat ID**，只查模型列表可留空。

输入 `/usage` 查看方舟返回的 5 小时、7 天和月额度及重置时间。查询失败或缺少凭据不会阻止模型调用，也不代表额度为零。建议只授予所需的只读权限，详见[模型列表、查询权限与额度口径](docs/usage.md)。

### 存储与退出登录

API Key 由 OMP 登录系统管理。AK/SK 和 Seat ID 通过 `Bun.secrets` 保存在本机系统凭据库，按 OMP 配置、套餐和 API Key 摘要隔离。凭据库不可用时不会回退到明文文件，可解锁凭据库或跳过查询配置。

**`/logout` 不会删除查询凭据。** 如需彻底移除或更换套餐 Key：

1. 先运行 `/volcengine` → **清除模型与用量查询凭据** → 选择套餐 → 输入原套餐 API Key。这会清除对应查询凭据和用量缓存，保留登录及模型目录。
2. 再运行 `/logout` 退出对应提供商。

重新登录时跳过 Access Key ID 会保留原绑定；填写新 AK/SK 时留空企业 Seat ID 会移除旧席位。
