import { Rpc } from "@opencode/plugin/rpc"

export type ModelDefinition = {
  name?: string
  modelID?: string
  context?: number
  output?: number
  tools?: boolean
  input?: { text?: boolean; image?: boolean; audio?: boolean; video?: boolean; pdf?: boolean }
  cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }
  headers?: Record<string, string>
  body?: Record<string, unknown>
  settings?: Record<string, unknown>
}

export type ProviderDefinition = {
  id: string
  name: string
  package?: string
  baseURL: string
  integrationID?: string
  headers?: Record<string, string>
  body?: Record<string, unknown>
  settings?: Record<string, unknown>
  models: Record<string, ModelDefinition>
}

const object = { type: "object" as const }
const providerSchema = {
  ...object,
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    package: { type: "string" },
    baseURL: { type: "string" },
    integrationID: { type: "string" },
    headers: { type: "object", additionalProperties: { type: "string" } },
    body: { type: "object", additionalProperties: true },
    settings: { type: "object", additionalProperties: true },
    models: {
      type: "object",
      additionalProperties: {
        type: "object",
        additionalProperties: true,
      },
    },
  },
  required: ["id", "name", "baseURL", "models"],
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
        },
        required: ["baseURL"],
        additionalProperties: false,
      },
      output: {
        ...object,
        properties: {
          models: {
            type: "array",
            items: {
              ...object,
              properties: {
                id: { type: "string" },
                name: { type: "string" },
                context: { type: "number" },
                output: { type: "number" },
              },
              required: ["id", "name"],
              additionalProperties: false,
            },
          },
        },
        required: ["models"],
        additionalProperties: false,
      },
      errors: {
        discovery_failed: { ...object, properties: { message: { type: "string" } }, required: ["message"], additionalProperties: false },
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
