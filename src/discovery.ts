import type { DiscoveredModel, DiscoveryFormat, ModelCapabilities, ModelCost, ModelLimit, ModelVariant } from "./rpc.js"

type RecordValue = Record<string, unknown>

function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function tokenLimit(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  return undefined
}

function costPerMillion(value: unknown): number | undefined {
  const parsed = numberValue(value)
  return parsed === undefined ? undefined : parsed * 1_000_000
}

function effortList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((item): item is string => typeof item === "string" && item.length > 0)
}

function variantList(efforts: string[] | undefined): ModelVariant[] | undefined {
  if (efforts === undefined) return undefined
  return [...new Set(efforts)].map((effort) => ({
    id: effort,
    settings: { reasoningEffort: effort },
  }))
}

function intersectEfforts(efforts: string[][]): string[] | undefined {
  if (efforts.length === 0 || efforts.some((values) => values.length === 0)) return undefined
  const common = new Set(efforts[0])
  for (const values of efforts.slice(1)) {
    const allowed = new Set(values)
    for (const value of common) if (!allowed.has(value)) common.delete(value)
  }
  return efforts[0].filter((value) => common.has(value))
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length > 0) : []
}

function limitFrom(context: number | undefined, output: number | undefined): ModelLimit | undefined {
  if (context === undefined && output === undefined) return undefined
  return {
    ...(context !== undefined ? { context } : {}),
    ...(output !== undefined ? { output } : {}),
  }
}

function costFrom(input: number | undefined, output: number | undefined, read?: number, write?: number): ModelCost | undefined {
  if (input === undefined && output === undefined) return undefined
  return {
    input: input ?? 0,
    output: output ?? 0,
    ...(read !== undefined || write !== undefined
      ? { cache: { ...(read !== undefined ? { read } : {}), ...(write !== undefined ? { write } : {}) } }
      : {}),
  }
}

function openRouterModel(entry: RecordValue): DiscoveredModel | undefined {
  if (typeof entry.id !== "string" || !entry.id) return undefined
  const topProvider = isRecord(entry.top_provider) ? entry.top_provider : {}
  const architecture = isRecord(entry.architecture) ? entry.architecture : {}
  const pricing = isRecord(entry.pricing) ? entry.pricing : {}
  const reasoning = isRecord(entry.reasoning) ? entry.reasoning : {}
  const supported = stringArray(entry.supported_parameters)
  const inputModalities = stringArray(architecture.input_modalities)
  const outputModalities = stringArray(architecture.output_modalities)
  const capabilities: ModelCapabilities = {}
  if (inputModalities.length > 0) capabilities.input = inputModalities
  if (outputModalities.length > 0) capabilities.output = outputModalities
  if (supported.length > 0) capabilities.tools = supported.includes("tools") || supported.includes("tool_choice")
  const limit = limitFrom(
    tokenLimit(entry.context_length ?? topProvider.context_length),
    tokenLimit(topProvider.max_completion_tokens),
  )
  const cost = costFrom(
    costPerMillion(pricing.prompt),
    costPerMillion(pricing.completion),
    costPerMillion(pricing.input_cache_read),
    costPerMillion(pricing.input_cache_write),
  )
  const efforts = effortList(reasoning.supported_efforts)
  const defaultEffort = typeof reasoning.default_effort === "string" && efforts?.includes(reasoning.default_effort)
    ? reasoning.default_effort
    : undefined
  return {
    id: entry.id,
    name: typeof entry.name === "string" && entry.name.trim() ? entry.name : entry.id,
    ...(limit ? { limit } : {}),
    ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
    ...(cost ? { cost } : {}),
    ...(variantList(efforts) ? { variants: variantList(efforts) } : {}),
    ...(defaultEffort ? { settings: { reasoningEffort: defaultEffort } } : {}),
  }
}

type RawLiteLLMModel = {
  entry: RecordValue
  id: string
  info: RecordValue
  efforts?: string[]
  defaultEffort?: string
}

