import workletUrl from "./capture-worklet.ts?worker&url"

export interface MicFrame {
  /** 40 ms of 16 kHz mono PCM16. */
  pcm: ArrayBuffer
  /** AudioContext time of the first sample. */
  time: number
  /** RMS of the frame, 0..1 full scale. */
  rms: number
}

export type CaptureErrorCode = "unsupported_browser" | "microphone_denied" | "device_missing"

export class CaptureError extends Error {
  constructor(readonly code: CaptureErrorCode) {
    super(code)
  }
}

/**
 * Microphone input with the browser's echo canceller, noise suppressor and
 * gain control. Runs on the shared AudioContext so frame timestamps share a
 * clock with playback, which the echo gate relies on.
 */
export class MicCapture {
  private stream: MediaStream | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private node: AudioWorkletNode | null = null
  private sink: GainNode | null = null
  private muted = false

  constructor(
    private readonly context: AudioContext,
    private readonly onFrame: (frame: MicFrame) => void,
    private readonly onEnded: () => void,
  ) {}

  async start(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") {
      throw new CaptureError("unsupported_browser")
    }
    try {
      await this.context.audioWorklet.addModule(workletUrl)
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
    } catch (error) {
      this.stop()
      if (error instanceof DOMException) {
        if (error.name === "NotAllowedError" || error.name === "SecurityError") {
          throw new CaptureError("microphone_denied")
        }
        if (error.name === "NotFoundError" || error.name === "OverconstrainedError") {
          throw new CaptureError("device_missing")
        }
      }
      throw error
    }
    for (const track of this.stream.getAudioTracks()) track.onended = this.onEnded
    this.source = this.context.createMediaStreamSource(this.stream)
    this.node = new AudioWorkletNode(this.context, "assistant-character-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: "explicit",
    })
    this.node.port.onmessage = (event: MessageEvent<MicFrame>) => {
      const frame = event.data
      this.onFrame(this.muted ? { ...frame, pcm: new ArrayBuffer(frame.pcm.byteLength), rms: 0 } : frame)
    }
    // Safari only pulls worklets that reach the destination: route through
    // a muted gain.
    this.sink = this.context.createGain()
    this.sink.gain.value = 0
    this.source.connect(this.node)
    this.node.connect(this.sink).connect(this.context.destination)
  }

  /** Muted capture keeps sending silence, so server VAD can close a turn. */
  setMuted(muted: boolean): void {
    this.muted = muted
  }

  get isMuted(): boolean {
    return this.muted
  }

  stop(): void {
    if (this.node) {
      this.node.port.onmessage = null
      this.node.disconnect()
    }
    this.source?.disconnect()
    this.sink?.disconnect()
    for (const track of this.stream?.getTracks() ?? []) {
      track.onended = null
      track.stop()
    }
    this.stream = null
    this.source = null
    this.node = null
    this.sink = null
  }
}
