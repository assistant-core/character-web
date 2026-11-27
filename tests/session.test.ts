import { afterEach, describe, expect, it, vi } from "vitest"

import { createVoiceSession } from "../server/session"

const CONFIG = { apiUrl: new URL("https://api.example.com"), apiKey: "key" }
const GRANT = { id: "sess_1", model: "m", token: "tok", expires_at: "", websocket_url: "wss://api.example.com/v1/voice" }

/** The body the broker posts to /v1/voice/sessions for ``mode``. */
async function postedBody(mode: "standard" | "realtime"): Promise<Record<string, unknown>> {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(GRANT), { status: 201 }))
  vi.stubGlobal("fetch", fetchMock)
  await createVoiceSession(CONFIG, { mode, visitorId: "v1" })
  const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit]
  expect(String(url)).toBe("https://api.example.com/v1/voice/sessions")
  return JSON.parse(String(init.body))
}

afterEach(() => vi.unstubAllGlobals())

describe("createVoiceSession", () => {
  // The platform accepts only these values (CreateVoiceSessionRequest).
  it.each(["standard", "realtime"] as const)("asks for server-detected turns in %s mode", async (mode) => {
    const body = await postedBody(mode)
    expect(["manual", "server_vad"]).toContain(body.turn_detection)
    expect(body.turn_detection).toBe("server_vad")
  })

  it("asks for emotion events in standard mode only", async () => {
    expect((await postedBody("standard")).emotion).toBe(true)
    // The platform rejects emotion with realtime.
    expect(await postedBody("realtime")).not.toHaveProperty("emotion")
  })
})
