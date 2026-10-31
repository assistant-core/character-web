/**
 * Character web server: static app + same-origin session broker.
 *
 *   npm run dev     Vite middleware with hot reload
 *   npm start       serves dist/ (run `npm run build` first)
 */
import { randomUUID } from "node:crypto"
import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { extname, join, normalize, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { RateLimiter, UpstreamError, createVoiceSession, parseSessionBody, readConfig } from "./session.ts"

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)))
const DIST = join(ROOT, "dist")
const DEV = process.argv.includes("--dev")
const PORT = Number(process.env.PORT ?? 3040)
const VISITOR_COOKIE = "ac_character_visitor"
const MAX_BODY_BYTES = 1024

const config = readConfig(process.env)
const perMinute = new RateLimiter(Number(process.env.SESSIONS_PER_MINUTE ?? 6), 60_000)
const perHour = new RateLimiter(Number(process.env.SESSIONS_PER_HOUR ?? 40), 3_600_000)

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
}

const apiSocketOrigin = `${config.apiUrl.protocol === "https:" ? "wss:" : "ws:"}//${config.apiUrl.host}`
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  `connect-src 'self' ${apiSocketOrigin}`,
  "img-src 'self' data:",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join("; ")

const vite = DEV
  ? await (await import("vite")).createServer({ root: ROOT, server: { middlewareMode: true }, appType: "spa" })
  : null

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", "http://localhost")
    if (url.pathname === "/api/session") return await handleSession(request, response)
    if (url.pathname === "/healthz") return send(response, 200, { ok: true })
    if (vite) return vite.middlewares(request, response)
    return await serveStatic(url.pathname, response)
  } catch (error) {
    console.error("request_failed", error instanceof Error ? error.message : error)
    if (!response.headersSent) send(response, 500, { code: "INTERNAL_ERROR" })
  }
})

server.listen(PORT, () => {
  console.log(`assistant-character ${DEV ? "dev" : "prod"} on http://localhost:${PORT} -> ${config.apiUrl.origin}`)
})

function sameHost(origin: string, host: string | string[]): boolean {
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

async function handleSession(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.method !== "POST") return send(response, 405, { code: "METHOD_NOT_ALLOWED" })
  // Other websites may not mint sessions with our key. Browsers always send
  // Origin on a POST; the native app sends none and is held to the same rate
  // limits (a missing Origin proves nothing a client couldn't forge anyway).
  const origin = request.headers.origin
  const host = request.headers["x-forwarded-host"] ?? request.headers.host
  if (origin !== undefined && (!host || !sameHost(origin, host))) return send(response, 403, { code: "FORBIDDEN_ORIGIN" })

  const ip = clientIp(request)
  if (!perMinute.allow(ip) || !perHour.allow(ip)) {
    response.setHeader("Retry-After", "60")
    return send(response, 429, { code: "RATE_LIMITED" })
  }

  const body = parseSessionBody(await readJson(request))
  let visitorId = readCookie(request, VISITOR_COOKIE)
  if (!visitorId || !/^[0-9a-f-]{36}$/.test(visitorId)) {
    visitorId = randomUUID()
    const secure = DEV ? "" : "; Secure"
    response.setHeader(
      "Set-Cookie",
      `${VISITOR_COOKIE}=${visitorId}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict${secure}`,
    )
  }
  try {
    const grant = await createVoiceSession(config, { ...body, visitorId })
    send(response, 201, grant)
  } catch (error) {
    if (error instanceof UpstreamError) {
      console.warn("voice_session_failed", error.status, error.code ?? "-")
      if (error.status === 429) {
        response.setHeader("Retry-After", error.retryAfter ?? "30")
        return send(response, 429, { code: "RATE_LIMITED" })
      }
      return send(response, 502, { code: error.code ?? "UPSTREAM_ERROR" })
    }
    console.warn("voice_session_failed", error instanceof Error ? error.message : error)
    send(response, 502, { code: "UPSTREAM_UNAVAILABLE" })
  }
}

async function serveStatic(pathname: string, response: ServerResponse): Promise<void> {
  const relative = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, "")
  let file = join(DIST, relative)
  if (!file.startsWith(DIST)) return send(response, 404, { code: "NOT_FOUND" })
  let info = await stat(file).catch(() => null)
  if (!info || info.isDirectory()) {
    file = join(DIST, "index.html")
    info = await stat(file).catch(() => null)
    if (!info) return send(response, 404, { code: "NOT_FOUND" })
  }
  const immutable = file.includes(`${join(DIST, "assets")}`)
  response.writeHead(200, {
    "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
    "Content-Length": info.size,
    "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "microphone=(self), camera=()",
  })
  createReadStream(file).pipe(response)
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
  response.end(JSON.stringify(body))
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY_BYTES) return {}
    chunks.push(chunk as Buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")
  } catch {
    return {}
  }
}

function readCookie(request: IncomingMessage, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=")
    if (key === name) return value.join("=")
  }
  return undefined
}

function clientIp(request: IncomingMessage): string {
  // Behind a proxy, trust only the address it appends last.
  if (process.env.TRUST_PROXY === "1") {
    const forwarded = String(request.headers["x-forwarded-for"] ?? "").split(",").at(-1)?.trim()
    if (forwarded) return forwarded
  }
  return request.socket.remoteAddress ?? "unknown"
}
