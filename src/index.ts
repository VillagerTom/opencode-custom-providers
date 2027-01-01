import { Integration, Model, Plugin, Provider } from "@opencode/plugin"
import { ProviderManager, type DiscoveryFormat, type ModelCost, type ProviderDefinition } from "./rpc.js"
import { modelDefinitionError, normalizeModelDefinitions } from "./model.js"
import { discoverModelCandidates, enrichDiscoveredModels, type DiscoveredCandidate } from "./discovery.ts"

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string")
}

function validProvider(value: unknown): value is ProviderDefinition {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const provider = value as Record<string, unknown>
  if (typeof provider.id !== "string" || !/^[a-z0-9][a-z0-9_-]*$/i.test(provider.id)) return false
  if (provider.name !== undefined && typeof provider.name !== "string") return false
  if (provider.package !== undefined && typeof provider.package !== "string") return false
  if (typeof provider.baseURL !== "string" || !/^https?:\/\//i.test(provider.baseURL)) return false
  if (provider.integrationID !== undefined && (
    typeof provider.integrationID !== "string"
    || !/^[a-z0-9][a-z0-9:_-]*$/i.test(provider.integrationID)
  )) return false
  if (provider.headers !== undefined && !isStringRecord(provider.headers)) return false
  if (provider.body !== undefined && !isRecord(provider.body)) return false
  if (provider.settings !== undefined && !isRecord(provider.settings)) return false
  if (!isRecord(provider.models)) return false
  const models = normalizeModelDefinitions(provider.models)
  if (!models) return false
  return Object.entries(provider.models).every(([, model]) => {
    const error = modelDefinitionError(model)
    return error === undefined
  })
}

function normalizeProvider(value: unknown): ProviderDefinition | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const provider = value as Record<string, unknown>
  if (!isRecord(provider.models)) return undefined
  const models = normalizeModelDefinitions(provider.models)
  if (!models) return undefined
  const { discovery: _discovery, ...rest } = provider
  const normalized = { ...rest, models }
  return validProvider(normalized) ? normalized : undefined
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
    const cost = normalizeCost(modelConfig.cost)
    const variants = modelConfig.variants?.map((variant) => ({
      id: variant.id,
      ...(variant.settings ? { settings: variant.settings } : {}),
      ...(variant.headers ? { headers: variant.headers } : {}),
      ...(variant.body ? { body: variant.body } : {}),
    }))
    const model = {
      ...defaults,
      name: modelConfig.name ?? id,
      modelID: modelConfig.modelID ?? id,
      ...(modelConfig.family ? { family: modelConfig.family } : {}),
      ...(modelConfig.package ? { package: modelConfig.package } : {}),
      ...(modelConfig.compatibility ? { compatibility: modelConfig.compatibility } : {}),
      limit: {
        ...defaults.limit,
        ...(modelConfig.limit?.context !== undefined ? { context: modelConfig.limit.context } : {}),
        ...(modelConfig.limit?.input !== undefined ? { input: modelConfig.limit.input } : {}),
        ...(modelConfig.limit?.output !== undefined ? { output: modelConfig.limit.output } : {}),
      },
      capabilities: {
        ...defaults.capabilities,
        ...(modelConfig.capabilities?.tools !== undefined ? { tools: modelConfig.capabilities.tools } : {}),
        ...(modelConfig.capabilities?.input !== undefined ? { input: modelConfig.capabilities.input } : {}),
        ...(modelConfig.capabilities?.output !== undefined ? { output: modelConfig.capabilities.output } : {}),
      },
      enabled: modelConfig.disabled ? false : defaults.enabled,
      ...(cost ? { cost } : {}),
      ...(variants ? { variants } : {}),
      ...(modelConfig.headers ? { headers: modelConfig.headers } : {}),
      ...(modelConfig.body ? { body: modelConfig.body } : {}),
      ...(modelConfig.settings ? { settings: modelConfig.settings } : {}),
    } as unknown as Model.Info
    return model
  })
  return { info, models }
}

function normalizeCost(cost: ModelCost | ModelCost[] | undefined) {
  if (!cost) return undefined
  const list = Array.isArray(cost) ? cost : [cost]
  return list.map((item) => ({
    input: item.input,
    output: item.output,
    ...(item.tier ? { tier: item.tier } : {}),
    // The runtime requires numeric cache prices. A missing cache price means "not reported",
    // not "free"; fall back to the input price to avoid understating cost (OpenCode discovery
    // adapters use the same conservative fallback).
    cache: {
      read: item.cache?.read ?? item.input ?? 0,
      write: item.cache?.write ?? item.input ?? 0,
    },
  }))
}

function readSaved(value: unknown): ProviderDefinition[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const provider = normalizeProvider(item)
    return provider ? [provider] : []
  })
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
        const normalizedInput = normalizeProvider(input)
        if (!normalizedInput) return rpcContext.error("invalid_provider", "Provider configuration is invalid", {})
        if (providers.some((provider) => provider.id === normalizedInput.id)) {
          return rpcContext.error("duplicate_provider", `Provider ${normalizedInput.id} already exists`, { id: normalizedInput.id })
        }
        const normalized = {
          ...normalizedInput,
          integrationID: normalizedInput.integrationID ?? integrationID(normalizedInput.id),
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
        const normalizedInput = normalizeProvider(request.provider)
        if (!normalizedInput) {
          return rpcContext.error("invalid_provider", "Provider configuration is invalid", {})
        }
        if (normalizedInput.id !== request.id && providers.some((provider, providerIndex) => providerIndex !== index && provider.id === normalizedInput.id)) {
          return rpcContext.error("duplicate_provider", `Provider ${normalizedInput.id} already exists`, { id: normalizedInput.id })
        }
        const current = providers[index]
        const normalized = {
          ...normalizedInput,
          integrationID: current?.integrationID ?? normalizedInput.integrationID ?? integrationID(normalizedInput.id),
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
        const request = input as { baseURL: string; apiKey?: string; providerID?: string; format?: DiscoveryFormat }
        try {
          const provider = request.providerID ? providers.find((item) => item.id === request.providerID) : undefined
          let apiKey = request.apiKey
          if (!apiKey && provider) apiKey = await savedKey(provider)
          const format: DiscoveryFormat = request.format ?? "openai"
          const result = await discoverModelCandidates(
            request.baseURL,
            apiKey,
            format,
            provider?.headers,
            undefined,
            request.providerID,
          )
          return { models: result.models, warnings: result.warnings }
        } catch (error) {
          return rpcContext.error("discovery_failed", String(error), { message: String(error) })
        }
      },
      enrich: async (input, rpcContext) => {
        const request = input as { models: DiscoveredCandidate[]; providerID?: string }
        try {
          const result = await enrichDiscoveredModels(request.models, request.providerID)
          return { models: result.models, warnings: result.warnings }
        } catch (error) {
          return rpcContext.error("enrichment_failed", String(error), { message: String(error) })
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
