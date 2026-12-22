# opencode-custom-providers

**English** | [简体中文](README.zh-CN.md)

An OpenCode V2 plugin for adding and maintaining custom model providers from the TUI. It brings provider configuration, model definitions, API compatibility selection, and model discovery together in one interface, then registers the resulting models with OpenCode.

## What it provides

- A `/providers` interface to create, inspect, edit, and remove custom providers.
- API protocol choices for OpenAI Chat Completions, OpenAI Responses, and Anthropic Messages, plus a custom runtime package option.
- Manual model definitions or discovery from an OpenAI-compatible `GET <baseURL>/models` endpoint.
- Model metadata for display names, upstream IDs, context and output limits, tool support, modalities, costs, headers, request bodies, and runtime settings.
- Immediate provider and model registration, using the `provider-id/model-id` model reference format.

## Credential handling

API keys are stored through OpenCode's integration credential store. They are not written to this project's plugin storage or configuration. The key is used for model discovery and subsequent provider requests; a saved key can be kept when editing by leaving the API key field empty. The editor shows a masked key hint rather than the full saved key.

Provider definitions, model metadata, API base URLs, and protocol package selections are stored in plugin storage. They do not contain the API key.

## Implementation

The project consists of an OpenCode server plugin and a TUI plugin. The server plugin persists provider definitions, registers integrations and providers, performs model discovery, and exposes provider-management RPC methods. The TUI plugin presents the management flows and calls those RPC methods.

- `src/index.ts` — provider registration, credential integration, persistence, and server-side RPC handlers.
- `src/rpc.ts` — provider and model types and RPC schema.
- `src/tui.ts` — TUI commands and management interface.

The plugin targets OpenCode V2. Its management UI is for the TUI; it does not add a page to the browser-based Web UI.

## Development

```sh
pnpm install
pnpm typecheck
```

`pnpm test:models` runs an interactive endpoint check on Linux desktops with `zenity`. It asks for a base URL and API key, requests the endpoint's `/models` route, and prints the HTTP status and model IDs. It does not save the key or print the response body.
