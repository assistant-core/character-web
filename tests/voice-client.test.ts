import { describe, expect, it } from "vitest"

import { endError, refusalError } from "../src/app/conversation"
import { VoiceClient, VoiceConnectError, type SocketLike } from "../src/voice/client"
import type { ServerEvent } from "../src/voice/protocol"

class FakeSocket implements SocketLike {
  binaryType: BinaryType = "blob"
  readyState = 0
  bufferedAmount = 0
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  sent: Array<string | ArrayBuffer> = []

  send(data: string | ArrayBuffer): void {
    this.sent.push(data)
  }
  close(code = 1000): void {
    this.readyState = 3
    this.onclose?.({ code, reason: "" } as CloseEvent)
  }
  open(): void {
    this.readyState = 1
    this.onopen?.(new Event("open"))
  }
  receive(data: unknown): void {
    this.onmessage?.({ data: data instanceof ArrayBuffer ? data : JSON.stringify(data) } as MessageEvent)
  }
  json(): Array<Record<string, unknown>> {
    return this.sent.filter((d): d is string => typeof d === "string").map((d) => JSON.parse(d))
  }
}

const GRANT = { id: "sess_1", model: "m", token: "tok", expires_at: "", websocket_url: "ws://test/v1/voice" }

function setup() {
  const socket = new FakeSocket()
  const events: ServerEvent[] = []
  const audio: Int16Array[] = []
  const closes: number[] = []
  const client = new VoiceClient(
    { onEvent: (e) => events.push(e), onAudio: (a) => audio.push(a), onClose: (code) => closes.push(code) },
    () => socket,
  )
  return { socket, client, events, audio, closes }
}

describe("VoiceClient", () => {
  it("starts the session, then opens continuous input", async () => {
    const { socket, client } = setup()
    const connected = client.connect(GRANT, "conv-1")
    socket.open()
    expect(socket.json()).toEqual([{ type: "session.start", token: "tok", conversation_id: "conv-1" }])
    socket.receive({ type: "session.created", sequence: 1, session_id: "sess_1" })
    await connected
    expect(socket.json().at(-1)).toEqual({ type: "input_audio.start" })
    expect(socket.binaryType).toBe("arraybuffer")
    client.close()
  })

  it("holds microphone audio until input is open", async () => {
    const { socket, client } = setup()
    const connected = client.connect(GRANT)
    socket.open()
    client.sendAudio(new ArrayBuffer(1280))
    expect(socket.sent.filter((d) => d instanceof ArrayBuffer)).toHaveLength(0)
    socket.receive({ type: "session.created", sequence: 1, session_id: "sess_1" })
    await connected
    client.sendAudio(new ArrayBuffer(1280))
    expect(socket.sent.filter((d) => d instanceof ArrayBuffer)).toHaveLength(1)
    client.close()
  })

  it("drops audio frames when the socket is backed up", async () => {
    const { socket, client } = setup()
    const connected = client.connect(GRANT)
    socket.open()
    socket.receive({ type: "session.created", sequence: 1, session_id: "sess_1" })
    await connected
    socket.bufferedAmount = 1_000_000
    client.sendAudio(new ArrayBuffer(1280))
    expect(client.droppedFrames).toBe(1)
    client.close()
  })

  it("decodes binary output audio as PCM16", async () => {
    const { socket, client, audio } = setup()
    const connected = client.connect(GRANT)
    socket.open()
    socket.receive({ type: "session.created", sequence: 1, session_id: "sess_1" })
    await connected
    socket.receive(new Int16Array([1, -2, 3]).buffer)
    expect(Array.from(audio[0])).toEqual([1, -2, 3])
    client.close()
  })

  it("rejects when the server closes before the session starts", async () => {
    const { socket, client, closes } = setup()
    const connected = client.connect(GRANT)
    socket.open()
    socket.close(1008)
    await expect(connected).rejects.toBeInstanceOf(VoiceConnectError)
    expect(closes).toEqual([1008])
  })

  it("reports the server's error code with a refusal", async () => {
    const { socket, client } = setup()
    const connected = client.connect(GRANT)
    socket.open()
    socket.receive({ type: "error", sequence: 1, error: { code: "RATE_LIMITED", message: "", retryable: true } })
    socket.close(1008)
    await expect(connected).rejects.toMatchObject({ code: 1008, errorCode: "RATE_LIMITED" })
  })

  it("reports the server's error code when a live session closes", async () => {
    const { socket } = setup()
    const codes: Array<string | undefined> = []
    const live = new VoiceClient(
      { onEvent: () => {}, onAudio: () => {}, onClose: (_code, _reason, errorCode) => codes.push(errorCode) },
      () => socket,
    )
    const connected = live.connect(GRANT)
    socket.open()
    socket.receive({ type: "session.created", sequence: 1, session_id: "sess_1" })
    await connected
    socket.receive({ type: "error", sequence: 2, error: { code: "IDLE_TIMEOUT", message: "", retryable: false } })
    socket.close(1008)
    expect(codes).toEqual(["IDLE_TIMEOUT"])
  })
})

describe("close reasons", () => {
  it("tells a busy service from other refusals", () => {
    expect(refusalError("RATE_LIMITED")).toBe("rate_limited")
    expect(refusalError("INVALID_SESSION_TOKEN")).toBe("session_failed")
    expect(refusalError(undefined)).toBe("session_failed")
  })

  it("treats normal ends and session limits as no error", () => {
    expect(endError(1000)).toBeUndefined()
    expect(endError(1008, "IDLE_TIMEOUT")).toBeUndefined()
    expect(endError(1008, "SESSION_DURATION_EXCEEDED")).toBeUndefined()
  })

  it("reports a session the server cut off", () => {
    expect(endError(1008, "EVENT_RATE_EXCEEDED")).toBe("connection_lost")
    expect(endError(1008, "INSUFFICIENT_CREDITS")).toBe("session_failed")
    expect(endError(1006)).toBe("connection_lost")
  })
})
