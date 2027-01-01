import { Rpc } from "@opencode/plugin/rpc"

export type JsonObject = Record<string, unknown>

export type ModelReasoning = {
  supported: boolean
  toggle?: boolean
  effort?: string[]
  budget?: { min?: number; max?: number }
}

export type ModelCapabilities = {
  tools?: boolean
  freeform?: string[]
  input?: string[]
  output?: string[]
  temperature?: boolean
  reasoning?: ModelReasoning
}

export type ModelCompatibility = {
  reasoningField?: string
  requireReasoning?: boolean
  maxTokensField?: "max_completion_tokens" | "max_tokens"
  requireFinishReason?: boolean
  requireAssistantAfterTool?: boolean
  supportsPromptCacheKey?: boolean
  streamUsage?: boolean
  cacheFormat?: "anthropic" | "alibaba"
  requireSignature?: boolean
  supportsThinkingBlockBinding?: boolean
  supportsEffortUpdates?: boolean
  supportsSystemUpdates?: boolean
  mediaInput?: "assets" | "state" | "root"
}

export type ModelRealtime = {
  protocol: string
  transports?: Array<"webrtc" | "websocket">
  auth?: "ephemeral" | "none" | "direct"
}

export type ModelLimit = {
  context?: number
  input?: number
  output?: number
}

export type ModelCost = {
  tier?: { type: "context"; size: number }
  input: number
  output: number
  cache?: { read?: number; write?: number }
}

export type ModelVariant = {
  id: string
  settings?: JsonObject
  headers?: Record<string, string>
  body?: JsonObject
}

export type ModelDefinition = {
  modelID?: string
  type?: string
  family?: string
  name?: string
  releaseDate?: string
  compatibility?: ModelCompatibility
  package?: string
  realtime?: ModelRealtime
  settings?: JsonObject
  headers?: Record<string, string>
  body?: JsonObject
  capabilities?: ModelCapabilities
  variants?: ModelVariant[]
  cost?: ModelCost | ModelCost[]
  disabled?: boolean
  limit?: ModelLimit
}

export type ProviderDefinition = {
  id: string
  name?: string
  package?: string
  baseURL: string
  integrationID?: string
  headers?: Record<string, string>
  body?: JsonObject
  settings?: JsonObject
  models: Record<string, ModelDefinition>
}

export type DiscoveryFormat = "openai" | "openrouter" | "litellm" | "sub2api"

export type DiscoveredModel = ModelDefinition & { id: string }

const object = { type: "object" as const }
const stringRecord = { type: "object" as const, additionalProperties: { type: "string" } }
const jsonRecord = { type: "object" as const, additionalProperties: true }
const positiveInteger = { type: "integer" as const, minimum: 1 }

