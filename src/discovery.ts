import type { DiscoveredModel, DiscoveryFormat, ModelCapabilities, ModelCost, ModelDefinition, ModelLimit, ModelVariant } from "./rpc.js"

type RecordValue = Record<string, unknown>

const MAX_PAGES = 50
const chatModes = new Set(["chat", "responses"])

export type CatalogModelInfo = {
  name?: string
  type?: string
  family?: string
  capabilities?: {
    tools?: boolean
    input?: string[]
    output?: string[]
    reasoning?: ModelCapabilities["reasoning"]
  }
  limit?: {
    context?: number
    input?: number
    output?: number
  }
  variants?: {
    id: string
    settings?: Record<string, unknown>
    headers?: Record<string, string>
    body?: Record<string, unknown>
  }[]
}

type CatalogSnapshot = {
  readonly providers: ReadonlyMap<string, ReadonlyMap<string, CatalogModelInfo>>
  readonly canonical: ReadonlyMap<string, CatalogModelInfo>
  readonly canonicalByBare: ReadonlyMap<string, CatalogModelInfo>
}

const MODELS_DEV_CATALOG_URL = "https://models.dev/catalog.json?type=all"
// Sub2API before v0.2.28 only serves the Codex manifest for client_version;
// older download UIs hardcoded this version. Newer versions use format=codex.
const LEGACY_CODEX_CLIENT_VERSION = "0.158.0"
// models.dev's IDs for the provider names gateways put before a model ID, where they differ.
const CATALOG_ALIASES: Record<string, string> = {
  bedrock: "amazon-bedrock",
  fireworks: "fireworks-ai",
  gemini: "google",
  "opencode-zen": "opencode",
  vertex: "google-vertex",
}
// When the catalog a model ID names doesn't know it, its maker's entry has the limits and capabilities.
const CATALOG_MAKERS = ["openai", "anthropic", "google", "xai", "mistral", "deepseek"]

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

function limitFrom(context: number | undefined, output: number | undefined, input?: number): ModelLimit | undefined {
  if (context === undefined && output === undefined && input === undefined) return undefined
  return {
    ...(context !== undefined ? { context } : {}),
    ...(input !== undefined ? { input } : {}),
    ...(output !== undefined ? { output } : {}),
  }
}

function costFrom(input: number | undefined, output: number | undefined, read?: number, write?: number): ModelCost | undefined {
  if (input === undefined && output === undefined) return undefined
  // OpenCode's runtime cost model requires numeric cache prices and defaults missing ones
  // to zero. Treating unreported cache pricing as free would understate usage cost, so
  // conservatively fall back to the input price when the gateway does not report cache costs.
  const fallback = input ?? 0
  return {
    input: input ?? 0,
    output: output ?? 0,
    cache: {
      read: read ?? fallback,
      write: write ?? fallback,
    },
  }
}

function hasOpenRouterFields(entry: RecordValue): boolean {
  return (
    isRecord(entry.architecture)
    || isRecord(entry.pricing)
    || isRecord(entry.top_provider)
    || isRecord(entry.reasoning)
    || Array.isArray(entry.supported_parameters)
    || entry.per_request_limits !== undefined
  )
}