function liteLLMModel(entry: RecordValue): RawLiteLLMModel | undefined {
  const info = isRecord(entry.model_info) ? entry.model_info : {}
  const id = typeof entry.model_name === "string" && entry.model_name
    ? entry.model_name
    : typeof info.id === "string" && info.id
      ? info.id
      : ""
  if (!id) return undefined
  const efforts = effortList(info.reasoning_effort_levels)
  return {
    entry,
    id,
    info,
    ...(efforts !== undefined ? { efforts } : {}),
    ...(typeof info.default_reasoning_effort === "string" ? { defaultEffort: info.default_reasoning_effort } : {}),
  }
}

function liteLLMDefinition(group: RawLiteLLMModel[]): DiscoveredModel {
  const first = group[0]
  const contexts = group.map((model) => tokenLimit(
    model.info.max_input_tokens ?? model.info.max_context_length ?? model.info.context_window,
  )).filter((value): value is number => value !== undefined)
  const outputs = group.map((model) => tokenLimit(
    model.info.max_output_tokens ?? model.info.max_tokens,
  )).filter((value): value is number => value !== undefined)
  const limit = limitFrom(
    contexts.length > 0 ? Math.min(...contexts) : undefined,
    outputs.length > 0 ? Math.min(...outputs) : undefined,
  )

  const capabilities: ModelCapabilities = {}
  const toolFlags = group
    .map((model) => model.info.supports_function_calling)
    .filter((value): value is boolean => typeof value === "boolean")
  if (toolFlags.length > 0) capabilities.tools = toolFlags.every(Boolean)
  const knowsInput = group.some((model) => (
    typeof model.info.supports_vision === "boolean"
    || typeof model.info.supports_audio_input === "boolean"
    || typeof model.info.supports_video_input === "boolean"
    || typeof model.info.supports_pdf_input === "boolean"
  ))
  if (knowsInput) {
    const input = ["text"]
    if (group.some((model) => model.info.supports_vision === true)) input.push("image")
    if (group.some((model) => model.info.supports_audio_input === true)) input.push("audio")
    if (group.some((model) => model.info.supports_video_input === true)) input.push("video")
    if (group.some((model) => model.info.supports_pdf_input === true)) input.push("pdf")
    capabilities.input = input
    capabilities.output = ["text"]
  }

  const declaredEfforts = group.map((model) => model.efforts)
  const allDeclared = declaredEfforts.length > 0 && declaredEfforts.every((efforts) => efforts !== undefined)
  const efforts = allDeclared ? intersectEfforts(declaredEfforts as string[][]) : undefined
  const defaults = group.map((model) => model.defaultEffort)
  const defaultEffort = defaults.length === group.length
    && defaults[0] !== undefined
    && defaults.every((value) => value === defaults[0])
    && efforts?.includes(defaults[0])
    ? defaults[0]
    : undefined

  let inputCost: number | undefined
  let outputCost: number | undefined
  let cacheRead: number | undefined
  let cacheWrite: number | undefined
  for (const model of group) {
    inputCost ??= costPerMillion(model.info.input_cost_per_token)
    outputCost ??= costPerMillion(model.info.output_cost_per_token)
    cacheRead ??= costPerMillion(model.info.cache_read_input_token_cost)
    cacheWrite ??= costPerMillion(model.info.cache_creation_input_token_cost)
  }
  const cost = costFrom(inputCost, outputCost, cacheRead, cacheWrite)

  return {
    id: first.id,
    name: typeof first.entry.model_name === "string" ? first.entry.model_name : first.id,
    ...(limit ? { limit } : {}),
    ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
    ...(cost ? { cost } : {}),
    ...(allDeclared && efforts !== undefined ? { variants: variantList(efforts) ?? [] } : {}),
    ...(defaultEffort ? { settings: { reasoningEffort: defaultEffort } } : {}),
  }
}

