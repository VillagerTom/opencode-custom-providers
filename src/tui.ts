import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/plugin"
import { ProviderManager, type DiscoveredModel, type DiscoveryFormat, type ModelDefinition, type ProviderDefinition } from "./rpc.js"
import { modelDefinitionError } from "./model.js"
import { blankGutter, successCheckWithColor } from "./gutter.tsx"
import { promptMultiline } from "./multiline-editor-dialog.js"

type SelectOption<Value> = {
  title: string
  value: Value
  description?: string
  searchText?: string
  footer?: string
  category?: string
  disabled?: boolean
  gutter?: () => unknown
  current?: boolean
}
type SelectAction<Value> =
  | { bind: string; title: string; side?: "left" | "right"; selection?: "required"; onTrigger: (value: Value) => void }
  | { bind: string; title: string; side?: "left" | "right"; selection: "none"; onTrigger: () => void }
type SelectOptions<Value> = {
  title: string
  description?: string
  placeholder?: string
  options: readonly SelectOption<Value>[]
  current?: Value
  search?: (query: string, options: readonly SelectOption<Value>[]) => readonly SelectOption<Value>[]
  actions?: readonly SelectAction<Value>[]
}
type FlexibleSelect = <Value>(options: SelectOptions<Value>) => Promise<Value | undefined>
type ListAction = { type: "add" } | { type: "delete"; id: string } | { type: "export"; id: string }
type ModelListAction = { type: "add" } | { type: "delete"; id: string } | { type: "submit" }
type DiscoveredCandidate = { model: DiscoveredModel; openAICompatible: boolean }
type PromptAnswer = { cancelled: true } | { cancelled: false; value: string | undefined }