function openRouterModel(entry: RecordValue): DiscoveredModel | undefined {
  if (typeof entry.id !== "string" || !entry.id) return undefined
  const topProvider = isRecord(entry.top_provider) ? entry.top_provider : {}
  const architecture = isRecord(entry.architecture) ? entry.architecture : {}
  const pricing = isRecord(entry.pricing) ? entry.pricing : {}
  const reasoning = isRecord(entry.reasoning) ? entry.reasoning : {}
  const supported = stringArray(entry.supported_parameters)
  const supportedParametersKnown = Array.isArray(entry.supported_parameters)
  const inputModalities = stringArray(architecture.input_modalities).map((modality) => modality === "file" ? "pdf" : modality)
  const outputModalities = stringArray(architecture.output_modalities)
  const capabilities: ModelCapabilities = {}
  if (inputModalities.length > 0) capabilities.input = inputModalities
  if (outputModalities.length > 0) capabilities.output = outputModalities
  if (supportedParametersKnown) {
    capabilities.tools = supported.includes("tools") || supported.includes("tool_choice")
    capabilities.temperature = supported.includes("temperature")
  }
  const efforts = effortList(reasoning.supported_efforts)
  const reasoningRequested = supported.includes("reasoning") || supported.includes("reasoning_effort")
  if (reasoningRequested || efforts !== undefined) {
    capabilities.reasoning = {
      supported: true,
      ...(efforts && efforts.length > 0 ? { effort: efforts } : {}),
    }
  } else if (supportedParametersKnown) {
    capabilities.reasoning = { supported: false }
  }
  const limit = limitFrom(
    tokenLimit(entry.context_length ?? entry.max_input_tokens ?? topProvider.context_length),
    tokenLimit(entry.max_output_tokens ?? entry.max_tokens ?? topProvider.max_completion_tokens),
    tokenLimit(entry.max_input_tokens),
  )
  const cost = costFrom(
    costPerMillion(pricing.prompt),
    costPerMillion(pricing.completion),
    costPerMillion(pricing.input_cache_read),
    costPerMillion(pricing.input_cache_write),
  )
  const defaultEffort = typeof reasoning.default_effort === "string" && efforts?.includes(reasoning.default_effort)
    ? reasoning.default_effort
    : undefined
  return {
    id: entry.id,
    ...(typeof entry.name === "string" && entry.name.trim() ? { name: entry.name } : {}),
    ...(limit ? { limit } : {}),
    ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
    ...(cost ? { cost } : {}),
    ...(variantList(efforts) !== undefined ? { variants: variantList(efforts) } : {}),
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

function liteLLMDefinition(group: RawLiteLLMModel[]): DiscoveredModel | undefined {
  const first = group[0]
  const isChat = group.every((model) => {
    const mode = model.info.mode
    return typeof mode !== "string" || mode.length === 0 || chatModes.has(mode)
  })
  if (!isChat) return undefined
  const contexts = group.map((model) => tokenLimit(
    model.info.max_input_tokens ?? model.info.max_context_length ?? model.info.context_window ?? model.info.context_length,
  )).filter((value): value is number => value !== undefined)
  const inputs = group.map((model) => tokenLimit(model.info.max_input_tokens)).filter((value): value is number => value !== undefined)
  const outputs = group.map((model) => tokenLimit(
    model.info.max_output_tokens ?? model.info.max_tokens ?? model.info.max_completion_tokens,
  )).filter((value): value is number => value !== undefined)
  const limit = limitFrom(
    contexts.length > 0 ? Math.min(...contexts) : undefined,
    outputs.length > 0 ? Math.min(...outputs) : undefined,
    inputs.length > 0 ? Math.min(...inputs) : undefined,
  )

  const capabilities: ModelCapabilities = {}
  const toolFlags = group
    .map((model) => model.info.supports_function_calling)
    .filter((value): value is boolean => typeof value === "boolean")
  if (toolFlags.length > 0) capabilities.tools = toolFlags.length === group.length && toolFlags.every(Boolean)
  const reasoningFlags = group
    .map((model) => model.info.supports_reasoning)
    .filter((value): value is boolean => typeof value === "boolean")
  const reasoning = reasoningFlags.length === 0
    ? undefined
    : reasoningFlags.length === group.length && reasoningFlags.every(Boolean)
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
  const efforts = allDeclared
    ? intersectEfforts((declaredEfforts as string[][]).map((values) => values.filter((value) => value !== "default")))
    : undefined
  if (reasoning !== undefined || efforts !== undefined) {
    capabilities.reasoning = {
      supported: reasoning === true || efforts !== undefined,
      ...(efforts && efforts.length > 0 ? { effort: efforts } : {}),
    }
  }
  const defaults = group.map((model) => model.defaultEffort)
  const defaultEffort = defaults.length === group.length
    && defaults[0] !== undefined
    && defaults.every((value) => value === defaults[0])
    && (efforts === undefined || efforts.includes(defaults[0]))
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
    ...(typeof first.entry.model_name === "string" && first.entry.model_name ? { name: first.entry.model_name } : {}),
    ...(limit ? { limit } : {}),
    ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
    ...(cost ? { cost } : {}),
    ...(allDeclared && efforts !== undefined && reasoning !== false ? { variants: variantList(efforts) ?? [] } : {}),
    ...(defaultEffort ? { settings: { reasoningEffort: defaultEffort } } : {}),
  }
}

function liteLLMPlainModel(entry: unknown): DiscoveredModel | undefined {
  if (typeof entry === "string") return entry ? { id: entry } : undefined
  if (!isRecord(entry) || typeof entry.id !== "string" || !entry.id) return undefined
  if (typeof entry.mode === "string" && entry.mode.length > 0 && !chatModes.has(entry.mode)) return undefined
  const limit = limitFrom(
    tokenLimit(entry.context_length ?? entry.max_input_tokens ?? entry.max_context_length ?? entry.context_window ?? entry.context),
    tokenLimit(entry.max_output_tokens ?? entry.max_tokens ?? entry.max_completion_tokens ?? entry.output),
    tokenLimit(entry.max_input_tokens),
  )
  const reasoning = typeof entry.supports_reasoning === "boolean"
    ? { supported: entry.supports_reasoning }
    : undefined
  return {
    id: entry.id,
    ...(typeof entry.name === "string" && entry.name.trim() ? { name: entry.name } : {}),
    ...(limit ? { limit } : {}),
    ...(reasoning ? { capabilities: { reasoning } } : {}),
  }
}

function openAIModel(entry: unknown): DiscoveredModel | undefined {
  if (typeof entry === "string") return entry ? { id: entry } : undefined
  if (!isRecord(entry) || typeof entry.id !== "string" || !entry.id) return undefined
  const limit = limitFrom(
    tokenLimit(entry.context_length ?? entry.max_model_len ?? entry.max_input_tokens ?? entry.context_window ?? entry.context),
    tokenLimit(entry.max_output_tokens ?? entry.max_tokens ?? entry.max_completion_tokens ?? entry.output),
    tokenLimit(entry.max_input_tokens),
  )
  return {
    id: entry.id,
    ...(typeof entry.name === "string" && entry.name.trim() ? { name: entry.name } : {}),
    ...(limit ? { limit } : {}),
  }
}

function codexModel(entry: unknown): DiscoveredModel | undefined {
  if (!isRecord(entry) || typeof entry.slug !== "string" || !entry.slug.trim()) return undefined
  if (typeof entry.visibility === "string" && entry.visibility !== "list") return undefined
  const id = entry.slug.trim()
  const limit = limitFrom(tokenLimit(entry.context_window ?? entry.max_context_window), undefined)
  const capabilities: ModelCapabilities = {}
  const modalities = [...new Set(stringArray(entry.input_modalities).map((modality) => modality === "file" ? "pdf" : modality))]
  if (modalities.length > 0) {
    capabilities.input = modalities
    capabilities.output = ["text"]
  }
  const levels = Array.isArray(entry.supported_reasoning_levels)
    ? entry.supported_reasoning_levels.flatMap((level) => {
        if (typeof level === "string") return level ? [level] : []
        if (!isRecord(level) || typeof level.effort !== "string" || !level.effort) return []
        return [level.effort]
      })
    : []
  const efforts = [...new Set(levels.filter((effort) => effort !== "default"))]
  if (efforts.length > 0) capabilities.reasoning = { supported: true, effort: efforts }
  const defaultEffort = typeof entry.default_reasoning_level === "string"
    && entry.default_reasoning_level !== "none"
    && efforts.includes(entry.default_reasoning_level)
    ? entry.default_reasoning_level
    : undefined
  return {
    id,
    ...(typeof entry.display_name === "string" && entry.display_name.trim() ? { name: entry.display_name.trim() } : {}),
    ...(limit ? { limit } : {}),
    ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
    ...(efforts.length > 0 ? { variants: variantList(efforts) ?? [] } : {}),
    ...(defaultEffort ? { settings: { reasoningEffort: defaultEffort } } : {}),
  }
}

function catalogModality(value: string): string {
  if (value === "file" || value === "application/pdf") return "pdf"
  const slash = value.indexOf("/")
  if (slash === -1) return value
  const kind = value.slice(0, slash)
  return kind === "text" || kind === "image" || kind === "audio" || kind === "video" ? kind : value
}

function catalogReasoning(value: RecordValue): ModelCapabilities["reasoning"] | undefined {
  if (typeof value.reasoning !== "boolean") return undefined
  if (!value.reasoning) return { supported: false }
  const options = Array.isArray(value.reasoning_options) ? value.reasoning_options : []
  let toggle = false
  let effort: string[] | undefined
  let min: number | undefined
  let max: number | undefined
  for (const option of options) {
    if (!isRecord(option)) continue
    if (option.type === "toggle") toggle = true
    if (option.type === "effort" && Array.isArray(option.values)) {
      const values = option.values.filter(
        (item): item is string => typeof item === "string" && item.length > 0 && item !== "default",
      )
      if (values.length > 0) effort = [...new Set([...(effort ?? []), ...values])]
    }
    if (option.type === "budget_tokens") {
      if (typeof option.min === "number" && Number.isFinite(option.min)) min = option.min
      if (typeof option.max === "number" && Number.isFinite(option.max)) max = option.max
    }
  }
  return {
    supported: true,
    ...(toggle ? { toggle: true } : {}),
    ...(effort?.length ? { effort } : {}),
    ...(min !== undefined || max !== undefined
      ? { budget: { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) } }
      : {}),
  }
}

