import { REST_MOUTH, type MouthShape } from "./mouth"

interface Keyframe {
  time: number
  shape: MouthShape
}

/**
 * Mouth keyframes on the AudioContext clock.
 *
 * Audio is analyzed when it arrives, before it plays, so the renderer can
 * look slightly ahead: lips move before the sound they make, as in real
 * speech, and nothing lags behind the audio.
 */
export class MouthTimeline {
  private frames: Keyframe[] = []

  add(time: number, shape: MouthShape): void {
    const last = this.frames[this.frames.length - 1]
    if (last && time <= last.time) {
      // Late audio rescheduled earlier than queued frames: drop the overlap.
      this.clearFrom(time)
    }
    this.frames.push({ time, shape })
  }

  /** Drop everything from ``time`` on, e.g. when playback is flushed. */
  clearFrom(time: number): void {
    let index = this.frames.length
    while (index > 0 && this.frames[index - 1].time >= time) index--
    this.frames.length = index
  }

  clear(): void {
    this.frames.length = 0
  }

  /** Time of the last keyframe, or 0. */
  get end(): number {
    return this.frames.length ? this.frames[this.frames.length - 1].time : 0
  }

  /**
   * Interpolated shape at ``time``. Outside the queued audio, or across a
   * gap longer than ``maxGap`` seconds, the mouth rests.
   */
  sample(time: number, maxGap = 0.05): MouthShape {
    this.prune(time - 1)
    const frames = this.frames
    if (!frames.length || time < frames[0].time - maxGap || time > frames[frames.length - 1].time + maxGap) {
      return REST_MOUTH
    }
    let lo = 0
    let hi = frames.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (frames[mid].time <= time) lo = mid
      else hi = mid
    }
    const a = frames[lo]
    const b = frames[hi]
    if (time <= a.time) return a.shape
    if (time >= b.time) return b.shape
    if (b.time - a.time > maxGap) return REST_MOUTH
    const u = (time - a.time) / (b.time - a.time)
    const mix = (x: number, y: number) => x + (y - x) * u
    return {
      open: mix(a.shape.open, b.shape.open),
      spread: mix(a.shape.spread, b.shape.spread),
      teeth: mix(a.shape.teeth, b.shape.teeth),
      energy: mix(a.shape.energy, b.shape.energy),
      rms: mix(a.shape.rms, b.shape.rms),
    }
  }

  /** Loudest playback RMS between ``from`` and ``to`` (the echo reference). */
  peakRms(from: number, to: number): number {
    let peak = 0
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const frame = this.frames[i]
      if (frame.time < from) break
      if (frame.time <= to && frame.shape.rms > peak) peak = frame.shape.rms
    }
    return peak
  }

  private prune(before: number): void {
    let drop = 0
    while (drop < this.frames.length - 2 && this.frames[drop + 1].time < before) drop++
    if (drop > 64) this.frames.splice(0, drop)
  }
}
