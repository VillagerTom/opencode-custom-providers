import type { ModelDefinition, ModelVariant } from "./rpc.js"

type RecordValue = Record<string, unknown>

function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string")
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
}

function keysError(value: RecordValue, allowed: readonly string[], label: string): string | undefined {
  const allowedSet = new Set(allowed)
  const unknown = Object.keys(value).find((key) => !allowedSet.has(key))
  return unknown ? `${label} has unsupported field "${unknown}"` : undefined
}

function compatibilityError(value: unknown): string | undefined {
  if (!isRecord(value)) return "compatibility must be an object"
  const keyError = keysError(value, [
    "reasoningField",
    "requireReasoning",
    "maxTokensField",
    "requireFinishReason",
    "requireAssistantAfterTool",
    "supportsPromptCacheKey",
    "streamUsage",
    "cacheFormat",
    "requireSignature",
    "supportsThinkingBlockBinding",
    "supportsEffortUpdates",
    "supportsSystemUpdates",
    "mediaInput",
  ], "compatibility")
  if (keyError) return keyError
  if (value.reasoningField !== undefined && typeof value.reasoningField !== "string") return "compatibility.reasoningField must be a string"
  for (const key of [
    "requireReasoning",
    "requireFinishReason",
    "requireAssistantAfterTool",
    "supportsPromptCacheKey",
    "streamUsage",
    "requireSignature",
    "supportsThinkingBlockBinding",
    "supportsEffortUpdates",
    "supportsSystemUpdates",
  ]) {
    if (value[key] !== undefined && typeof value[key] !== "boolean") return `compatibility.${key} must be a boolean`
  }
  if (value.maxTokensField !== undefined && value.maxTokensField !== "max_completion_tokens" && value.maxTokensField !== "max_tokens") {
    return 'compatibility.maxTokensField must be "max_completion_tokens" or "max_tokens"'
  }
  if (value.cacheFormat !== undefined && value.cacheFormat !== "anthropic" && value.cacheFormat !== "alibaba") {
    return 'compatibility.cacheFormat must be "anthropic" or "alibaba"'
  }
  if (value.mediaInput !== undefined && value.mediaInput !== "assets" && value.mediaInput !== "state" && value.mediaInput !== "root") {
    return 'compatibility.mediaInput must be "assets", "state", or "root"'
  }
  return undefined
}

function realtimeError(value: unknown): string | undefined {
  if (!isRecord(value)) return "realtime must be an object"
  const keyError = keysError(value, ["protocol", "transports", "auth"], "realtime")
  if (keyError) return keyError
  if (typeof value.protocol !== "string" || !value.protocol) return "realtime.protocol is required"
  if (value.transports !== undefined && (
    !Array.isArray(value.transports)
    || !value.transports.every((item) => item === "webrtc" || item === "websocket")
  )) return "realtime.transports must contain webrtc or websocket"
  if (value.auth !== undefined && value.auth !== "ephemeral" && value.auth !== "none" && value.auth !== "direct") {
    return 'realtime.auth must be "ephemeral", "none", or "direct"'
  }
  return undefined
}

function capabilitiesError(value: unknown): string | undefined {
  if (!isRecord(value)) return "capabilities must be an object"
  const keyError = keysError(value, ["tools", "freeform", "input", "output", "temperature", "reasoning"], "capabilities")
  if (keyError) return keyError
  if (value.tools !== undefined && typeof value.tools !== "boolean") return "capabilities.tools must be a boolean"
  if (value.temperature !== undefined && typeof value.temperature !== "boolean") return "capabilities.temperature must be a boolean"
  if (value.freeform !== undefined && !isStringArray(value.freeform)) return "capabilities.freeform must be an array of strings"
  if (value.input !== undefined && !isStringArray(value.input)) return "capabilities.input must be an array of strings"
  if (value.output !== undefined && !isStringArray(value.output)) return "capabilities.output must be an array of strings"
  if (value.reasoning !== undefined) {
    if (!isRecord(value.reasoning)) return "capabilities.reasoning must be an object"
    const reasoning = value.reasoning
    const reasoningKeyError = keysError(reasoning, ["supported", "toggle", "effort", "budget"], "capabilities.reasoning")
    if (reasoningKeyError) return reasoningKeyError
    if (typeof reasoning.supported !== "boolean") return "capabilities.reasoning.supported is required"
    if (reasoning.toggle !== undefined && typeof reasoning.toggle !== "boolean") return "capabilities.reasoning.toggle must be a boolean"
    if (reasoning.effort !== undefined && !isStringArray(reasoning.effort)) return "capabilities.reasoning.effort must be an array of strings"
    if (reasoning.budget !== undefined) {
      if (!isRecord(reasoning.budget)) return "capabilities.reasoning.budget must be an object"
      const budgetKeyError = keysError(reasoning.budget, ["min", "max"], "capabilities.reasoning.budget")
      if (budgetKeyError) return budgetKeyError
      for (const key of ["min", "max"]) {
        if (reasoning.budget[key] !== undefined && !Number.isSafeInteger(reasoning.budget[key])) {
          return `capabilities.reasoning.budget.${key} must be an integer`
        }
      }
    }
  }
  return undefined
}