function modelsDevModel(value: unknown): CatalogModelInfo | undefined {
  if (!isRecord(value)) return undefined
  const capabilities: NonNullable<CatalogModelInfo["capabilities"]> = {}
  if (typeof value.tool_call === "boolean") capabilities.tools = value.tool_call
  if (isRecord(value.modalities)) {
    const input = [...new Set(stringArray(value.modalities.input).map(catalogModality))]
    const output = [...new Set(stringArray(value.modalities.output).map(catalogModality))]
    if (input.length > 0) capabilities.input = input
    if (output.length > 0) capabilities.output = output
  }
  const reasoning = catalogReasoning(value)
  if (reasoning) capabilities.reasoning = reasoning
  const limit: CatalogModelInfo["limit"] = {}
  if (isRecord(value.limit)) {
    const context = tokenLimit(value.limit.context)
    const input = tokenLimit(value.limit.input)
    const output = tokenLimit(value.limit.output)
    if (context !== undefined) limit.context = context
    if (input !== undefined) limit.input = input
    if (output !== undefined) limit.output = output
  }
  const variants = reasoning?.supported && reasoning.effort ? variantList(reasoning.effort) : undefined
  return {
    ...(typeof value.name === "string" && value.name ? { name: value.name } : {}),
    ...(typeof value.type === "string" && value.type ? { type: value.type } : {}),
    ...(typeof value.family === "string" && value.family ? { family: value.family } : {}),
    ...(Object.keys(limit).length > 0 ? { limit } : {}),
    ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
    ...(variants?.length ? { variants } : {}),
  }
}