const DEFAULT_PACKAGE = "@opencode/ai/providers/openai-compatible"
const RUNTIME_PACKAGES = [
  { title: "OpenAI Chat Completions", value: DEFAULT_PACKAGE, description: "OpenAI Chat Completions-compatible API" },
  { title: "OpenAI Responses", value: "@opencode/ai/providers/openai-compatible/responses", description: "OpenAI Responses-compatible API" },
  { title: "Anthropic Messages", value: "@opencode/ai/providers/anthropic-compatible", description: "Anthropic Messages-compatible API" },
] as const

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === "string") return error
  if (typeof error === "object" && error !== null) {
    const value = error as Record<string, unknown>
    if (typeof value.message === "string") return value.message
    if (typeof value.error === "string") return value.error
    if (typeof value.data === "object" && value.data !== null) {
      const data = value.data as Record<string, unknown>
      if (typeof data.message === "string") return data.message
    }
    try {
      return JSON.stringify(error)
    } catch {
      return "Unknown error"
    }
  }
  return String(error)
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}M`
  if (value >= 1_000) return `${Number((value / 1_000).toFixed(1))}k`
  return String(value)
}

function modelFooter(model: Pick<ModelDefinition, "limit" | "capabilities">): string | undefined {
  const parts = [
    model.limit?.context ? `${formatTokens(model.limit.context)} context` : undefined,
    model.limit?.output ? `${formatTokens(model.limit.output)} output` : undefined,
    model.capabilities?.tools === false ? "no tools" : undefined,
  ].filter(Boolean)
  return parts.length ? parts.join(" · ") : undefined
}

function isJSONObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parseManualModelsJSON(value: string): [string, ModelDefinition][] {
  const parsed: unknown = JSON.parse(value)
  if (!isJSONObject(parsed)) throw new Error("JSON must be an object mapping model IDs to model configs")
  const entries = Object.entries(parsed)
  if (entries.length === 0) throw new Error("Enter at least one model entry")
  return entries.map(([id, config]) => {
    if (!id) throw new Error("Model ID is required")
    if (id.includes("#")) throw new Error(`Model ID ${id} cannot contain "#"`)
    if (!isJSONObject(config)) throw new Error(`Model ${id} must be a JSON object`)
    const error = modelDefinitionError(config)
    if (error) throw new Error(`Model ${id}: ${error}`)
    return [id, config as ModelDefinition]
  })
}

function parseModelConfigJSON(value: string): ModelDefinition {
  const parsed: unknown = JSON.parse(value)
  if (!isJSONObject(parsed)) throw new Error("Model config must be a JSON object")
  const error = modelDefinitionError(parsed)
  if (error) throw new Error(error)
  return parsed as ModelDefinition
}

const MANUAL_MODEL_PLACEHOLDER = `{
  "model-id": {
    "name": "Model name",
    "limit": {
      "context": 128000,
      "output": 16000
    },
    "capabilities": {
      "tools": true,
      "input": ["text", "image"],
      "output": ["text"]
    }
  }
}`

function parseProviderJSON(value: string): ProviderDefinition {
  const parsed: unknown = JSON.parse(value)
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("JSON must be a single provider object")
  }
  return parsed as ProviderDefinition
}

function copyToClipboard(value: string): void {
  const runtime = globalThis as unknown as {
    Buffer?: { from(value: string, encoding: "utf8"): { toString(encoding: "base64"): string } }
    process?: { stdout?: { write(value: string): boolean } }
  }
  const encoded = runtime.Buffer?.from(value, "utf8").toString("base64")
  if (!encoded || !runtime.process?.stdout) throw new Error("Terminal clipboard access is unavailable")
  runtime.process.stdout.write(`\u001b]52;c;${encoded}\u0007`)
}

export default Plugin.define({
  id: "opencode-custom-providers.tui",
  setup(context) {
    const manager = context.client.rpc(ProviderManager)
    const select = context.ui.dialog.select as unknown as FlexibleSelect
    let finishSelection: (() => void) | undefined

    context.keymap.layer(() => ({
      mode: "modal",
      priority: 1,
      commands: [{
        bind: "return",
        title: "Submit",
        group: "Dialog",
        run: () => {
          if (!finishSelection) return false
          finishSelection()
        },
      }],
    }))

    async function askField(options: {
      title: string
      description?: string
      current?: string
      keep?: string
      placeholder?: string
      clearEmpty?: boolean
    }): Promise<PromptAnswer> {
      const description = [
        options.description,
        options.current !== undefined
          ? `Current: ${options.current}. ${options.clearEmpty ? "Leave empty to use the ID." : "Leave empty to keep it."}`
          : undefined,
      ].filter(Boolean).join(" ")
      const answer = await context.ui.dialog.prompt({
        title: options.title,
        ...(description ? { description } : {}),
        ...(options.current !== undefined
          ? { placeholder: options.current }
          : options.placeholder
            ? { placeholder: options.placeholder }
            : {}),
      })
      if (answer === undefined) return { cancelled: true }
      const trimmed = answer.trim()
      return { cancelled: false, value: trimmed || options.keep }
    }

    async function manualModel(models: Map<string, ModelDefinition>) {
      const input = await promptMultiline(context, {
        title: "Manual · Model JSON",
        description: "Enter model entries as JSON. Each key is the model ID used by OpenCode.",
        placeholder: MANUAL_MODEL_PLACEHOLDER,
        rows: 18,
      })
      if (input === undefined) return
      try {
        const entries = parseManualModelsJSON(input)
        for (const [id] of entries) {
          if (models.has(id)) throw new Error(`Model ${id} is already in the list.`)
        }
        for (const [id, config] of entries) models.set(id, config)
      } catch (error) {
        context.ui.toast.show({ title: "Invalid model JSON", message: errorMessage(error), variant: "error" })
      }
    }

    async function editModel(models: Map<string, ModelDefinition>, id: string) {
      const input = await promptMultiline(context, {
        title: `Edit model · ${id}`,
        description: "Edit the OpenCode model config JSON. The model ID is not changed.",
        value: JSON.stringify(models.get(id) ?? {}, null, 2),
        rows: 18,
      })
      if (input === undefined) return
      try {
        models.set(id, parseModelConfigJSON(input))
      } catch (error) {
        context.ui.toast.show({ title: "Invalid model JSON", message: errorMessage(error), variant: "error" })
      }
    }

    async function fetchModelsInto(
      models: Map<string, ModelDefinition>,
      options: { baseURL: string; apiKey: string; providerID?: string },
    ) {
      const format = await select<DiscoveryFormat>({
        title: "Discover · Format",
        placeholder: "Choose the gateway model list format",
        options: [
          { title: "OpenAI-compatible", value: "openai", description: `${options.baseURL}/models` },
          { title: "Sub2API", value: "sub2api", description: "Sub2API Codex model catalog metadata" },
          { title: "OpenRouter", value: "openrouter", description: "OpenRouter model list metadata" },
          { title: "LiteLLM", value: "litellm", description: "LiteLLM /v1/model/info metadata" },
        ],
      })
      if (format === undefined) return

      let candidates: DiscoveredCandidate[]
      try {
        const result = await manager.discover({
          baseURL: options.baseURL,
          ...(options.apiKey ? { apiKey: options.apiKey } : {}),
          ...(options.providerID ? { providerID: options.providerID } : {}),
          format,
        }) as unknown as { models: DiscoveredCandidate[]; warnings?: string[] }
        candidates = result.models
        if (result.warnings?.length) {
          context.ui.toast.show({
            title: "Discovery warning",
            message: result.warnings.join("\n"),
            variant: "warning",
          })
        }
      } catch (error) {
        context.ui.toast.show({ title: "Could not fetch models", message: errorMessage(error), variant: "error" })
        return
      }

      const availableModels = candidates.map(({ model }) => model)
      const selectedIDs = await selectModels(context, availableModels, [...models.keys()], (submit) => {
        finishSelection = submit
      })
      if (selectedIDs === undefined) return
      const selected = new Set(selectedIDs)
      const additions = candidates.filter(({ model }) => selected.has(model.id) && !models.has(model.id))
      let enrichedModels: DiscoveredModel[] = []
      if (additions.length > 0) {
        try {
          const result = await manager.enrich({
            models: additions,
            ...(options.providerID ? { providerID: options.providerID } : {}),
          }) as unknown as { models: DiscoveredModel[]; warnings?: string[] }
          enrichedModels = result.models
          if (result.warnings?.length) {
            context.ui.toast.show({
              title: "Model enrichment warning",
              message: result.warnings.join("\n"),
              variant: "warning",
            })
          }
        } catch (error) {
          context.ui.toast.show({ title: "Could not enrich models", message: errorMessage(error), variant: "error" })
          return
        }
      }
      for (const model of enrichedModels) {
        const { id, ...definition } = model
        models.set(id, definition)
      }
      for (const model of availableModels) {
        if (!selected.has(model.id) && models.has(model.id)) models.delete(model.id)
      }
    }

    async function manageModels(
      initial: Record<string, ModelDefinition>,
      options: { baseURL: string; apiKey: string; providerID?: string },
    ): Promise<Record<string, ModelDefinition> | undefined> {
      const models = new Map(Object.entries(initial).map(([id, model]) => [id, { ...model }]))
      while (true) {
        const choice: { action?: ModelListAction } = {}
        const selected = await select<string>({
          title: models.size === 0 ? "Custom models · Alt+A to add" : "Custom models",
          description: "Enter: edit · Alt+A: add · Ctrl+D: delete · Ctrl+Enter: submit",
          placeholder: "Search models",
          options: [...models.entries()].map(([id, model]) => ({
            title: model.name ?? id,
            value: id,
            description: [
              id,
              model.modelID && model.modelID !== id ? `API ID: ${model.modelID}` : undefined,
            ].filter(Boolean).join(" · "),
            searchText: `${id} ${model.modelID ?? id} ${model.name ?? ""}`,
            footer: modelFooter(model),
          })),
          actions: [
            {
              bind: "alt+a",
              title: "Add",
              side: "right",
              selection: "none",
              onTrigger: () => {
                choice.action = { type: "add" }
                context.ui.dialog.clear()
              },
            },
            {
              bind: "ctrl+d",
              title: "Delete",
              onTrigger: (id) => {
                choice.action = { type: "delete", id }
                context.ui.dialog.clear()
              },
            },
            {
              bind: "ctrl+return",
              title: "Submit",
              side: "right",
              selection: "none",
              onTrigger: () => {
                choice.action = { type: "submit" }
                context.ui.dialog.clear()
              },
            },
          ],
        })

        const action = choice.action
        if (action?.type === "delete") {
          models.delete(action.id)
          continue
        }
        if (action?.type === "add") {
          const source = await select<"manual" | "discover">({
            title: "Add models",
            placeholder: "Choose how to add models",
            options: [
              { title: "Discover", value: "discover", description: `Fetch models from ${options.baseURL}` },
              { title: "Manual", value: "manual", description: "Enter the model fields as JSON" },
            ],
          })
          if (source === "manual") await manualModel(models)
          if (source === "discover") await fetchModelsInto(models, options)
          continue
        }
        if (action?.type === "submit") {
          if (models.size === 0) {
            context.ui.toast.show({ title: "Provider manager", message: "Add at least one model before submitting.", variant: "error" })
            continue
          }
          return Object.fromEntries(models)
        }
        if (typeof selected !== "string") return undefined
        await editModel(models, selected)
      }
    }

    async function configureProvider(existing?: ProviderDefinition) {
      const verb = existing ? "Edit" : "Add"

      const idResult = await askField({
        title: `${verb} provider · ID`,
        description: "Lowercase letters, numbers, hyphens, or underscores.",
        current: existing?.id,
        keep: existing?.id,
      })
      if (idResult.cancelled) return
      const id = idResult.value
      if (!id) {
        context.ui.toast.show({ title: "Provider manager", message: "Provider ID is required.", variant: "error" })
        return
      }

      const nameResult = await askField({
        title: `${verb} provider · Display name`,
        description: "Optional. Leave empty to use the provider ID.",
        current: existing?.name,
        keep: existing?.name,
        placeholder: id,
        clearEmpty: true,
      })
      if (nameResult.cancelled) return
      const name = nameResult.value

      const baseURLResult = await askField({
        title: `${verb} provider · API base URL`,
        description: "OpenAI-compatible API root, usually ending in /v1.",
        current: existing?.baseURL,
        keep: existing?.baseURL,
        placeholder: "https://api.example.com/v1",
      })
      if (baseURLResult.cancelled) return
      const baseURL = baseURLResult.value
      if (!baseURL || !/^https?:\/\//i.test(baseURL)) {
        context.ui.toast.show({ title: "Provider manager", message: "Enter a valid HTTP or HTTPS API base URL.", variant: "error" })
        return
      }

      let keyPlaceholder = "sk-******"
      if (existing) {
        try {
          const hint = await manager.keyHint({ id: existing.id }) as unknown as { placeholder: string }
          keyPlaceholder = hint.placeholder
        } catch {
          context.ui.toast.show({ title: "Provider manager", message: "Could not read API key hint.", variant: "error" })
          return
        }
      }
      const keyAnswer = await context.ui.dialog.prompt({
        title: `${verb} provider · API key`,
        description: existing
          ? "Current key is stored in OpenCode credentials. Leave empty to keep it."
          : "Optional. It is saved in OpenCode credentials, not in this project.",
        placeholder: keyPlaceholder,
      })
      if (keyAnswer === undefined) return
      const apiKey = keyAnswer.trim()

      const currentPackage = existing?.package ?? DEFAULT_PACKAGE
      const isCustomPackage = !RUNTIME_PACKAGES.some((item) => item.value === currentPackage)
      const customValue = "__custom_package__"
      const packageChoice = await select<string>({
        title: `${verb} provider · API protocol`,
        placeholder: "Search API protocols",
        current: isCustomPackage ? customValue : currentPackage,
        options: [
          ...RUNTIME_PACKAGES.map((item) => ({
            ...item,
            ...(currentPackage === item.value ? { gutter: () => successCheckWithColor(context.theme.text.feedback.success.base) } : {}),
          })),
          {
            title: `Custom${isCustomPackage ? ` · ${currentPackage}` : ""}`,
            value: customValue,
            description: "Enter a custom OpenCode AI provider package path",
            ...(isCustomPackage ? { gutter: () => successCheckWithColor(context.theme.text.feedback.success.base) } : {}),
          },
        ],
      })
      if (packageChoice === undefined) return
      let packageName: string
      if (packageChoice === customValue) {
        const customResult = await context.ui.dialog.prompt({
          title: "Custom protocol",
          description: "Enter a runtime provider package to handle your provider's API protocol.\nSee https://opencode.ai/docs/providers/#packages",
          ...(isCustomPackage ? { value: currentPackage } : {}),
          placeholder: "@opencode/ai/providers/example",
        })
        if (customResult === undefined) return
        packageName = customResult.trim() || (isCustomPackage ? currentPackage : "")
        if (!packageName) {
          context.ui.toast.show({ title: "Provider manager", message: "Custom package is required.", variant: "error" })
          return
        }
      } else {
        packageName = packageChoice
      }

      const models = await manageModels(existing?.models ?? {}, {
        baseURL,
        apiKey,
        ...(existing ? { providerID: existing.id } : {}),
      })
      if (!models) return
      const modelIDs = Object.keys(models)
      const provider: ProviderDefinition = {
        ...(existing ?? {}),
        id,
        ...(name ? { name } : {}),
        baseURL,
        ...(packageName ? { package: packageName } : {}),
        models,
      }

      try {
        if (existing) {
          const result = await manager.update({ id: existing.id, provider }) as unknown as { provider?: ProviderDefinition }
          const saved = result.provider ?? provider
          try {
            if (apiKey) await manager.connect({ id: saved.id, key: apiKey })
          } catch (error) {
            await manager.update({ id: saved.id, provider: existing }).catch(() => undefined)
            throw error
          }
          context.ui.toast.show({ title: "Provider updated", message: `${saved.id}/${modelIDs.join(", ")}`, variant: "success" })
        } else {
          const result = await manager.add(provider) as unknown as { provider?: ProviderDefinition }
          const saved = result.provider ?? provider
          try {
            if (apiKey) await manager.connect({ id: saved.id, key: apiKey })
          } catch (error) {
            await manager.remove({ id: saved.id }).catch(() => undefined)
            throw error
          }
          context.ui.toast.show({ title: "Provider added", message: `${saved.id}/${modelIDs.join(", ")}`, variant: "success" })
        }
      } catch (error) {
        context.ui.toast.show({
          title: existing ? "Could not update provider" : "Could not add provider",
          message: errorMessage(error),
          variant: "error",
        })
      }
    }

    async function removeProvider(provider: ProviderDefinition) {
      const confirmed = await context.ui.dialog.confirm({
        title: `Remove ${provider.name?.trim() || provider.id}?`,
        message: "Its models will be removed from OpenCode immediately.",
        label: { confirm: "Remove", cancel: "Keep" },
      })
      if (!confirmed) return
      try {
        await manager.remove({ id: provider.id })
        context.ui.toast.show({ title: "Provider removed", message: provider.id, variant: "success" })
      } catch (error) {
        context.ui.toast.show({ title: "Could not remove provider", message: errorMessage(error), variant: "error" })
      }
    }

    async function importProvider() {
      const input = await promptMultiline(context, {
        title: "Import provider",
        description: "Paste one provider JSON object.",
        placeholder: "Paste provider JSON here…",
      })
      if (input === undefined) return
      try {
        const provider = parseProviderJSON(input)
        const result = await manager.add(provider) as unknown as { provider?: ProviderDefinition }
        const saved = result.provider ?? provider
        context.ui.toast.show({ title: "Provider imported", message: saved.name?.trim() || saved.id, variant: "success" })
      } catch (error) {
        context.ui.toast.show({ title: "Could not import provider", message: errorMessage(error), variant: "error" })
      }
    }

    function exportProvider(provider: ProviderDefinition) {
      try {
        copyToClipboard(JSON.stringify(provider, null, 2))
        context.ui.toast.show({ title: "Provider exported", message: `${provider.name?.trim() || provider.id} copied as JSON`, variant: "success" })
      } catch (error) {
        context.ui.toast.show({ title: "Could not export provider", message: errorMessage(error), variant: "error" })
      }
    }

    async function manageProviders() {
      while (true) {
        let providers: ProviderDefinition[]
        try {
          let result: { providers: ProviderDefinition[] } | undefined
          let lastError: unknown
          for (const delay of [0, 150, 350, 700]) {
            if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
            try {
              result = await manager.list({}) as unknown as { providers: ProviderDefinition[] }
              break
            } catch (error) {
              lastError = error
            }
          }
          if (!result) throw lastError
          providers = result.providers
        } catch (error) {
          context.ui.toast.show({ title: "Provider manager", message: errorMessage(error), variant: "error" })
          return
        }

        const choice: { action?: ListAction } = {}
        const selected = await select<string>({
          title: providers.length === 0 ? "Custom providers · Alt+A to add" : "Custom providers",
          description: "Enter: edit · Alt+A: add · Alt+E: export · Ctrl+D: delete",
          placeholder: "Search providers",
          options: providers.map((provider) => ({
            title: provider.name?.trim() || provider.id,
            value: provider.id,
            description: `${provider.id} · ${Object.keys(provider.models).length} models · ${provider.baseURL}`,
            searchText: `${provider.id} ${provider.baseURL}`,
          })),
          actions: [
            {
              bind: "alt+a",
              title: "Add",
              side: "right",
              selection: "none",
              onTrigger: () => {
                choice.action = { type: "add" }
                context.ui.dialog.clear()
              },
            },
            {
              bind: "ctrl+d",
              title: "Delete",
              onTrigger: (id) => {
                choice.action = { type: "delete", id }
                context.ui.dialog.clear()
              },
            },
            {
              bind: "alt+e",
              title: "Export",
              side: "left",
              onTrigger: (id) => {
                choice.action = { type: "export", id }
                context.ui.dialog.clear()
              },
            },
          ],
        })

        const action = choice.action
        if (action?.type === "add") {
          const source = await select<"manual" | "import">({
            title: "Add provider",
            placeholder: "Choose an import method",
            options: [
              { title: "Manual", value: "manual", description: "Configure a provider step by step" },
              { title: "Import from JSON", value: "import", description: "Paste a provider JSON object exported by this plugin" },
            ],
          })
          if (source === "manual") await configureProvider()
          if (source === "import") await importProvider()
          continue
        }
        if (action?.type === "delete") {
          const provider = providers.find((item) => item.id === action.id)
          if (provider) await removeProvider(provider)
          continue
        }
        if (action?.type === "export") {
          const provider = providers.find((item) => item.id === action.id)
          if (provider) exportProvider(provider)
          continue
        }
        if (typeof selected !== "string") return
        const provider = providers.find((item) => item.id === selected)
        if (provider) await configureProvider(provider)
      }
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [{
        id: "opencode-custom-providers.manage",
        title: "Manage custom providers",
        group: "Providers",
        palette: true,
        slash: { name: "providers" },
        run: manageProviders,
      }],
    }))
  },
})

async function selectModels(
  context: Context,
  models: DiscoveredModel[],
  initialSelected: readonly string[] = [],
  registerSubmit?: (submit: (() => void) | undefined) => void,
): Promise<string[] | undefined> {
  const select = context.ui.dialog.select as unknown as FlexibleSelect
  const includedGutter = () => successCheckWithColor(context.theme.text.feedback.success.base)
  const selected = new Set(initialSelected.filter((id) => models.some((model) => model.id === id)))
  let focus: string | undefined
  const toggle = (id: string | undefined) => {
    if (!id) return
    if (selected.has(id)) selected.delete(id)
    else selected.add(id)
    focus = id
  }
  while (true) {
    let submitted = false
    let toggled = false
    const submit = () => {
      submitted = true
      context.ui.dialog.clear()
    }
    registerSubmit?.(submit)
    let result: string | undefined
    try {
      result = await select<string>({
        title: `Select models · ${selected.size} selected`,
        placeholder: "Search available models",
        ...(focus ? { current: focus } : {}),
        options: models.map((model) => ({
          title: model.name ?? model.id,
          value: model.id,
          description: [
            model.id,
            model.modelID && model.modelID !== model.id ? `API ID: ${model.modelID}` : undefined,
          ].filter(Boolean).join(" · "),
          searchText: `${model.id} ${model.modelID ?? model.id} ${model.name ?? ""}`,
          footer: modelFooter(model),
          gutter: selected.has(model.id) ? includedGutter : blankGutter,
        })),
        actions: [
          {
            bind: "space",
            title: "Toggle",
            onTrigger: (id) => {
              toggle(id)
              toggled = true
              context.ui.dialog.clear()
            },
          },
          {
            bind: "return",
            title: "Submit",
            side: "right",
            selection: "none",
            onTrigger: submit,
          },
        ],
      })
    } finally {
      registerSubmit?.(undefined)
    }
    if (submitted) return [...selected]
    if (result !== undefined) {
      toggle(result)
      continue
    }
    if (toggled) continue
    return undefined
  }
}
