# AGENTS.md

## Project shape
- OpenCode V2 plugin for managing custom providers/models from the TUI.
- `src/index.ts` — server plugin (`Plugin.define` id `opencode-custom-providers`): persistence, integration/credential wiring, provider registration, RPC handlers.
- `src/tui.ts` — TUI plugin (id `opencode-custom-providers.tui`) registering the `/providers` command and dialogs; calls the server via `context.client.rpc(ProviderManager)`.
- `src/rpc.ts` — shared types (`ProviderDefinition`, `ModelDefinition`, etc.) and RPC schema; change schema/types here when adding RPC fields.
- `src/model.ts` — shared model/provider validation used by server, TUI, and discovery.
- `src/discovery.ts` — gateway discovery + `models.dev` catalog enrichment shared by the server RPC and `scripts/test-model-discovery.ts`.
- `package.json` exports TS sources directly (`"."`, `"./tui"`, `"./rpc"`). There is no build step; published files are `src/` as-is.

## Commands
- `pnpm typecheck` is the only automated check (`tsc --noEmit`); there is no test suite or CI.
- `pnpm test:models [--formatted]` is an interactive network test requiring `zenity` on a Linux desktop; it asks for URL/key/format and never saves the key.
- Imports mix `.js` and `.ts` extensions (`src/index.ts` imports `./discovery.ts`, most others use `.js`). This is intentional under `allowImportingTsExtensions` + `NodeNext`; don't "normalize" them.
- TSX uses a custom OpenCode TUI renderer with hand-written intrinsic types in `src/jsx.d.ts` (`text`, `box`, `scrollbox`, `textarea`). Extend that file when using a new intrinsic.

## Data and lifecycle constraints
- Provider definitions persist under storage key `providers`; models are keyed by the `provider-id/model-id` reference ID.
- API keys are never stored in provider config or plugin storage. Server writes them via `ctx.integration.connect.key`; RPC `keyHint` reads a masked hint. Editing with an empty key field must preserve the existing saved key.
- Default credential integration ID is `opencode-custom-provider:<provider.id>` unless `integrationID` is explicitly set. Startup removes integrations with that prefix that no longer match a saved provider.
- After storage/config mutations call `ctx.integration.reload()` and/or `ctx.provider.reload()` as the existing RPC handlers do; added integrations are tracked in `addedIntegrations` and disposed on update/remove.
- Stored provider documents are re-validated on load (`normalizeProvider`/`validProvider`); invalid entries are dropped rather than crashing.

## Discovery gotchas
- Formats: `openai` and `openrouter` hit `<baseURL>/models` (with pagination); `litellm` hits `/v1/model/info` and falls back to `<base>/models` on non-transient failures.
- OpenRouter-format responses lacking all OpenRouter metadata fields warn and re-parse as OpenAI-compatible.
- Enrichment fetches `https://models.dev/catalog.json?type=all`; catalog failure only adds a warning. Non-chat catalog `type` values cause the model to be dropped.
- Enrichment strategy is per-source, not global: `full` (OpenAI, LiteLLM listed fallback, sparse OpenRouter entries) fills limits/capabilities/variants; `fields` (LiteLLM model info) fills missing limit/capability fields without catalog variants; `identity` (rich OpenRouter entries) only fills name/family/type/temperature and filters non-chat models.
- Gateway-reported limits are authoritative: when any limit field is reported, do not fill remaining limit fields from the catalog. Do not borrow catalog variants when the gateway already described reasoning behavior.
- Canonical-only matches enrich only from the same-named lab provider via `canonical_model_id`; never borrow provider-specific metadata from other providers.
- Missing cache prices are intentionally filled with the input price (not zero) in both discovery and `normalizeCost`, because the runtime requires numeric cache costs. Keep this conservative fallback.

## TUI quirks
- `context.ui.dialog.select` is cast to a local `FlexibleSelect` type because SDK typings are incomplete; keep option/action shapes aligned with `src/tui.ts`.
- Multi-select models uses a loop that calls `dialog.clear()` and reopens the select; submit state is exposed via `registerSubmit` so the modal keymap layer's return binding works. Update both layers together if changing submission behavior.