async function fetchModelsDevCatalog(): Promise<CatalogSnapshot> {
  const response = await fetch(MODELS_DEV_CATALOG_URL, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    throw new Error(`GET ${MODELS_DEV_CATALOG_URL} returned HTTP ${response.status} ${response.statusText}`)
  }
  const payload: unknown = await response.json()
  if (!isRecord(payload)) throw new Error("models.dev catalog response is not an object")
  const providers = new Map<string, Map<string, CatalogModelInfo>>()
  const labModels = new Map<string, { info: CatalogModelInfo; rank: number; key: string }>()
  if (isRecord(payload.providers)) {
    for (const [providerID, provider] of Object.entries(payload.providers)) {
      if (!isRecord(provider) || !isRecord(provider.models)) continue
      const models = new Map<string, CatalogModelInfo>()
      for (const [modelID, model] of Object.entries(provider.models)) {
        const info = modelsDevModel(model)
        if (!info) continue
        models.set(modelID, info)
        const modelRecord = isRecord(model) ? model : undefined
        if (modelRecord && typeof modelRecord.id === "string" && modelRecord.id) models.set(modelRecord.id, info)
        const canonicalID = modelRecord && typeof modelRecord.canonical_model_id === "string"
          ? modelRecord.canonical_model_id
          : undefined
        if (!canonicalID) continue
        const slash = canonicalID.indexOf("/")
        const lab = slash > 0 && !canonicalID.startsWith("@") ? canonicalID.slice(0, slash) : undefined
        // Only the model maker's own provider catalog describes the maker's own aliases
        // and provider-specific metadata. Other providers describe their own routing.
        if (lab !== providerID) continue
        const bare = slash > 0 ? canonicalID.slice(slash + 1) : canonicalID
        const recordID = modelRecord && typeof modelRecord.id === "string" ? modelRecord.id : ""
        const rank = modelID === canonicalID || recordID === canonicalID
          ? 0
          : modelID === bare || recordID === bare
            ? 1
            : 2
        const existing = labModels.get(canonicalID)
        if (!existing || rank < existing.rank || (rank === existing.rank && modelID < existing.key)) {
          labModels.set(canonicalID, { info, rank, key: modelID })
        }
      }
      if (models.size > 0) providers.set(providerID, models)
    }
  }
  const canonical = new Map<string, CatalogModelInfo>()
  const canonicalByBare = new Map<string, CatalogModelInfo>()
  if (isRecord(payload.models)) {
    for (const [modelID, model] of Object.entries(payload.models)) {
      let info = modelsDevModel(model)
      if (!info) continue
      // Canonical models are provider-agnostic and lack provider-specific details such as
      // reasoning options. Enrich them only from the same-named lab provider entry linked
      // back through canonical_model_id.
      const labInfo = labModels.get(modelID)?.info
      if (labInfo) {
        const capabilities = info.capabilities || labInfo.capabilities
          ? { ...(info.capabilities ?? {}), ...(labInfo.capabilities ?? {}) }
          : undefined
        const limit = info.limit || labInfo.limit
          ? { ...(info.limit ?? {}), ...(labInfo.limit ?? {}) }
          : undefined
        info = {
          ...info,
          ...(labInfo.name ? { name: labInfo.name } : {}),
          ...(labInfo.type ? { type: labInfo.type } : {}),
          ...(labInfo.family ? { family: labInfo.family } : {}),
          ...(limit ? { limit } : {}),
          ...(capabilities ? { capabilities } : {}),
          ...(labInfo.variants ? { variants: labInfo.variants } : {}),
        }
      }
      canonical.set(modelID, info)
      if (isRecord(model) && typeof model.id === "string" && model.id) canonical.set(model.id, info)
      const slash = modelID.indexOf("/")
      if (slash > 0) {
        const bare = modelID.slice(slash + 1)
        if (!canonicalByBare.has(bare)) canonicalByBare.set(bare, info)
      }
    }
  }
  return { providers, canonical, canonicalByBare }
}

let catalogPromise: Promise<CatalogSnapshot> | undefined

function loadCatalog(): Promise<CatalogSnapshot> {
  if (!catalogPromise) {
    catalogPromise = fetchModelsDevCatalog().catch((error: unknown) => {
      catalogPromise = undefined
      throw error
    })
  }
  return catalogPromise
}

