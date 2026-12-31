# opencode-custom-providers

[English](README.md) | **简体中文**

一个用于 OpenCode V2 的插件，可在 TUI 中添加和维护自定义模型 provider。它将 provider 配置、模型定义、API 兼容协议选择和模型发现整合到同一界面，并将配置的模型注册到 OpenCode。

## 功能

- 通过 `/providers` 界面新建、查看、编辑和删除自定义 provider。
- 提供 OpenAI Chat Completions、OpenAI Responses 和 Anthropic Messages 协议选项，并支持自定义 runtime package。
- 支持手动定义模型，或从 OpenAI-compatible `GET <baseURL>/models` 端点发现模型。
- 支持配置模型显示名、上游 ID、上下文与输出限制、工具调用能力、输入模态、费用、请求 headers/body 和 runtime settings。
- 保存后立即注册 provider 和模型，模型引用格式为 `provider-id/model-id`。

## 凭据处理

API key 通过 OpenCode integration credential store 保存，不写入本项目的插件 storage 或配置。key 用于模型发现和后续 provider 请求；编辑时 API key 留空即可保留已保存的 key。界面仅显示掩码提示，不显示完整 key。

Provider 定义、模型元数据、API base URL 和协议 package 选择保存在插件 storage 中，不包含 API key。

## 实现结构

项目由 OpenCode 服务端插件和 TUI 插件组成。服务端负责保存 provider 定义、注册 integration 和 provider、发现模型，并提供 provider 管理 RPC；TUI 负责交互界面并调用 RPC。

- `src/index.ts` — provider 注册、凭据 integration、持久化和服务端 RPC 处理。
- `src/discovery.ts` — 插件与测试脚本共用的网关发现 URL 构造、请求、分页和模型格式转换逻辑。
- `src/rpc.ts` — provider/model 类型与 RPC schema。
- `src/tui.ts` — TUI 命令和管理界面。

本插件面向 OpenCode V2。管理界面运行于 TUI，不会向浏览器版 Web UI 添加页面。

## 开发

```sh
pnpm install
pnpm typecheck
```

在安装了 `zenity` 的 Linux 桌面环境中，`pnpm test:models` 可交互测试模型端点。脚本会询问 base URL、API key 和发现格式（`openai`、`sub2api`、`openrouter`、`litellm`），使用与插件相同的发现路径和解析逻辑，将 HTTP 状态输出到错误流，并以格式化 JSON 输出原始响应；传入 `--formatted` 时改为输出经 discovery 格式转换后的模型；不会保存 key。
