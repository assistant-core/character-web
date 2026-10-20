/**
 * Gapless playback of streamed PCM16 with an adaptive jitter buffer.
 *
 * Server TTS streams at about real time, so any network hiccup would starve
 * playback. The first chunk of a reply starts after a short lead; every
 * underrun grows the lead for the rest of the session (up to a cap).
 */

const START_LEAD_SECONDS = 0.1
const MAX_LEAD_SECONDS = 0.35
const FADE_SECONDS = 0.004

export interface ScheduledChunk {
  /** AudioContext time the chunk starts playing. */
  start: number
  samples: Float32Array
  sampleRate: number
}

export class StreamPlayer {
  readonly output: GainNode
  private readonly duckGain: GainNode
  private sources = new Set<AudioBufferSourceNode>()
  private nextTime = 0
  private lead = START_LEAD_SECONDS
  private ducked = false
  underruns = 0

  constructor(private readonly context: AudioContext) {
    this.duckGain = context.createGain()
    this.output = context.createGain()
    this.duckGain.connect(this.output)
  }

  /** Queue PCM16 mono audio; returns where it lands on the clock. */
  enqueue(pcm: Int16Array, sampleRate: number): ScheduledChunk {
    const samples = new Float32Array(pcm.length)
    for (let i = 0; i < pcm.length; i++) samples[i] = pcm[i] / 0x8000
    const now = this.context.currentTime
    let start = this.nextTime
    const starved = start < now + 0.01
    if (starved) {
      if (this.nextTime > 0) {
        this.underruns++
        this.lead = Math.min(MAX_LEAD_SECONDS, this.lead + 0.05)
      }
      start = now + this.lead
      // A fresh start after silence: fade in to avoid a click.
      const fade = Math.min(samples.length, Math.round(FADE_SECONDS * sampleRate))
      for (let i = 0; i < fade; i++) samples[i] *= i / fade
    }
    const buffer = this.context.createBuffer(1, samples.length, sampleRate)
    buffer.copyToChannel(samples, 0)
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.connect(this.duckGain)
    source.onended = () => {
      this.sources.delete(source)
      source.disconnect()
    }
    source.start(start)
    this.sources.add(source)
    this.nextTime = start + buffer.duration
    return { start, samples, sampleRate }
  }

  /** Time the queued audio runs out. */
  get endTime(): number {
    return this.nextTime
  }

  get playing(): boolean {
    return this.context.currentTime < this.nextTime
  }

  /** Drop all queued audio now (barge-in), with a short fade to avoid a pop. */
  flush(): number {
    const now = this.context.currentTime
    const gain = this.duckGain.gain
    gain.cancelScheduledValues(now)
    gain.setValueAtTime(gain.value, now)
    gain.linearRampToValueAtTime(0, now + 0.03)
    for (const source of this.sources) {
      try {
        source.stop(now + 0.035)
      } catch {
        // Already stopped.
      }
    }
    this.sources.clear()
    this.nextTime = 0
    this.ducked = false
    gain.setValueAtTime(1, now + 0.05)
    return now
  }

  /** Lower the volume while a possible interruption is confirmed. */
  duck(on: boolean): void {
    if (on === this.ducked) return
    this.ducked = on
    const now = this.context.currentTime
    const gain = this.duckGain.gain
    gain.cancelScheduledValues(now)
    gain.setValueAtTime(gain.value, now)
    gain.linearRampToValueAtTime(on ? 0.25 : 1, now + (on ? 0.06 : 0.2))
  }
}