function findCatalogModel(catalog: CatalogSnapshot, id: string, self: string | undefined): CatalogModelInfo | undefined {
  const slash = id.indexOf("/")
  const prefix = slash > 0 && !id.startsWith("@") ? id.slice(0, slash) : undefined
  const bare = slash > 0 ? id.slice(slash + 1) : id
  const own = prefix ? (CATALOG_ALIASES[prefix] ?? prefix) : undefined
  const catalogs = [...(own ? [own] : []), ...CATALOG_MAKERS.filter((maker) => maker !== own)].filter((item) => item !== self)
  for (const candidate of [id, bare]) {
    for (const catalogID of catalogs) {
      const model = catalog.providers.get(catalogID)?.get(candidate)
      if (model) return model
    }
  }
  // Some models (such as new DeepSeek releases) only exist as provider-agnostic canonical
  // models under models.dev's lab/model IDs, not in the provider catalogs matched above.
  for (const candidate of [id, bare]) {
    const model = catalog.canonical.get(candidate) ?? catalog.canonicalByBare.get(candidate)
    if (model) return model
  }
  return undefined
}

function catalogDefinition(info: CatalogModelInfo): ModelDefinition {
  const definition: ModelDefinition = {}
  if (info.name) definition.name = info.name
  if (info.type) definition.type = info.type
  if (info.family) definition.family = info.family
  const limit: ModelLimit = {}
  if (tokenLimit(info.limit?.context) !== undefined) limit.context = tokenLimit(info.limit?.context)
  if (tokenLimit(info.limit?.input) !== undefined) limit.input = tokenLimit(info.limit?.input)
  if (tokenLimit(info.limit?.output) !== undefined) limit.output = tokenLimit(info.limit?.output)
  if (Object.keys(limit).length > 0) definition.limit = limit
  const capabilities: ModelCapabilities = {}
  if (typeof info.capabilities?.tools === "boolean") capabilities.tools = info.capabilities.tools
  if (info.capabilities?.input) capabilities.input = [...info.capabilities.input]
  if (info.capabilities?.output) capabilities.output = [...info.capabilities.output]
  if (info.capabilities?.reasoning) capabilities.reasoning = info.capabilities.reasoning
  if (Object.keys(capabilities).length > 0) definition.capabilities = capabilities
  if (info.variants?.length) {
    definition.variants = info.variants.map((variant) => ({
      id: String(variant.id),
      ...(variant.settings ? { settings: variant.settings } : {}),
      ...(variant.headers ? { headers: variant.headers } : {}),
      ...(variant.body ? { body: variant.body } : {}),
    }))
  }
  return definition
}

export type DiscoveredCandidate = {
  model: DiscoveredModel
  openAICompatible: boolean
}

export type DiscoveredCandidatesResult = {
  models: DiscoveredCandidate[]
  payloads: unknown[]
  warnings: string[]
}

export type DiscoveryEnrichmentResult = {
  models: DiscoveredModel[]
  warnings: string[]
}

function withTemperatureFallback(model: DiscoveredModel): DiscoveredModel {
  if (model.capabilities?.temperature !== undefined) return model
  return {
    ...model,
    capabilities: {
      ...(model.capabilities ?? {}),
      temperature: false,
    },
  }
}

function mergeCatalogIdentity(model: DiscoveredModel, base: ModelDefinition): DiscoveredModel {
  return {
    ...(base.type !== undefined && model.type === undefined ? { type: base.type } : {}),
    ...(base.family !== undefined && model.family === undefined ? { family: base.family } : {}),
    ...(base.name !== undefined && model.name === undefined ? { name: base.name } : {}),
    ...model,
  }
}

