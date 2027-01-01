import { execFileSync } from "node:child_process"
import { discoveryURL, discoverModelsWithPayloads, fetchDiscoveredModels } from "../src/discovery.ts"
import type { DiscoveryFormat } from "../src/rpc.js"

const FORMATTED = process.argv.includes("--formatted")

function zenity(args: string[]): string {
  return execFileSync("zenity", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim()
}

function isDiscoveryFormat(value: string): value is DiscoveryFormat {
  return value === "openai" || value === "sub2api" || value === "openrouter" || value === "litellm"
}

let baseURL: string
try {
  baseURL = zenity([
    "--entry",
    "--modal",
    "--title=Test model endpoint",
    "--text=Enter the API base URL",
    "--entry-text=https://api.example.com/v1",
  ])
} catch {
  process.stderr.write("Base URL entry cancelled. No request was sent.\n")
  process.exit(1)
}

let apiKey = ""
let keyCancelled = false
try {
  apiKey = zenity(["--password", "--modal", "--title=Test model endpoint", "--text=Enter the API key"])
} catch {
  keyCancelled = true
  process.stderr.write("Key entry cancelled. No request was sent.\n")
  process.exitCode = 1
}

if (!keyCancelled && apiKey) {
  let format: string
  try {
    format = zenity([
      "--forms",
      "--modal",
      "--title=Test model endpoint",
      "--text=Choose the gateway model list format",
      "--add-combo=Format",
      "--combo-values=openai|sub2api|openrouter|litellm",
    ])
  } catch {
    process.stderr.write("Format selection cancelled. No request was sent.\n")
    process.exit(1)
  }
  if (!isDiscoveryFormat(format)) {
    process.stderr.write("Choose openai, sub2api, openrouter, or litellm. No request was sent.\n")
    process.exit(1)
  }

  let endpoint: URL
  try {
    endpoint = discoveryURL(baseURL, format)
  } catch {
    process.stderr.write("Enter a valid HTTP or HTTPS API base URL. No request was sent.\n")
    process.exit(1)
  }

  process.stdout.write(`base_url: ${baseURL}\nformat: ${format}\nformatted: ${FORMATTED}\n---\n`)

  try {
    const onResponse = ({ status, statusText }: { status: number; statusText: string }) => {
      process.stderr.write(`HTTP ${status} ${statusText}\n`)
    }
    const result = FORMATTED
      ? await discoverModelsWithPayloads(baseURL, apiKey, format, {}, onResponse)
      : await fetchDiscoveredModels(baseURL, apiKey, format, {}, onResponse)
    for (const warning of result.warnings) process.stderr.write(`Warning: ${warning}\n`)
    const output = FORMATTED
      ? result.models
      : result.payloads.length === 1
        ? result.payloads[0]
        : result.payloads
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`)
  } catch (error) {
    const message = error instanceof Error ? error.message.replaceAll(endpoint.href, "[endpoint]") : "Unknown error"
    process.stderr.write(`${message}\n`)
    process.exitCode = 1
  }
}
