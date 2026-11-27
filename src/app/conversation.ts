import { CaptureError, MicCapture, type MicFrame } from "../audio/capture"
import { EchoGate } from "../audio/echo-gate"
import { StreamPlayer } from "../audio/player"
import type { CharacterState } from "../character/behavior"
import { emotionFromText } from "../character/expressions"
import { SpeechFeatureAnalyzer } from "../lipsync/features"
import { MouthMapper, REST_MOUTH, type MouthShape } from "../lipsync/mouth"
import { MouthTimeline } from "../lipsync/timeline"
import { VoiceClient, VoiceConnectError } from "../voice/client"
import type { Emotion, ServerEvent, VoiceSessionGrant } from "../voice/protocol"

export type VoiceMode = "standard" | "realtime"
export type ConversationStatus = "idle" | "connecting" | "live" | "ended"

export type ConversationErrorCode =
  | "microphone_denied"
  | "device_missing"
  | "unsupported_browser"
  | "session_failed"
  | "rate_limited"
  | "connection_lost"
  | "server_error"

export interface Caption {
  role: "assistant" | "user"
  text: string
}

export interface ConversationCallbacks {
  onStatus(status: ConversationStatus, error?: ConversationErrorCode): void
  onCaption(caption: Caption): void
  onEmotion(emotion: Emotion, seconds: number): void
  /** A recoverable problem worth telling the user about (no speech heard...). */
  onNotice(code: ConversationErrorCode): void
}

export interface ConversationOptions {
  /** Same-origin broker that mints a voice session with the server-held API key. */
  sessionEndpoint: string
  mode: VoiceMode
}

const OUTPUT_RATE = 24000
/** Lips lead the sound slightly, as in natural speech. */
const VISUAL_LEAD_SECONDS = 0.045
/** Duck time before an unconfirmed barge-in is treated as a false alarm. */
const BARGE_IN_CONFIRM_MS = 900

/**
 * One voice call: microphone, playback, lip-sync analysis and the public
 * voice socket. The render loop polls ``state``, ``mouth()`` and ``micLevel``.
 */
export class Conversation {
  status: ConversationStatus = "idle"
  /** Smoothed user microphone level, 0..1. */
  micLevel = 0

  private context: AudioContext | null = null
  private capture: MicCapture | null = null
  private player: StreamPlayer | null = null
  private readonly client: VoiceClient
  private readonly analyzer = new SpeechFeatureAnalyzer(OUTPUT_RATE)
  private readonly mapper = new MouthMapper()
  private readonly timeline = new MouthTimeline()
  private readonly gate = new EchoGate()
  private dropOutput = false
  private userSpeaking = false
  /** waiting: reply expected, nothing queued; playing: reply audio queued. */
  private reply: "none" | "waiting" | "playing" = "none"
  private replyStart = Infinity
  private replyDone = false
  private captions: Array<{ time: number; text: string }> = []
  private serverEmotion = false
  private bargeInTimer: ReturnType<typeof setTimeout> | null = null
  /** Bookkeeping runs on a timer: rendering stops in background tabs. */
  private ticker: ReturnType<typeof setInterval> | null = null
  private closing = false

  constructor(
    private readonly options: ConversationOptions,
    private readonly callbacks: ConversationCallbacks,
  ) {
    this.client = new VoiceClient({
      onEvent: (event) => this.handleEvent(event),
      onAudio: (pcm) => this.handleAudio(pcm),
      onClose: (code, _reason, errorCode) => this.handleClose(code, errorCode),
    })
  }