function variantError(value: unknown, index: number): string | undefined {
  if (!isRecord(value)) return `variants[${index}] must be an object`
  const keyError = keysError(value, ["id", "settings", "headers", "body"], `variants[${index}]`)
  if (keyError) return keyError
  if (typeof value.id !== "string" || !value.id) return `variants[${index}].id is required`
  if (value.id.includes("#")) return `variants[${index}].id cannot contain "#"`
  if (value.settings !== undefined && !isRecord(value.settings)) return `variants[${index}].settings must be an object`
  if (value.headers !== undefined && !isStringRecord(value.headers)) return `variants[${index}].headers must contain string values`
  if (value.body !== undefined && !isRecord(value.body)) return `variants[${index}].body must be an object`
  return undefined
}

function costError(value: unknown, label: string): string | undefined {
  if (!isRecord(value)) return `${label} must be an object`
  const keyError = keysError(value, ["tier", "input", "output", "cache"], label)
  if (keyError) return keyError
  if (!isFiniteNonNegative(value.input)) return `${label}.input is required and must be a non-negative number`
  if (!isFiniteNonNegative(value.output)) return `${label}.output is required and must be a non-negative number`
  if (value.cache !== undefined) {
    if (!isRecord(value.cache)) return `${label}.cache must be an object`
    const cacheKeyError = keysError(value.cache, ["read", "write"], `${label}.cache`)
    if (cacheKeyError) return cacheKeyError
    if (value.cache.read !== undefined && !isFiniteNonNegative(value.cache.read)) return `${label}.cache.read must be a non-negative number`
    if (value.cache.write !== undefined && !isFiniteNonNegative(value.cache.write)) return `${label}.cache.write must be a non-negative number`
  }
  if (value.tier !== undefined) {
    if (!isRecord(value.tier)) return `${label}.tier must be an object`
    const tierKeyError = keysError(value.tier, ["type", "size"], `${label}.tier`)
    if (tierKeyError) return tierKeyError
    if (value.tier.type !== "context") return `${label}.tier.type must be "context"`
    if (!isPositiveInteger(value.tier.size)) return `${label}.tier.size must be a positive integer`
  }
  return undefined
}

function limitError(value: unknown): string | undefined {
  if (!isRecord(value)) return "limit must be an object"
  const keyError = keysError(value, ["context", "input", "output"], "limit")
  if (keyError) return keyError
  for (const key of ["context", "input", "output"]) {
    if (value[key] !== undefined && !isPositiveInteger(value[key])) return `limit.${key} must be a positive integer`
  }
  return undefined
}

const MODEL_FIELDS = [
  "modelID",
  "type",
  "family",
  "name",
  "releaseDate",
  "compatibility",
  "package",
  "realtime",
  "settings",
  "headers",
  "body",
  "capabilities",
  "variants",
  "cost",
  "disabled",
  "limit",
] as const

export function modelDefinitionError(value: unknown): string | undefined {
  if (!isRecord(value)) return "Model config must be a JSON object"
  const keyError = keysError(value, MODEL_FIELDS, "model config")
  if (keyError) return keyError
  for (const key of ["modelID", "type", "family", "name", "package"]) {
    if (value[key] !== undefined && typeof value[key] !== "string") return `${key} must be a string`
  }
  if (value.releaseDate !== undefined && (typeof value.releaseDate !== "string" || !/^\d{4}-\d{2}(-\d{2})?$/.test(value.releaseDate))) {
    return "releaseDate must be YYYY-MM or YYYY-MM-DD"
  }
  if (value.compatibility !== undefined) {
    const error = compatibilityError(value.compatibility)
    if (error) return error
  }
  if (value.realtime !== undefined) {
    const error = realtimeError(value.realtime)
    if (error) return error
  }
  if (value.settings !== undefined && !isRecord(value.settings)) return "settings must be an object"
  if (value.headers !== undefined && !isStringRecord(value.headers)) return "headers must contain string values"
  if (value.body !== undefined && !isRecord(value.body)) return "body must be an object"
  if (value.capabilities !== undefined) {
    const error = capabilitiesError(value.capabilities)
    if (error) return error
  }
  if (value.variants !== undefined) {
    if (!Array.isArray(value.variants)) return "variants must be an array"
    const seen = new Set<string>()
    for (let index = 0; index < value.variants.length; index += 1) {
      const error = variantError(value.variants[index], index)
      if (error) return error
      const id = (value.variants[index] as ModelVariant).id
      if (seen.has(id)) return `Duplicate variant ID "${id}"`
      seen.add(id)
    }
  }
  if (value.cost !== undefined) {
    if (Array.isArray(value.cost)) {
      for (let index = 0; index < value.cost.length; index += 1) {
        const error = costError(value.cost[index], `cost[${index}]`)
        if (error) return error
      }
    } else {
      const error = costError(value.cost, "cost")
      if (error) return error
    }
  }
  if (value.disabled !== undefined && typeof value.disabled !== "boolean") return "disabled must be a boolean"
  if (value.limit !== undefined) {
    const error = limitError(value.limit)
    if (error) return error
  }
  return undefined
}

export function validModelDefinition(value: unknown): value is ModelDefinition {
  return modelDefinitionError(value) === undefined
}

export function normalizeModelDefinitions(value: unknown): Record<string, ModelDefinition> | undefined {
  if (!isRecord(value) || Object.keys(value).length === 0) return undefined
  const models: Record<string, ModelDefinition> = {}
  for (const [id, config] of Object.entries(value)) {
    if (!id || id.includes("#") || !validModelDefinition(config)) return undefined
    models[id] = config
  }
  return models
}

