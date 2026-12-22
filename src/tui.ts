import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/plugin"
import { ProviderManager, type ModelDefinition, type ProviderDefinition } from "./rpc.js"
import { successCheckWithColor } from "./gutter.tsx"
import { promptMultiline } from "./multiline-editor-dialog.js"

type ListedModel = { id: string; name: string; context?: number; output?: number }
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
type ModelListAction = { type: "add" } | { type: "delete"; id: string }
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

function positiveInteger(value: string | undefined): number | undefined {
  if (!value?.trim()) return undefined
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}M`
  if (value >= 1_000) return `${Number((value / 1_000).toFixed(1))}k`
  return String(value)
}

function modelFooter(model: Pick<ModelDefinition, "context" | "output" | "tools">): string | undefined {
  const parts = [
    model.context ? `${formatTokens(model.context)} context` : undefined,
    model.output ? `${formatTokens(model.output)} output` : undefined,
    model.tools === false ? "no tools" : undefined,
  ].filter(Boolean)
  return parts.length ? parts.join(" · ") : undefined
}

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
      const idResult = await askField({
        title: "手动输入 · Model ID",
        description: "API model ID used in requests.",
        placeholder: "model-id",
      })
      if (idResult.cancelled) return
      const id = idResult.value
      if (!id) {
        context.ui.toast.show({ title: "Provider manager", message: "Model ID is required.", variant: "error" })
        return
      }
      if (models.has(id)) {
        context.ui.toast.show({ title: "Provider manager", message: `Model ${id} is already in the list.`, variant: "error" })
        return
      }

      const nameResult = await askField({
        title: "手动输入 · Display name",
        placeholder: id,
      })
      if (nameResult.cancelled) return
      const name = nameResult.value ?? id

      const contextResult = await askField({
        title: "手动输入 · Context limit",
        placeholder: "Leave empty to use runtime default",
      })
      if (contextResult.cancelled) return
      const contextLimit = positiveInteger(contextResult.value)
      if (contextResult.value !== undefined && !contextLimit) {
        context.ui.toast.show({ title: "Provider manager", message: "Token limits must be positive whole numbers.", variant: "error" })
        return
      }

      const outputResult = await askField({
        title: "手动输入 · Output limit",
        placeholder: "Leave empty to use runtime default",
      })
      if (outputResult.cancelled) return
      const outputLimit = positiveInteger(outputResult.value)
      if (outputResult.value !== undefined && !outputLimit) {
        context.ui.toast.show({ title: "Provider manager", message: "Token limits must be positive whole numbers.", variant: "error" })
        return
      }

      const tools = await select<boolean>({
        title: "手动输入 · Models support tool calling?",
        options: [
          { title: "Yes", value: true },
          { title: "No", value: false },
        ],
      })
      if (tools === undefined) return

      models.set(id, {
        name,
        ...(contextLimit !== undefined ? { context: contextLimit } : {}),
        ...(outputLimit !== undefined ? { output: outputLimit } : {}),
        tools,
      })
    }

    async function fetchModelsInto(
      models: Map<string, ModelDefinition>,
      options: { baseURL: string; apiKey: string; providerID?: string },
    ) {
      let availableModels: ListedModel[]
      try {
        const result = await manager.discover({
          baseURL: options.baseURL,
          ...(options.apiKey ? { apiKey: options.apiKey } : {}),
          ...(options.providerID ? { providerID: options.providerID } : {}),
        }) as unknown as { models: ListedModel[] }
        availableModels = result.models
      } catch (error) {
        context.ui.toast.show({ title: "Could not fetch models", message: errorMessage(error), variant: "error" })
        return
      }

      const selectedIDs = await selectModels(context, availableModels, [...models.keys()])
      if (selectedIDs === undefined) return
      const selected = new Set(selectedIDs)
      for (const model of availableModels) {
        if (selected.has(model.id)) {
          if (!models.has(model.id)) {
            models.set(model.id, {
              name: model.name,
              ...(model.context !== undefined ? { context: model.context } : {}),
              ...(model.output !== undefined ? { output: model.output } : {}),
            })
          }
        } else if (models.has(model.id)) {
          models.delete(model.id)
        }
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
          ],
        })

        const action = choice.action
        if (action?.type === "delete") {
          models.delete(action.id)
          continue
        }
        if (action?.type === "add") {
          const source = await select<"manual" | "fetch">({
            title: "添加模型",
            placeholder: "选择添加方式",
            options: [
              { title: "手动输入", value: "manual", description: "输入模型 ID、名称和参数" },
              { title: "获取模型", value: "fetch", description: `从 ${options.baseURL}/models 获取` },
            ],
          })
          if (source === "manual") await manualModel(models)
          if (source === "fetch") await fetchModelsInto(models, options)
          continue
        }
        if (typeof selected !== "string") return undefined
        if (models.size === 0) {
          context.ui.toast.show({ title: "Provider manager", message: "Add at least one model before submitting.", variant: "error" })
          continue
        }
        return Object.fromEntries(models)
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
  models: ListedModel[],
  initialSelected: readonly string[] = [],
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
    const result = await select<string>({
      title: `Select models · ${selected.size} selected`,
      placeholder: "Search available models",
      ...(focus ? { current: focus } : {}),
      options: models.map((model) => ({
        title: model.name,
        value: model.id,
        description: model.id,
        searchText: `${model.id} ${model.name}`,
        footer: modelFooter(model),
        ...(selected.has(model.id) ? { gutter: includedGutter } : {}),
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
          title: "Use selected",
          side: "right",
          selection: "none",
          onTrigger: () => {
            submitted = true
            context.ui.dialog.clear()
          },
        },
      ],
    })
    if (submitted || result !== undefined) return [...selected]
    if (toggled) continue
    if (result === undefined) return undefined
  }
}