  /** Call from a user gesture: it unlocks audio and asks for the microphone. */
  async start(): Promise<void> {
    if (this.status !== "idle") return
    // Created synchronously inside the gesture so autoplay policies allow it.
    const context = new AudioContext({ latencyHint: "interactive" })
    this.context = context
    void context.resume()
    this.setStatus("connecting")
    this.player = new StreamPlayer(context)
    this.player.output.connect(context.destination)
    this.capture = new MicCapture(
      context,
      (frame) => this.handleMicFrame(frame),
      () => this.fail("device_missing"),
    )
    try {
      const [grant] = await Promise.all([this.requestSession(), this.capture.start()])
      if (this.closing) return
      await context.resume()
      await this.client.connect(grant)
      if (this.closing) return
      this.ticker = setInterval(() => this.tick(), 40)
      this.setStatus("live")
    } catch (error) {
      if (this.closing) return
      if (error instanceof CaptureError) this.fail(error.code)
      else if (error instanceof SessionError) this.fail(error.code)
      else if (error instanceof VoiceConnectError) this.fail(refusalError(error.errorCode))
      else this.fail("server_error")
    }
  }

  stop(): void {
    if (this.closing) return
    this.closing = true
    this.client.close()
    this.teardown()
    this.setStatus("ended")
  }

  setMuted(muted: boolean): void {
    this.capture?.setMuted(muted)
  }

  /** Character state from the conversation and what is audible right now. */
  get state(): CharacterState {
    if (this.status === "idle" || this.status === "ended") return "idle"
    if (this.status === "connecting") return "connecting"
    if (this.userSpeaking) return "hearing"
    if (this.reply === "waiting") return "thinking"
    if (this.reply === "playing") return this.audibleTime() >= this.replyStart - 0.05 ? "speaking" : "thinking"
    return "listening"
  }

  /** Lip-sync shape for the audio reaching the listener's ears now. */
  mouth(): MouthShape {
    if (!this.context) return REST_MOUTH
    return this.timeline.sample(this.audibleTime() + VISUAL_LEAD_SECONDS)
  }

  /** Release captions whose audio is now audible and close finished replies. */
  private tick(): void {
    const now = this.audibleTime()
    while (this.captions.length && this.captions[0].time <= now) {
      const caption = this.captions.shift()!
      this.callbacks.onCaption({ role: "assistant", text: caption.text })
      if (!this.serverEmotion) {
        const cue = emotionFromText(caption.text)
        if (cue) this.callbacks.onEmotion(cue, 3)
      }
    }
    // Pauses between sentences stay "speaking"; the reply ends once the
    // server is done and the queued audio has played out.
    if (this.reply === "playing" && this.replyDone && now > (this.player?.endTime ?? 0)) this.endReply()
  }

  private endReply(): void {
    this.reply = "none"
    this.replyStart = Infinity
    this.replyDone = false
  }

  /** Context time of the sample leaving the speakers now. */
  private audibleTime(): number {
    const context = this.context
    if (!context) return 0
    return context.currentTime - (context.outputLatency || context.baseLatency || 0)
  }