const costSchema = {
  ...object,
  properties: {
    tier: {
      ...object,
      properties: {
        type: { type: "string", enum: ["context"] },
        size: positiveInteger,
      },
      required: ["type", "size"],
      additionalProperties: false,
    },
    input: { type: "number", minimum: 0 },
    output: { type: "number", minimum: 0 },
    cache: {
      ...object,
      properties: {
        read: { type: "number", minimum: 0 },
        write: { type: "number", minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  required: ["input", "output"],
  additionalProperties: false,
}

const modelSchema = {
  ...object,
  properties: {
    modelID: { type: "string" },
    type: { type: "string" },
    family: { type: "string" },
    name: { type: "string" },
    releaseDate: { type: "string" },
    compatibility: {
      ...object,
      properties: {
        reasoningField: { type: "string" },
        requireReasoning: { type: "boolean" },
        maxTokensField: { type: "string", enum: ["max_completion_tokens", "max_tokens"] },
        requireFinishReason: { type: "boolean" },
        requireAssistantAfterTool: { type: "boolean" },
        supportsPromptCacheKey: { type: "boolean" },
        streamUsage: { type: "boolean" },
        cacheFormat: { type: "string", enum: ["anthropic", "alibaba"] },
        requireSignature: { type: "boolean" },
        supportsThinkingBlockBinding: { type: "boolean" },
        supportsEffortUpdates: { type: "boolean" },
        supportsSystemUpdates: { type: "boolean" },
        mediaInput: { type: "string", enum: ["assets", "state", "root"] },
      },
      additionalProperties: false,
    },
    package: { type: "string" },
    realtime: {
      ...object,
      properties: {
        protocol: { type: "string" },
        transports: { type: "array", items: { type: "string", enum: ["webrtc", "websocket"] } },
        auth: { type: "string", enum: ["ephemeral", "none", "direct"] },
      },
      required: ["protocol"],
      additionalProperties: false,
    },
    settings: jsonRecord,
    headers: stringRecord,
    body: jsonRecord,
    capabilities: {
      ...object,
      properties: {
        tools: { type: "boolean" },
        freeform: { type: "array", items: { type: "string" } },
        input: { type: "array", items: { type: "string" } },
        output: { type: "array", items: { type: "string" } },
        temperature: { type: "boolean" },
        reasoning: {
          ...object,
          properties: {
            supported: { type: "boolean" },
            toggle: { type: "boolean" },
            effort: { type: "array", items: { type: "string" } },
            budget: {
              ...object,
              properties: {
                min: { type: "integer" },
                max: { type: "integer" },
              },
              additionalProperties: false,
            },
          },
          required: ["supported"],
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    variants: {
      type: "array",
      items: {
        ...object,
        properties: {
          id: { type: "string" },
          settings: jsonRecord,
          headers: stringRecord,
          body: jsonRecord,
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
    cost: {
      anyOf: [
        costSchema,
        { type: "array", items: costSchema },
      ],
    },
    disabled: { type: "boolean" },
    limit: {
      ...object,
      properties: {
        context: positiveInteger,
        input: positiveInteger,
        output: positiveInteger,
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
}

const discoveryFormats = ["openai", "sub2api", "openrouter", "litellm"] as const

const discoveredModelSchema = {
  ...object,
  properties: {
    id: { type: "string" },
    ...modelSchema.properties,
  },
  required: ["id"],
  additionalProperties: false,
}

const discoveredCandidateSchema = {
  ...object,
  properties: {
    model: discoveredModelSchema,
    openAICompatible: { type: "boolean" },
  },
  required: ["model", "openAICompatible"],
  additionalProperties: false,
}

const discoveryResultSchema = {
  ...object,
  properties: {
    models: {
      type: "array",
      items: discoveredModelSchema,
    },
    warnings: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["models"],
  additionalProperties: false,
}

const providerSchema = {
  ...object,
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    package: { type: "string" },
    baseURL: { type: "string" },
    integrationID: { type: "string" },
    headers: stringRecord,
    body: jsonRecord,
    settings: jsonRecord,
    models: {
      type: "object",
      additionalProperties: modelSchema,
    },
  },
  required: ["id", "baseURL", "models"],
  additionalProperties: false,
}

export const ProviderManager = Rpc.define({
  id: "opencode-custom-providers",
  methods: {
    list: {
      input: { ...object, additionalProperties: false },
      output: {
        ...object,
        properties: { providers: { type: "array", items: providerSchema } },
        required: ["providers"],
        additionalProperties: false,
      },
      errors: {},
    },
    add: {
      input: providerSchema,
      output: {
        ...object,
        properties: { provider: providerSchema },
        required: ["provider"],
        additionalProperties: false,
      },
      errors: {
        invalid_provider: { ...object, additionalProperties: true },
        duplicate_provider: {
          ...object,
          properties: { id: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
      },
    },
    update: {
      input: {
        ...object,
        properties: {
          id: { type: "string" },
          provider: providerSchema,
        },
        required: ["id", "provider"],
        additionalProperties: false,
      },
      output: {
        ...object,
        properties: { provider: providerSchema },
        required: ["provider"],
        additionalProperties: false,
      },
      errors: {
        invalid_provider: { ...object, additionalProperties: true },
        duplicate_provider: {
          ...object,
          properties: { id: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
        provider_not_found: {
          ...object,
          properties: { id: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
      },
    },
    discover: {
      input: {
        ...object,
        properties: {
          baseURL: { type: "string" },
          apiKey: { type: "string" },
          providerID: { type: "string" },
          format: { type: "string", enum: [...discoveryFormats] },
        },
        required: ["baseURL"],
        additionalProperties: false,
      },
      output: {
        ...object,
        properties: {
          models: {
            type: "array",
            items: discoveredCandidateSchema,
          },
          warnings: {
            type: "array",
            items: { type: "string" },
          },
        },
        required: ["models"],
        additionalProperties: false,
      },
      errors: {
        discovery_failed: { ...object, properties: { message: { type: "string" } }, required: ["message"], additionalProperties: false },
      },
    },
    enrich: {
      input: {
        ...object,
        properties: {
          models: {
            type: "array",
            items: discoveredCandidateSchema,
          },
          providerID: { type: "string" },
        },
        required: ["models"],
        additionalProperties: false,
      },
      output: discoveryResultSchema,
      errors: {
        enrichment_failed: { ...object, properties: { message: { type: "string" } }, required: ["message"], additionalProperties: false },
      },
    },
    keyHint: {
      input: {
        ...object,
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        ...object,
        properties: { placeholder: { type: "string" } },
        required: ["placeholder"],
        additionalProperties: false,
      },
      errors: {
        provider_not_found: {
          ...object,
          properties: { id: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
        credential_unavailable: { ...object, additionalProperties: false },
      },
    },
    connect: {
      input: {
        ...object,
        properties: {
          id: { type: "string" },
          key: { type: "string" },
        },
        required: ["id", "key"],
        additionalProperties: false,
      },
      output: {
        ...object,
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
      errors: {
        connect_failed: { ...object, properties: { message: { type: "string" } }, required: ["message"], additionalProperties: false },
        provider_not_found: {
          ...object,
          properties: { id: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
      },
    },
    remove: {
      input: {
        ...object,
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        ...object,
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
      errors: {
        provider_not_found: {
          ...object,
          properties: { id: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
      },
    },
  },
  events: {},
})
