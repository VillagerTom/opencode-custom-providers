import { execFileSync } from "node:child_process"

let baseURL
try {
  baseURL = execFileSync("zenity", ["--entry", "--title=Test model endpoint", "--text=Enter the API base URL", "--entry-text=https://api.example.com/v1"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim()
} catch {
  process.stderr.write("Base URL entry cancelled. No request was sent.\n")
  process.exit(1)
}

let endpoint
try {
  const url = new URL(baseURL)
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error()
  url.pathname = `${url.pathname.replace(/\/+$/, "").replace(/\/models$/i, "")}/models`
  endpoint = url
} catch {
  process.stderr.write("Enter a valid HTTP or HTTPS API base URL. No request was sent.\n")
  process.exit(1)
}

let apiKey
try {
  apiKey = execFileSync("zenity", ["--password", "--title=Test model endpoint", "--text=Enter the API key"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim()
} catch {
  process.stderr.write("Key entry cancelled. No request was sent.\n")
  process.exitCode = 1
}

if (apiKey) {
  try {
    const response = await fetch(endpoint, {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(20_000),
    })
    process.stdout.write(`HTTP ${response.status} ${response.statusText}\n`)

    if (!response.ok) {
      process.stderr.write("The endpoint rejected the request. Response body was not read or printed.\n")
      process.exitCode = 1
    } else {
      const payload = await response.json()
      const entries = Array.isArray(payload) ? payload : payload?.data
      if (!Array.isArray(entries)) {
        process.stderr.write("The endpoint did not return an OpenAI-compatible model list.\n")
        process.exitCode = 1
      } else {
        const ids = entries.flatMap((entry) => {
          if (typeof entry === "string") return [entry]
          if (entry && typeof entry.id === "string") return [entry.id]
          return []
        })
        process.stdout.write(`Model IDs (${ids.length}):\n${ids.map((id) => `- ${id}`).join("\n")}\n`)
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message.replaceAll(endpoint.href, "[endpoint]") : "Unknown error"
    process.stderr.write(`Request failed: ${message}\n`)
    process.exitCode = 1
  } finally {
    apiKey = ""
  }
}
