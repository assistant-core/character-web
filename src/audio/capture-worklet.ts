/**
 * Microphone AudioWorklet: anti-alias, resample to 16 kHz, and post 40 ms
 * PCM16 frames stamped with the AudioContext time of their first sample.
 *
 * 40 ms keeps the socket at 25 frames per second, well under the public voice
 * API's 50 events per second.
 */

declare const sampleRate: number
declare const currentTime: number
declare function registerProcessor(name: string, processor: unknown): void
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}

const TARGET_RATE = 16000
const FRAME_SAMPLES = 640

/** Biquad low-pass (RBJ cookbook), Direct Form I. */
class LowPass {
  private x1 = 0
  private x2 = 0
  private y1 = 0
  private y2 = 0
  private readonly b0: number
  private readonly b1: number
  private readonly b2: number
  private readonly a1: number
  private readonly a2: number

  constructor(rate: number, cutoff: number, q: number) {
    const w = (2 * Math.PI * cutoff) / rate
    const alpha = Math.sin(w) / (2 * q)
    const cos = Math.cos(w)
    const a0 = 1 + alpha
    this.b0 = (1 - cos) / 2 / a0
    this.b1 = (1 - cos) / a0
    this.b2 = (1 - cos) / 2 / a0
    this.a1 = (-2 * cos) / a0
    this.a2 = (1 - alpha) / a0
  }

  process(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2
    this.x2 = this.x1
    this.x1 = x
    this.y2 = this.y1
    this.y1 = y
    return y
  }
}

class CaptureProcessor extends AudioWorkletProcessor {
  private readonly step = sampleRate / TARGET_RATE
  // Two cascaded Butterworth sections: 4th order at 7 kHz.
  private readonly filters =
    sampleRate > TARGET_RATE ? [new LowPass(sampleRate, 7000, 0.5412), new LowPass(sampleRate, 7000, 1.3066)] : []
  private position = 0 // fractional read position into the filtered stream
  private previous = 0
  private frame = new Int16Array(FRAME_SAMPLES)
  private filled = 0
  private frameStart = 0
  private energy = 0

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0]
    if (!input) return true
    for (let i = 0; i < input.length; i++) {
      let x = input[i]
      for (const filter of this.filters) x = filter.process(x)
      // Emit every output sample whose position falls inside (i-1, i].
      while (this.position <= 1) {
        const value = this.previous + (x - this.previous) * this.position
        if (this.filled === 0) this.frameStart = currentTime + (i - 1 + this.position) / sampleRate
        const clamped = Math.max(-1, Math.min(1, value))
        this.frame[this.filled++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff
        this.energy += clamped * clamped
        if (this.filled === FRAME_SAMPLES) this.flush()
        this.position += this.step
      }
      this.position -= 1
      this.previous = x
    }
    return true
  }

  private flush(): void {
    const rms = Math.sqrt(this.energy / FRAME_SAMPLES)
    const pcm = this.frame.buffer
    this.port.postMessage({ pcm, time: this.frameStart, rms }, [pcm])
    this.frame = new Int16Array(FRAME_SAMPLES)
    this.filled = 0
    this.energy = 0
  }
}

registerProcessor("assistant-character-capture", CaptureProcessor)