function openAIModel(entry: unknown): DiscoveredModel | undefined {
  if (typeof entry === "string") return entry ? { id: entry, name: entry } : undefined
  if (!isRecord(entry) || typeof entry.id !== "string" || !entry.id) return undefined
  const limit = limitFrom(
    tokenLimit(entry.context_length ?? entry.context_window ?? entry.context),
    tokenLimit(entry.max_output_tokens ?? entry.max_tokens ?? entry.output),
  )
  return {
    id: entry.id,
    name: typeof entry.name === "string" && entry.name.trim() ? entry.name : entry.id,
    ...(limit ? { limit } : {}),
  }
}

export function discoveryURL(baseURL: string, format: DiscoveryFormat): URL {
  const url = new URL(baseURL)
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Endpoint must use HTTP or HTTPS")
  const basePath = url.pathname.replace(/\/+$/, "")
  if (format === "litellm") {
    const root = basePath.endsWith("/v1") ? basePath.slice(0, -3) : basePath
    url.pathname = `${root}/v1/model/info`
  } else {
    url.pathname = basePath.endsWith("/models") ? basePath : `${basePath}/models`
  }
  return url
}

export type DiscoveryResponse = {
  status: number
  statusText: string
  url: string
}

export type DiscoveryResult = {
  models: DiscoveredModel[]
  payloads: unknown[]
}

export async function discoverModelsWithPayloads(
  baseURL: string,
  apiKey?: string,
  format: DiscoveryFormat = "openai",
  providerHeaders: Record<string, string> = {},
  onResponse?: (response: DiscoveryResponse) => void,
): Promise<DiscoveryResult> {
  try {
    const models: DiscoveredModel[] = []
    const payloads: unknown[] = []
    let nextURL = discoveryURL(baseURL, format)
    const seenPages = new Set<string>()
    while (true) {
      if (seenPages.has(nextURL.toString())) break
      seenPages.add(nextURL.toString())
      const response = await fetch(nextURL, {
        headers: { ...providerHeaders, ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        signal: AbortSignal.timeout(15_000),
      })
      onResponse?.({ status: response.status, statusText: response.statusText, url: nextURL.toString() })
      if (!response.ok) throw new Error(`GET ${nextURL} returned HTTP ${response.status} ${response.statusText}`)

      const payload: unknown = await response.json()
      payloads.push(payload)
      const entries = Array.isArray(payload) ? payload : isRecord(payload) && Array.isArray(payload.data) ? payload.data : undefined
      if (!entries) throw new Error("The endpoint response is not a compatible model list (expected a data array)")
      if (format === "openrouter") {
        for (const entry of entries) {
          if (!isRecord(entry)) continue
          const model = openRouterModel(entry)
          if (model) models.push(model)
        }
      } else if (format === "litellm") {
        const groups = new Map<string, RawLiteLLMModel[]>()
        for (const entry of entries) {
          if (!isRecord(entry)) continue
          const model = liteLLMModel(entry)
          if (!model) continue
          const group = groups.get(model.id) ?? []
          group.push(model)
          groups.set(model.id, group)
        }
        for (const group of groups.values()) models.push(liteLLMDefinition(group))
      } else {
        for (const entry of entries) {
          const model = openAIModel(entry)
          if (model) models.push(model)
        }
      }

      if (format !== "openai" || !isRecord(payload) || payload.has_more !== true || typeof payload.last_id !== "string" || !payload.last_id) break
      const pageURL = new URL(nextURL)
      pageURL.searchParams.set("after", payload.last_id)
      nextURL = pageURL
    }
    if (models.length === 0) throw new Error("The endpoint returned no usable model IDs")
    return { models, payloads }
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

export async function discoverModels(
  baseURL: string,
  apiKey?: string,
  format: DiscoveryFormat = "openai",
  providerHeaders: Record<string, string> = {},
): Promise<DiscoveredModel[]> {
  const result = await discoverModelsWithPayloads(baseURL, apiKey, format, providerHeaders)
  return result.models
}
