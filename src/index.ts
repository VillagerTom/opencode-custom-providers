import { Integration, Model, Plugin, Provider } from "@opencode/plugin"
import { ProviderManager, type ProviderDefinition } from "./rpc.js"

const STORAGE_KEY = "providers"
const INTEGRATION_PREFIX = "opencode-custom-provider:"

function integrationID(providerID: string): string {
  return `${INTEGRATION_PREFIX}${providerID}`
}

function registerIntegration(
  integrations: Parameters<Parameters<typeof Plugin.define>[0]["setup"]>[0]["integration"],
  config: ProviderDefinition,
) {
  return integrations.transform((editor) => {
    const id = config.integrationID ?? integrationID(config.id)
    editor.update(id, (integration) => {
      integration.name = config.name?.trim() || config.id
    })
    editor.method.update({
      integrationID: id,
      method: { type: "key", label: "API key" },
    })
  })
}

function validProvider(value: unknown): value is ProviderDefinition {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const provider = value as Record<string, unknown>
  if (typeof provider.id !== "string" || !/^[a-z0-9][a-z0-9_-]*$/i.test(provider.id)) return false
  if (provider.name !== undefined && typeof provider.name !== "string") return false
  if (typeof provider.baseURL !== "string" || !/^https?:\/\//i.test(provider.baseURL)) return false
  if (provider.integrationID !== undefined && (
    typeof provider.integrationID !== "string"
    || !/^[a-z0-9][a-z0-9:_-]*$/i.test(provider.integrationID)
  )) return false
  if (provider.models === undefined || typeof provider.models !== "object" || provider.models === null || Array.isArray(provider.models)) return false
  const models = provider.models as Record<string, unknown>
  if (Object.keys(models).length === 0) return false
  return Object.entries(models).every(([id, model]) => {
    if (!id || typeof model !== "object" || model === null || Array.isArray(model)) return false
    const entry = model as Record<string, unknown>
    return ["context", "output"].every((key) => entry[key] === undefined || (typeof entry[key] === "number" && entry[key] > 0))
  })
}

function providerInfo(config: ProviderDefinition) {
  const providerID = Provider.ID.make(config.id)
  const info = {
    ...Provider.Info.empty(providerID),
    integrationID: Integration.ID.make(config.integrationID ?? integrationID(config.id)),
    name: config.name?.trim() || config.id,
    activation: "enabled" as const,
    package: config.package ?? "@opencode/ai/providers/openai-compatible",
    headers: config.headers ?? {},
    body: config.body ?? {},
    settings: {
      baseURL: config.baseURL,
      ...(config.settings ?? {}),
    },
  }
  const models = Object.entries(config.models).map(([id, modelConfig]) => {
    const defaults = Model.Info.default(providerID, Model.ID.make(id))
    const model = {
      ...defaults,
      name: modelConfig.name ?? id,
      modelID: modelConfig.modelID ?? id,
      limit: {
        ...defaults.limit,
        ...(modelConfig.context !== undefined ? { context: modelConfig.context } : {}),
        ...(modelConfig.output !== undefined ? { output: modelConfig.output } : {}),
      },
      capabilities: {
        ...defaults.capabilities,
        ...(modelConfig.tools !== undefined ? { tools: modelConfig.tools } : {}),
        ...(modelConfig.input ? {
          input: Object.entries(modelConfig.input)
            .filter(([, enabled]) => enabled)
            .map(([modality]) => modality),
        } : {}),
      },
      ...(modelConfig.cost ? {
        cost: [{
          input: modelConfig.cost.input ?? 0,
          output: modelConfig.cost.output ?? 0,
          cache: {
            read: modelConfig.cost.cacheRead ?? 0,
            write: modelConfig.cost.cacheWrite ?? 0,
          },
        }],
      } : {}),
      ...(modelConfig.headers ? { headers: modelConfig.headers } : {}),
      ...(modelConfig.body ? { body: modelConfig.body } : {}),
      ...(modelConfig.settings ? { settings: modelConfig.settings } : {}),
    } as unknown as Model.Info
    return model
  })
  return { info, models }
}

function readSaved(value: unknown): ProviderDefinition[] {
  if (!Array.isArray(value)) return []
  return value.filter(validProvider)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function tokenLimit(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

async function discoverModels(baseURL: string, apiKey?: string) {
  try {
    const url = new URL(baseURL)
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Endpoint must use HTTP or HTTPS")
    const basePath = url.pathname.replace(/\/+$/, "")
    url.pathname = basePath.endsWith("/models") ? basePath : `${basePath}/models`
    const response = await fetch(url, {
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) throw new Error(`GET ${url} returned HTTP ${response.status} ${response.statusText}`)

    const payload: unknown = await response.json()
    const entries = Array.isArray(payload) ? payload : isRecord(payload) && Array.isArray(payload.data) ? payload.data : undefined
    if (!entries) throw new Error("The endpoint response is not an OpenAI-compatible model list (expected a data array)")
    const models = entries.flatMap((entry) => {
      if (typeof entry === "string") return entry ? [{ id: entry, name: entry }] : []
      if (!isRecord(entry) || typeof entry.id !== "string" || !entry.id) return []
      const context = tokenLimit(entry.context_length ?? entry.context_window ?? entry.context)
      const output = tokenLimit(entry.max_output_tokens ?? entry.max_tokens ?? entry.output)
      return [{
        id: entry.id,
        name: typeof entry.name === "string" && entry.name.trim() ? entry.name : entry.id,
        ...(context ? { context } : {}),
        ...(output ? { output } : {}),
      }]
    })
    if (models.length === 0) throw new Error("The endpoint returned no usable model IDs")
    return models
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new Error("Model discovery timed out after 15 seconds")
    }
    if (error instanceof Error && error.name === "TypeError") {
      throw new Error(`Could not connect to model endpoint: ${error.message}`)
    }
    throw error
  }
}

export default Plugin.define({
  id: "opencode-custom-providers",
  async setup(ctx) {
    const storedProviders = await ctx.storage.get(STORAGE_KEY)
    let providers = readSaved(storedProviders)

    const integrationRegistration = await ctx.integration.transform((integrations) => {
      const activeIDs = new Set(providers.map((config) => config.integrationID ?? integrationID(config.id)))
      for (const existing of integrations.list()) {
        if (existing.id.startsWith(INTEGRATION_PREFIX) && !activeIDs.has(existing.id)) {
          integrations.remove(existing.id)
        }
      }
      for (const config of providers) {
        const id = config.integrationID ?? integrationID(config.id)
        integrations.update(id, (integration) => {
          integration.name = config.name?.trim() || config.id
        })
        integrations.method.update({
          integrationID: id,
          method: { type: "key", label: "API key" },
        })
      }
    })
    const addedIntegrations = new Map<string, Awaited<ReturnType<typeof registerIntegration>>>()

    await ctx.provider.transform((editor) => {
      for (const config of providers) editor.add(providerInfo(config))
    })

    async function savedKey(provider: ProviderDefinition) {
      const connection = await ctx.integration.connection.active(provider.integrationID ?? integrationID(provider.id))
      if (!connection) return undefined
      const credential = await ctx.integration.connection.resolve(connection)
      return credential?.type === "key" ? credential.key : undefined
    }

    const rpc = await ctx.rpc.register(ProviderManager, {
      list: async () => ({ providers }),
      add: async (input, rpcContext) => {
        input = input as ProviderDefinition
        if (!validProvider(input)) return rpcContext.error("invalid_provider", "Provider configuration is invalid", {})
        if (providers.some((provider) => provider.id === input.id)) {
          return rpcContext.error("duplicate_provider", `Provider ${input.id} already exists`, { id: input.id })
        }
        const normalized = {
          ...input,
          integrationID: input.integrationID ?? integrationID(input.id),
        }
        const next = [...providers, normalized]
        await ctx.storage.set(STORAGE_KEY, next as never)
        providers = next
        const registration = await registerIntegration(ctx.integration, normalized)
        addedIntegrations.set(normalized.id, registration)
        await ctx.provider.reload()
        return { provider: normalized }
      },
      update: async (input, rpcContext) => {
        const request = input as { id: string; provider: ProviderDefinition }
        const index = providers.findIndex((provider) => provider.id === request.id)
        if (index === -1) {
          return rpcContext.error("provider_not_found", `Provider ${request.id} does not exist`, { id: request.id })
        }
        if (!validProvider(request.provider)) {
          return rpcContext.error("invalid_provider", "Provider configuration is invalid", {})
        }
        if (request.provider.id !== request.id && providers.some((provider, providerIndex) => providerIndex !== index && provider.id === request.provider.id)) {
          return rpcContext.error("duplicate_provider", `Provider ${request.provider.id} already exists`, { id: request.provider.id })
        }
        const current = providers[index]
        const normalized = {
          ...request.provider,
          integrationID: current?.integrationID ?? request.provider.integrationID ?? integrationID(request.provider.id),
        }
        const next = providers.map((provider, providerIndex) => providerIndex === index ? normalized : provider)
        await ctx.storage.set(STORAGE_KEY, next as never)
        providers = next
        await addedIntegrations.get(request.id)?.dispose()
        addedIntegrations.delete(request.id)
        if (normalized.id !== request.id) addedIntegrations.delete(normalized.id)
        const registration = await registerIntegration(ctx.integration, normalized)
        addedIntegrations.set(normalized.id, registration)
        await ctx.integration.reload()
        await ctx.provider.reload()
        return { provider: normalized }
      },
      discover: async (input, rpcContext) => {
        const request = input as { baseURL: string; apiKey?: string; providerID?: string }
        try {
          let apiKey = request.apiKey
          if (!apiKey && request.providerID) {
            const provider = providers.find((item) => item.id === request.providerID)
            if (provider) apiKey = await savedKey(provider)
          }
          return { models: await discoverModels(request.baseURL, apiKey) }
        } catch (error) {
          return rpcContext.error("discovery_failed", String(error), { message: String(error) })
        }
      },
      keyHint: async (input, rpcContext) => {
        const { id } = input as { id: string }
        const provider = providers.find((item) => item.id === id)
        if (!provider) {
          return rpcContext.error("provider_not_found", `Provider ${id} does not exist`, { id })
        }
        try {
          const key = await savedKey(provider)
          return { placeholder: !key ? "sk-******" : key.length <= 7 ? "******" : `${key.slice(0, 7)}******` }
        } catch {
          return rpcContext.error("credential_unavailable", "Could not read API key hint.", {})
        }
      },
      connect: async (input, rpcContext) => {
        const request = input as { id: string; key: string }
        const provider = providers.find((item) => item.id === request.id)
        if (!provider) {
          return rpcContext.error("provider_not_found", `Provider ${request.id} does not exist`, { id: request.id })
        }
        try {
          await ctx.integration.connect.key({
            integrationID: provider.integrationID ?? integrationID(provider.id),
            key: request.key,
            label: provider.name?.trim() || provider.id,
          })
          return { id: request.id }
        } catch (error) {
          const message = (error instanceof Error && error.message ? error.message : String(error))
            .replaceAll(request.key, "[redacted]")
          return rpcContext.error("connect_failed", message, { message })
        }
      },
      remove: async (input, rpcContext) => {
        const { id } = input as { id: string }
        if (!providers.some((provider) => provider.id === id)) {
          return rpcContext.error("provider_not_found", `Provider ${id} does not exist`, { id })
        }
        const next = providers.filter((provider) => provider.id !== id)
        await ctx.storage.set(STORAGE_KEY, next as never)
        providers = next
        await addedIntegrations.get(id)?.dispose()
        addedIntegrations.delete(id)
        await ctx.integration.reload()
        await ctx.provider.reload()
        return { id }
      },
    })

    return async () => {
      await integrationRegistration.dispose()
      await rpc.dispose()
    }
  },
})