function enrichWithCatalog(
  model: DiscoveredModel,
  catalog: CatalogSnapshot,
  providerID: string | undefined,
  openAICompatible: boolean,
  onReasoningFallback: (modelID: string) => void,
): DiscoveredModel | undefined {
  const known = findCatalogModel(catalog, model.id, providerID)
  if (!known) return withTemperatureFallback(model)
  if (known.type !== undefined && known.type !== "chat") return undefined
  const base = catalogDefinition(known)
  // Gateway-reported limit fields are authoritative. Do not fill the remaining limit
  // fields from the catalog when the gateway already gave a partial constraint set,
  // since a missing output could otherwise exceed a smaller reported context.
  const limit = model.limit ?? base.limit
  const gatewayCapabilities = model.capabilities ?? {}
  const baseCapabilities = base.capabilities ?? {}
  const reasoningMissing = gatewayCapabilities.reasoning?.supported === undefined
  let reasoning: ModelCapabilities["reasoning"] | undefined
  if (reasoningMissing && baseCapabilities.reasoning) {
    if (openAICompatible) {
      reasoning = baseCapabilities.reasoning
      onReasoningFallback(model.id)
    } else {
      // Other formats only get the baseline support flag; concrete efforts and
      // variants remain gateway-owned.
      reasoning = { supported: baseCapabilities.reasoning.supported }
    }
  }
  const capabilities: ModelCapabilities = {
    ...(baseCapabilities.tools !== undefined ? { tools: baseCapabilities.tools } : {}),
    ...(baseCapabilities.input ? { input: [...baseCapabilities.input] } : {}),
    ...(baseCapabilities.output ? { output: [...baseCapabilities.output] } : {}),
    ...gatewayCapabilities,
    ...(reasoning ? { reasoning } : {}),
    temperature: gatewayCapabilities.temperature ?? false,
  }
  const variants = model.variants !== undefined
    ? model.variants
    : openAICompatible && reasoningMissing
      ? base.variants
      : undefined
  return {
    ...mergeCatalogIdentity(model, base),
    ...(limit ? { limit } : {}),
    capabilities,
    ...(variants !== undefined ? { variants } : {}),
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
  if (format === "sub2api") {
    url.searchParams.delete("client_version")
    url.searchParams.set("format", "codex")
  }
  return url
}

function liteLLMListedURL(baseURL: string): URL {
  const url = new URL(baseURL)
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Endpoint must use HTTP or HTTPS")
  const basePath = url.pathname.replace(/\/+$/, "")
  const root = basePath.endsWith("/v1") ? basePath.slice(0, -3) : basePath
  url.pathname = `${root}/v1/models`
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
  warnings: string[]
}

class HttpStatusError extends Error {
  readonly status: number

  constructor(url: URL, status: number, statusText: string) {
    super(`GET ${url} returned HTTP ${status} ${statusText}`)
    this.status = status
  }
}

function isTransientDiscoveryError(error: unknown): boolean {
  if (error instanceof HttpStatusError) {
    return error.status === 408 || error.status === 429 || error.status >= 500
  }
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "TypeError")
}

async function fetchPayload(
  url: URL,
  headers: Record<string, string>,
  onResponse?: (response: DiscoveryResponse) => void,
): Promise<unknown> {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(15_000),
  })
  onResponse?.({ status: response.status, statusText: response.statusText, url: url.toString() })
  if (!response.ok) throw new HttpStatusError(url, response.status, response.statusText)
  return response.json()
}

function entriesFromPayload(payload: unknown): unknown[] {
  const entries = Array.isArray(payload) ? payload : isRecord(payload) && Array.isArray(payload.data) ? payload.data : undefined
  if (!entries) throw new Error("The endpoint response is not a compatible model list (expected a data array)")
  return entries
}

