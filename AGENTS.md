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
- Formats: `openai` and `openrouter` hit `<baseURL>/models` (with pagination); `litellm` hits `/v1/model/info` and falls back to `<root>/v1/models` (normalizing a trailing `/v1`) on non-transient failures; `sub2api` hits `?format=codex`, then legacy `?client_version=0.158.0`, then falls back to standard OpenAI-compatible `/models`.
- OpenRouter-format responses lacking all OpenRouter metadata fields warn and re-parse as OpenAI-compatible.
- Enrichment fetches `https://models.dev/catalog.json?type=all`; catalog failure only adds a warning. Non-chat catalog `type` values cause the model to be dropped. `models.dev` is a low-confidence fallback and never overrides gateway values.
- TUI discovery is two-stage: `discover` returns candidate `{ model, openAICompatible }` records with only catalog `name` and non-chat filtering; after the user submits selected models, TUI calls `enrich` for newly selected candidates only. Existing stored models are not overwritten and deselected models are removed only after the `enrich` RPC succeeds (catalog misses and catalog unavailability are non-fatal and still return candidates).
- Enrichment rules are fixed across formats; the only catalog behavior exception is flagged by whether a model came from an effective OpenAI-compatible parse (including fallbacks from OpenRouter/LiteLLM listed/Sub2API), not by the user-selected format.
- Enrichment fills name/family/type, whole-group limits only when the gateway reported none, and baseline capabilities tools/input/output/reasoning.supported. Gateway-reported limits are authoritative: when any limit field is reported, do not fill remaining limit fields from the catalog.
- `temperature` never comes from the catalog: gateway boolean wins, otherwise it is normalized to `false`.
- Catalog reasoning effort/variants are used only for OpenAI-compatible models whose gateway did not report `reasoning.supported`; a warning is emitted. Other formats never borrow catalog variants, and catalog effort/budget/toggle are stripped to `supported` only for them.
- Catalog `freeform`, settings, and cost are never synthesized.
- Canonical-only matches enrich only from the same-named lab provider via `canonical_model_id`; never borrow provider-specific metadata from other providers.
- Missing cache prices are intentionally filled with the input price (not zero) in both discovery and `normalizeCost`, because the runtime requires numeric cache costs. Keep this conservative fallback.

## Versioning
When releasing a new version, follow these steps in order:
1. Update all relevant metadata fields: bump `version` in `package.json` (and any other metadata that carries the release version; do not touch `pnpm-lock.yaml` unless dependencies also change). Run `pnpm typecheck` and confirm it still passes.
2. Prepare the release commit with the exact title `chore: bump version to <version>`. Its body must summarize every change made since the previous version (derive the list from `git log <previous-version>..HEAD`; exclude the version bump commit itself). Group entries by features / fixes / docs. Each entry must describe one *independent* change meaningful on its own relative to the previous version: an entry that only makes sense as part of a larger change (e.g. a follow-up fix or refinement to the same feature) must be merged into that feature's entry; features with overlapping semantics that mirror each other (e.g. export and import) are one entry. Present the commit and body to the user and wait for explicit approval before committing — do not commit, tag, or push without that approval.
3. Once the user approves, create the release commit and then tag it with a lightweight tag pointing at that commit: `git tag v<version>` (no `-a` or `-s`, no annotation message). Verify the tag points at the release commit with `git tag --points-at HEAD`.

## TUI quirks
- `context.ui.dialog.select` is cast to a local `FlexibleSelect` type because SDK typings are incomplete; keep option/action shapes aligned with `src/tui.ts`.
- Multi-select models uses a loop that calls `dialog.clear()` and reopens the select; submit state is exposed via `registerSubmit` so the modal keymap layer's return binding works. Update both layers together if changing submission behavior.
