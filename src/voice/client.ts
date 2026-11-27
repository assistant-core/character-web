import type { ServerEvent, VoiceSessionGrant } from "./protocol"

export interface VoiceClientHandlers {
  onEvent(event: ServerEvent): void
  /** Output audio, PCM16 mono at the negotiated rate. */
  onAudio(pcm: Int16Array): void
  /**
   * The socket closed; ``code`` is the WebSocket close code and ``errorCode``
   * the last ``error`` event's code, which says why the server closed it.
   */
  onClose(code: number, reason: string, errorCode?: string): void
}

/** Minimal socket surface, so tests can supply a fake. */
export interface SocketLike {
  binaryType: BinaryType
  readyState: number
  bufferedAmount: number
  onopen: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  onerror: ((event: Event) => void) | null
  send(data: string | ArrayBuffer): void
  close(code?: number, reason?: string): void
}

const OPEN = 1
/** Past this much unsent data the network is behind; drop mic frames. */
const MAX_BUFFERED_BYTES = 64 * 1024

/**
 * One public voice WebSocket. Sends ``session.start`` with the single-use
 * token, opens continuous input, and turns frames into typed events.
 */
export class VoiceClient {
  private socket: SocketLike | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  /** Audio may flow only after ``input_audio.start``. */
  private inputOpen = false
  droppedFrames = 0

  constructor(
    private readonly handlers: VoiceClientHandlers,
    private readonly createSocket: (url: string) => SocketLike = (url) => new WebSocket(url),
  ) {}

  /** Resolves once the server sends ``session.created``. */
  connect(grant: VoiceSessionGrant, conversationId?: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = this.createSocket(grant.websocket_url)
      this.socket = socket
      socket.binaryType = "arraybuffer"
      let created = false
      let errorCode: string | undefined
      socket.onopen = () => {
        socket.send(
          JSON.stringify({
            type: "session.start",
            token: grant.token,
            ...(conversationId ? { conversation_id: conversationId } : {}),
          }),
        )
      }
      socket.onmessage = (message) => {
        if (message.data instanceof ArrayBuffer) {
          this.handlers.onAudio(new Int16Array(message.data, 0, message.data.byteLength >> 1))
          return
        }
        let event: ServerEvent
        try {
          event = JSON.parse(String(message.data)) as ServerEvent
        } catch {
          return
        }
        // The server sends an error event before it closes for a reason.
        if (event.type === "error") errorCode = event.error?.code
        if (event.type === "session.created" && !created) {
          created = true
          this.send({ type: "input_audio.start" })
          this.inputOpen = true
          this.pingTimer = setInterval(() => this.send({ type: "ping" }), 25_000)
          resolve()
        }
        this.handlers.onEvent(event)
      }
      socket.onerror = () => {
        // onclose follows with the code.
      }
      socket.onclose = (event) => {
        this.stopPing()
        this.inputOpen = false
        this.socket = null
        if (!created) reject(new VoiceConnectError(event.code, event.reason, errorCode))
        this.handlers.onClose(event.code, event.reason, errorCode)
      }
    })
  }

  /** Session started and continuous input open. */
  get connected(): boolean {
    return this.inputOpen && this.socket?.readyState === OPEN
  }

  sendAudio(pcm: ArrayBuffer): void {
    const socket = this.socket
    if (!socket || !this.inputOpen || socket.readyState !== OPEN) return
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.droppedFrames++
      return
    }
    socket.send(pcm)
  }

  sendText(text: string): void {
    this.send({ type: "input_text.create", text })
  }

  cancelResponse(): void {
    this.send({ type: "response.cancel" })
  }

  close(): void {
    this.stopPing()
    this.inputOpen = false
    const socket = this.socket
    this.socket = null
    if (socket && socket.readyState <= OPEN) socket.close(1000, "client_closed")
  }

  private send(event: Record<string, unknown>): void {
    if (this.socket?.readyState === OPEN) this.socket.send(JSON.stringify(event))
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer)
    this.pingTimer = null
  }
}

export class VoiceConnectError extends Error {
  constructor(
    readonly code: number,
    readonly reason: string,
    /** The server's error code, such as ``RATE_LIMITED``, when it sent one. */
    readonly errorCode?: string,
  ) {
    super(`Voice connection closed (${code})`)
  }
}