export async function fetchDiscoveredModels(
  baseURL: string,
  apiKey?: string,
  format: DiscoveryFormat = "openai",
  providerHeaders: Record<string, string> = {},
  onResponse?: (response: DiscoveryResponse) => void,
): Promise<DiscoveredCandidatesResult> {
  try {
    const models: DiscoveredCandidate[] = []
    const seenModels = new Set<string>()
    const payloads: unknown[] = []
    const warnings: string[] = []
    const headers = { ...providerHeaders, ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) }
    const pushModel = (model: DiscoveredModel, openAICompatible: boolean) => {
      if (seenModels.has(model.id)) return
      seenModels.add(model.id)
      models.push({ model, openAICompatible })
    }

    if (format === "litellm") {
      const primaryURL = discoveryURL(baseURL, format)
      const fallback = async (reason: string) => {
        const listedURL = liteLLMListedURL(baseURL)
        try {
          const payload = await fetchPayload(listedURL, headers, onResponse)
          payloads.push(payload)
          const entries = entriesFromPayload(payload)
          for (const entry of entries) {
            const model = liteLLMPlainModel(entry)
            if (model) pushModel(model, true)
          }
          warnings.push(`LiteLLM model info failed (${reason}); falling back to ${listedURL.pathname}.`)
        } catch (fallbackError) {
          const fallbackMessage = fallbackError instanceof Error ? fallbackError.message : String(fallbackError)
          throw new Error(`LiteLLM model info failed (${reason}); fallback ${listedURL.pathname} failed: ${fallbackMessage}`)
        }
      }

      let fallbackReason: string | undefined
      try {
        const payload = await fetchPayload(primaryURL, headers, onResponse)
        payloads.push(payload)
        const entries = entriesFromPayload(payload)
        const groups = new Map<string, RawLiteLLMModel[]>()
        for (const entry of entries) {
          if (!isRecord(entry)) continue
          const model = liteLLMModel(entry)
          if (!model) continue
          const group = groups.get(model.id) ?? []
          group.push(model)
          groups.set(model.id, group)
        }
        if (entries.length > 0 && groups.size === 0) {
          fallbackReason = "unexpected model info response"
        } else {
          for (const group of groups.values()) {
            const model = liteLLMDefinition(group)
            if (model) pushModel(model, false)
          }
        }
      } catch (error) {
        if (isTransientDiscoveryError(error)) throw error
        fallbackReason = error instanceof Error ? error.message : String(error)
      }
      if (fallbackReason !== undefined) await fallback(fallbackReason)
    } else if (format === "sub2api") {
      const url = discoveryURL(baseURL, format)
      let manifest: unknown[] | undefined
      let primaryReason: string | undefined
      try {
        const payload = await fetchPayload(url, headers, onResponse)
        if (!isRecord(payload) || !Array.isArray(payload.models)) {
          primaryReason = "response is not a Sub2API Codex model manifest (expected a models array)"
        } else {
          manifest = payload.models
          payloads.push(payload)
        }
      } catch (error) {
        if (isTransientDiscoveryError(error)) throw error
        primaryReason = error instanceof Error ? error.message : String(error)
      }
      let legacyDescription: string | undefined
      if (manifest === undefined) {
        const fallbackURL = new URL(url)
        fallbackURL.searchParams.delete("format")
        fallbackURL.searchParams.set("client_version", LEGACY_CODEX_CLIENT_VERSION)
        try {
          const payload = await fetchPayload(fallbackURL, headers, onResponse)
          if (!isRecord(payload) || !Array.isArray(payload.models)) {
            legacyDescription = `legacy fallback ${fallbackURL.pathname}${fallbackURL.search} is not a Sub2API Codex model manifest (expected a models array)`
          } else {
            manifest = payload.models
            payloads.push(payload)
          }
        } catch (fallbackError) {
          if (isTransientDiscoveryError(fallbackError)) throw fallbackError
          const message = fallbackError instanceof Error ? fallbackError.message : String(fallbackError)
          legacyDescription = `legacy fallback ${fallbackURL.pathname}${fallbackURL.search} failed: ${message}`
        }
      }
      if (manifest !== undefined) {
        for (const entry of manifest) {
          const model = codexModel(entry)
          if (model) pushModel(model, false)
        }
      } else {
        const openAIURL = discoveryURL(baseURL, "openai")
        openAIURL.searchParams.delete("format")
        openAIURL.searchParams.delete("client_version")
        try {
          const payload = await fetchPayload(openAIURL, headers, onResponse)
          const entries = entriesFromPayload(payload)
          if (entries.length === 0) throw new Error("the response contained no models")
          payloads.push(payload)
          for (const entry of entries) {
            const model = openAIModel(entry)
            if (model) pushModel(model, true)
          }
          warnings.push("Sub2API response was not a Codex model manifest; falling back to OpenAI-compatible parsing.")
        } catch (openAIError) {
          if (isTransientDiscoveryError(openAIError)) throw openAIError
          const message = openAIError instanceof Error ? openAIError.message : String(openAIError)
          throw new Error(
            `Sub2API discovery failed: ${url.pathname}${url.search} (${primaryReason}); ${legacyDescription}; OpenAI-compatible fallback ${openAIURL.pathname}${openAIURL.search} failed: ${message}`,
          )
        }
      }
    } else {
      const origin = new URL(baseURL).origin
      let nextURL = discoveryURL(baseURL, format)
      let effectiveFormat = format
      const seenPages = new Set<string>()
      const seenListed = new Set<string>()
      for (let page = 0; page < MAX_PAGES; page += 1) {
        if (seenPages.has(nextURL.toString())) break
        seenPages.add(nextURL.toString())
        const payload = await fetchPayload(nextURL, headers, onResponse)
        payloads.push(payload)
        const entries = entriesFromPayload(payload)
        if (effectiveFormat === "openrouter" && entries.length > 0) {
          const records = entries.filter(isRecord)
          if (records.length === 0 || !records.some(hasOpenRouterFields)) {
            effectiveFormat = "openai"
            warnings.push("The model catalog has no OpenRouter metadata fields; falling back to OpenAI-compatible parsing.")
          }
        }
        let added = false
        const addListed = (model: DiscoveredModel | undefined, openAICompatible: boolean) => {
          if (!model || seenListed.has(model.id)) return
          seenListed.add(model.id)
          added = true
          pushModel(model, openAICompatible)
        }
        if (effectiveFormat === "openrouter") {
          for (const entry of entries) {
            if (!isRecord(entry)) continue
            addListed(openRouterModel(entry), false)
          }
        } else {
          for (const entry of entries) {
            addListed(openAIModel(entry), true)
          }
        }
        if (!added) break

        if (effectiveFormat === "openrouter") {
          const nextPageToken = isRecord(payload) && typeof payload.next_page_token === "string" && payload.next_page_token
            ? payload.next_page_token
            : undefined
          if (nextPageToken) {
            const pageURL = new URL(nextURL)
            pageURL.searchParams.set("page_token", nextPageToken)
            nextURL = pageURL
            continue
          }
          const links = isRecord(payload) && isRecord(payload.links) ? payload.links : undefined
          const nextLink = typeof links?.next === "string" && links.next ? links.next : undefined
          if (!nextLink) break
          const pageURL = new URL(nextLink, nextURL)
          if (pageURL.origin !== origin) break
          nextURL = pageURL
          continue
        }

        if (!isRecord(payload) || payload.has_more !== true) break
        let cursor = typeof payload.last_id === "string" && payload.last_id ? payload.last_id : undefined
        if (!cursor) {
          for (let index = entries.length - 1; index >= 0; index -= 1) {
            const entry = entries[index]
            if (typeof entry === "string" && entry) {
              cursor = entry
              break
            }
            if (isRecord(entry) && typeof entry.id === "string" && entry.id) {
              cursor = entry.id
              break
            }
          }
        }
        if (!cursor) break
        const pageURL = new URL(nextURL)
        pageURL.searchParams.set("after", cursor)
        nextURL = pageURL
      }
    }

    return { models, payloads, warnings }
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

async function catalogResult(): Promise<{ snapshot: CatalogSnapshot } | { error: unknown }> {
  return loadCatalog().then(
    (snapshot) => ({ snapshot }),
    (error: unknown) => ({ error }),
  )
}

function catalogUnavailableWarning(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return `models.dev catalog unavailable; model metadata was not enriched (${message}).`
}

function reasoningFallbackWarning(modelIDs: string[]): string {
  const sample = modelIDs.slice(0, 3).join(", ")
  const suffix = modelIDs.length > 3 ? ", ..." : ""
  return `OpenAI-compatible gateway did not report reasoning support for ${modelIDs.length} model(s) (e.g. ${sample}${suffix}); reasoning metadata was filled from models.dev.`
}

export async function discoverModelCandidates(
  baseURL: string,
  apiKey?: string,
  format: DiscoveryFormat = "openai",
  providerHeaders: Record<string, string> = {},
  onResponse?: (response: DiscoveryResponse) => void,
  providerID?: string,
): Promise<DiscoveredCandidatesResult> {
  const catalogPromise = catalogResult()
  const fetched = await fetchDiscoveredModels(baseURL, apiKey, format, providerHeaders, onResponse)
  const result = await catalogPromise
  const warnings = [...fetched.warnings]
  if ("error" in result) {
    warnings.push(catalogUnavailableWarning(result.error))
    return { ...fetched, warnings }
  }
  // Selection only needs readable names and non-chat filtering; all other catalog
  // metadata is filled after the user submits the selected models.
  const models = fetched.models.flatMap((candidate) => {
    const known = findCatalogModel(result.snapshot, candidate.model.id, providerID)
    if (!known) return [candidate]
    if (known.type !== undefined && known.type !== "chat") return []
    const name = candidate.model.name === undefined && known.name ? known.name : candidate.model.name
    return [{
      ...candidate,
      model: name === candidate.model.name ? candidate.model : { ...candidate.model, name },
    }]
  })
  return { models, payloads: fetched.payloads, warnings }
}

export async function enrichDiscoveredModels(
  candidates: DiscoveredCandidate[],
  providerID?: string,
): Promise<DiscoveryEnrichmentResult> {
  const result = await catalogResult()
  const warnings: string[] = []
  if ("error" in result) {
    warnings.push(catalogUnavailableWarning(result.error))
    return { models: candidates.map(({ model }) => withTemperatureFallback(model)), warnings }
  }
  const reasoningFallbackModels: string[] = []
  const models = candidates.flatMap(({ model, openAICompatible }) => {
    const enriched = enrichWithCatalog(
      model,
      result.snapshot,
      providerID,
      openAICompatible,
      (modelID) => reasoningFallbackModels.push(modelID),
    )
    return enriched ? [enriched] : []
  })
  if (reasoningFallbackModels.length > 0) {
    warnings.push(reasoningFallbackWarning(reasoningFallbackModels))
  }
  if (models.length === 0) throw new Error("The endpoint returned no usable model IDs")
  return { models, warnings }
}

export async function discoverModelsWithPayloads(
  baseURL: string,
  apiKey?: string,
  format: DiscoveryFormat = "openai",
  providerHeaders: Record<string, string> = {},
  onResponse?: (response: DiscoveryResponse) => void,
  providerID?: string,
): Promise<DiscoveryResult> {
  const candidates = await discoverModelCandidates(baseURL, apiKey, format, providerHeaders, onResponse, providerID)
  const enriched = await enrichDiscoveredModels(candidates.models, providerID)
  const warnings = [...new Set([...candidates.warnings, ...enriched.warnings])]
  return { models: enriched.models, payloads: candidates.payloads, warnings }
}

export async function discoverModels(
  baseURL: string,
  apiKey?: string,
  format: DiscoveryFormat = "openai",
  providerHeaders: Record<string, string> = {},
  providerID?: string,
): Promise<DiscoveredModel[]> {
  const result = await discoverModelsWithPayloads(baseURL, apiKey, format, providerHeaders, undefined, providerID)
  return result.models
}
