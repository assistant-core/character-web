/**
 * Mints a public voice session with the server-held developer API key.
 * The browser only ever sees the single-use session token.
 */

export interface BrokerConfig {
  apiUrl: URL
  apiKey: string
}

export interface SessionRequest {
  mode: "standard" | "realtime"
  visitorId: string
}

export class UpstreamError extends Error {
  readonly status: number
  readonly code: string | undefined
  readonly retryAfter: string | null

  constructor(status: number, code: string | undefined, retryAfter: string | null) {
    super(`Voice session upstream failed with status ${status}`)
    this.status = status
    this.code = code
    this.retryAfter = retryAfter
  }
}

const TIMEOUT_MS = 8000
const SESSION_SECONDS = 10 * 60

export function readConfig(env: NodeJS.ProcessEnv): BrokerConfig {
  const rawUrl = env.ASSISTANTCORE_API_URL
  const apiKey = env.ASSISTANTCORE_API_KEY
  if (!rawUrl || !apiKey) {
    throw new Error("Set ASSISTANTCORE_API_URL and ASSISTANTCORE_API_KEY (a key with the voice:connect scope)")
  }
  const apiUrl = new URL(rawUrl)
  if (!["http:", "https:"].includes(apiUrl.protocol) || apiUrl.username || apiUrl.password) {
    throw new Error("ASSISTANTCORE_API_URL must be a plain http(s) URL")
  }
  if (env.NODE_ENV === "production" && apiUrl.protocol !== "https:") {
    throw new Error("ASSISTANTCORE_API_URL must use https in production")
  }
  return { apiUrl, apiKey }
}

/** Parse the browser's request body; anything unexpected falls back to defaults. */
export function parseSessionBody(body: unknown): Pick<SessionRequest, "mode"> {
  const value = (body && typeof body === "object" ? body : {}) as Record<string, unknown>
  return {
    mode: value.mode === "realtime" ? "realtime" : "standard",
  }
}

export async function createVoiceSession(config: BrokerConfig, request: SessionRequest): Promise<unknown> {
  const url = new URL("v1/voice/sessions", config.apiUrl.toString().replace(/\/?$/, "/"))
  const standard = request.mode === "standard"
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      external_user_id: `character:${request.visitorId}`,
      mode: request.mode,
      // The server hears where turns end, so the visitor never presses to talk.
      turn_detection: "server_vad",
      max_session_seconds: SESSION_SECONDS,
      input_audio_format: { codec: "pcm_s16le", sample_rate_hz: 16000, channels: 1 },
      output_audio_format: { codec: "pcm_s16le", sample_rate_hz: 24000, channels: 1 },
      // Emotion events are a standard-mode feature. No language override: the
      // session speaks and listens in the assistant's configured language.
      ...(standard ? { emotion: true } : {}),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))) as { code?: string }
    throw new UpstreamError(response.status, error.code, response.headers.get("retry-after"))
  }
  const grant = (await response.json()) as Record<string, unknown>
  if (typeof grant.token !== "string" || typeof grant.websocket_url !== "string") {
    throw new UpstreamError(502, "INVALID_UPSTREAM_RESPONSE", null)
  }
  return {
    id: grant.id,
    model: grant.model,
    token: grant.token,
    expires_at: grant.expires_at,
    websocket_url: grant.websocket_url,
  }
}

/** Fixed-window limiter per key (client IP). */
export class RateLimiter {
  private readonly hits = new Map<string, { start: number; count: number }>()
  private readonly limit: number
  private readonly windowMs: number

  constructor(limit: number, windowMs: number) {
    this.limit = limit
    this.windowMs = windowMs
  }

  allow(key: string, now = Date.now()): boolean {
    const entry = this.hits.get(key)
    if (!entry || now - entry.start >= this.windowMs) {
      this.hits.set(key, { start: now, count: 1 })
      if (this.hits.size > 10_000) this.sweep(now)
      return true
    }
    entry.count++
    return entry.count <= this.limit
  }

  private sweep(now: number): void {
    for (const [key, entry] of this.hits) if (now - entry.start >= this.windowMs) this.hits.delete(key)
  }
}