  private async requestSession(): Promise<VoiceSessionGrant> {
    let response: Response
    try {
      response = await fetch(this.options.sessionEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: this.options.mode }),
      })
    } catch {
      throw new SessionError("session_failed")
    }
    if (response.status === 429) throw new SessionError("rate_limited")
    if (!response.ok) throw new SessionError("session_failed")
    return (await response.json()) as VoiceSessionGrant
  }

  private handleMicFrame(frame: MicFrame): void {
    const level = Math.min(1, Math.max(0, (20 * Math.log10(frame.rms + 1e-6) + 55) / 40))
    this.micLevel += (level - this.micLevel) * (level > this.micLevel ? 0.5 : 0.15)
    if (!this.client.connected) return
    const reference = this.timeline.peakRms(frame.time - 0.35, frame.time)
    const decision = this.gate.process(frame.pcm, frame.rms, reference, frame.time)
    for (const pcm of decision.send) this.client.sendAudio(pcm)
    if (decision.bargeIn && this.player?.playing) {
      // Soft interruption: duck now, cut when the server hears speech.
      this.player.duck(true)
      if (this.bargeInTimer) clearTimeout(this.bargeInTimer)
      this.bargeInTimer = setTimeout(() => this.player?.duck(false), BARGE_IN_CONFIRM_MS)
    }
  }

  private handleAudio(pcm: Int16Array): void {
    if (this.dropOutput || !this.player) return
    const chunk = this.player.enqueue(pcm, OUTPUT_RATE)
    if (this.reply !== "playing") {
      this.reply = "playing"
      this.replyStart = chunk.start
    }
    for (const frame of this.analyzer.push(chunk.samples)) {
      this.timeline.add(chunk.start + frame.offset, this.mapper.map(frame))
    }
  }

  private handleEvent(event: ServerEvent): void {
    switch (event.type) {
      case "input_audio.speech_started":
        this.interrupt()
        this.userSpeaking = true
        break
      case "input_audio.speech_stopped":
        this.userSpeaking = false
        this.reply = "waiting"
        this.replyDone = false
        break
      case "transcript.completed":
        this.callbacks.onCaption({ role: "user", text: event.transcript })
        break
      case "response.emotion":
        this.serverEmotion = true
        this.callbacks.onEmotion(event.emotion, 6)
        break
      case "output_audio.started":
        this.dropOutput = false
        if (this.reply !== "playing") this.reply = "waiting"
        this.replyDone = false
        this.analyzer.reset()
        this.mapper.reset()
        break
      case "output_audio.sentence_start": {
        const text = stripEmoji(event.display_text ?? event.text)
        if (text) this.captions.push({ time: Math.max(this.player?.endTime ?? 0, this.audibleTime()), text })
        break
      }
      case "response.completed":
        if (event.status === "cancelled") {
          this.interrupt()
        } else if (this.reply === "playing") {
          this.replyDone = true
        } else {
          // Nothing was spoken (tool-only or failed reply).
          this.endReply()
        }
        this.serverEmotion = false
        break
      case "error":
        if (event.error.code === "UPSTREAM_UNAVAILABLE") this.callbacks.onNotice("server_error")
        break
    }
  }

  /** The user talked over the reply: stop it at once, forget queued audio. */
  private interrupt(): void {
    if (this.bargeInTimer) clearTimeout(this.bargeInTimer)
    this.bargeInTimer = null
    const flushedAt = this.player?.flush() ?? 0
    this.timeline.clearFrom(flushedAt)
    this.captions = []
    this.dropOutput = true
    this.endReply()
  }

  private handleClose(code: number, errorCode?: string): void {
    if (this.closing) return
    this.closing = true
    this.teardown()
    this.setStatus("ended", this.status === "connecting" ? refusalError(errorCode) : endError(code, errorCode))
  }

  private fail(code: ConversationErrorCode): void {
    if (this.closing) return
    this.closing = true
    this.client.close()
    this.teardown()
    this.setStatus("ended", code)
  }

  private teardown(): void {
    if (this.bargeInTimer) clearTimeout(this.bargeInTimer)
    if (this.ticker) clearInterval(this.ticker)
    this.capture?.stop()
    this.player?.flush()
    this.timeline.clear()
    const context = this.context
    this.context = null
    if (context && context.state !== "closed") void context.close()
  }

  private setStatus(status: ConversationStatus, error?: ConversationErrorCode): void {
    this.status = status
    this.callbacks.onStatus(status, error)
  }
}

class SessionError extends Error {
  constructor(readonly code: ConversationErrorCode) {
    super(code)
  }
}

/** Why the server refused to start the session. */
export function refusalError(errorCode?: string): ConversationErrorCode {
  // Every open connection of the shared API key is in use.
  return errorCode === "RATE_LIMITED" ? "rate_limited" : "session_failed"
}

/**
 * Why a live session ended, or nothing for a normal end: the client or server
 * closed it (1000), or it reached its idle or duration limit (1008).
 */
export function endError(code: number, errorCode?: string): ConversationErrorCode | undefined {
  if (code === 1000) return undefined
  if (code === 1008 && (!errorCode || errorCode === "IDLE_TIMEOUT" || errorCode === "SESSION_DURATION_EXCEEDED")) {
    return undefined
  }
  // Out of credits, or an event or byte rate limit after a network stall.
  if (errorCode === "INSUFFICIENT_CREDITS") return "session_failed"
  return "connection_lost"
}

function stripEmoji(text: string): string {
  return text.replace(/\p{Extended_Pictographic}️?/gu, "").replace(/\s+/g, " ").trim()
}
