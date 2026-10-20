/**
 * Acoustic features for audio-driven lip sync.
 *
 * Every 10 ms of speech gets loudness, voicing, the first two formants and a
 * high-frequency ratio. Formants come from linear prediction (LPC): F1 tracks
 * jaw opening and F2 tracks lip spreading versus rounding, so the mapping is
 * language independent and works for Vietnamese tones and English alike.
 */

export interface SpeechFrame {
  /** Offset of the frame centre from the start of the pushed chunk, in seconds. */
  offset: number
  /** Root mean square amplitude, 0..1 full scale. */
  rms: number
  /** Normalized autocorrelation peak in the pitch range, 0..1. */
  voicing: number
  /** First formant in Hz, or 0 when it could not be found. */
  f1: number
  /** Second formant in Hz, or 0 when it could not be found. */
  f2: number
  /** Energy of the differentiated signal over twice the signal energy, 0..1+. */
  hf: number
}

const HOP_SECONDS = 0.01
const WINDOW_SECONDS = 0.025
const LPC_ORDER = 12
const SILENCE_RMS = 0.004

/** Streaming analyzer: push PCM chunks, get one frame per 10 ms hop. */
export class SpeechFeatureAnalyzer {
  private readonly hop: number
  private readonly window: number
  private readonly lpcRate: number
  private readonly hamming: Float32Array
  private carry = new Float32Array(0)

  constructor(readonly sampleRate: number) {
    this.hop = Math.round(sampleRate * HOP_SECONDS)
    this.window = Math.round(sampleRate * WINDOW_SECONDS)
    // LPC runs on a half-rate copy above 16 kHz, so 12 poles cover 0..6 kHz.
    this.lpcRate = sampleRate > 16000 ? sampleRate / 2 : sampleRate
    const lpcWindow = this.lpcLength()
    this.hamming = new Float32Array(lpcWindow)
    for (let i = 0; i < lpcWindow; i++) {
      this.hamming[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (lpcWindow - 1))
    }
  }

  /** Forget buffered samples, e.g. when a new response starts. */
  reset(): void {
    this.carry = new Float32Array(0)
  }

  /**
   * Analyze ``samples`` (float, -1..1). Frames that straddle the previous
   * chunk report a negative offset, so callers can place every frame on the
   * playback clock from the chunk's start time alone.
   */
  push(samples: Float32Array): SpeechFrame[] {
    const carried = this.carry.length
    const buffer = new Float32Array(carried + samples.length)
    buffer.set(this.carry, 0)
    buffer.set(samples, carried)
    const frames: SpeechFrame[] = []
    let start = 0
    while (start + this.window <= buffer.length) {
      const centre = start + this.window / 2 - carried
      frames.push(this.analyze(buffer.subarray(start, start + this.window), centre / this.sampleRate))
      start += this.hop
    }
    this.carry = buffer.slice(start)
    return frames
  }

  private lpcLength(): number {
    return this.lpcRate === this.sampleRate ? this.window : Math.floor(this.window / 2)
  }

  private analyze(frame: Float32Array, offset: number): SpeechFrame {
    let energy = 0
    let diffEnergy = 0
    for (let i = 0; i < frame.length; i++) {
      energy += frame[i] * frame[i]
      if (i > 0) {
        const d = frame[i] - frame[i - 1]
        diffEnergy += d * d
      }
    }
    const rms = Math.sqrt(energy / frame.length)
    const hf = energy > 0 ? diffEnergy / (2 * energy) : 0
    if (rms < SILENCE_RMS) {
      return { offset, rms, voicing: 0, f1: 0, f2: 0, hf }
    }

    const signal = this.lpcSignal(frame)
    const voicing = pitchVoicing(signal, this.lpcRate)
    const coefficients = lpc(signal, LPC_ORDER)
    const [f1, f2] = coefficients ? this.formants(coefficients) : [0, 0]
    return { offset, rms, voicing, f1, f2, hf }
  }

  /** Decimate (when needed), pre-emphasize and window the frame for LPC. */
  private lpcSignal(frame: Float32Array): Float32Array {
    const length = this.lpcLength()
    const out = new Float32Array(length)
    const half = this.lpcRate !== this.sampleRate
    let previous = 0
    for (let i = 0; i < length; i++) {
      let x: number
      if (half) {
        // [1 3 3 1] / 8 low-pass before keeping every other sample.
        const j = 2 * i
        const a = frame[Math.max(0, j - 1)]
        const b = frame[j]
        const c = frame[Math.min(frame.length - 1, j + 1)]
        const d = frame[Math.min(frame.length - 1, j + 2)]
        x = (a + 3 * b + 3 * c + d) / 8
      } else {
        x = frame[i]
      }
      out[i] = (x - 0.97 * previous) * this.hamming[i]
      previous = x
    }
    return out
  }

  /** F1 and F2 from the angles of the LPC polynomial roots. */
  private formants(a: Float64Array): [number, number] {
    const candidates: number[] = []
    for (const [re, im] of polynomialRoots(a)) {
      if (im <= 0) continue
      const radius = Math.hypot(re, im)
      const frequency = (Math.atan2(im, re) * this.lpcRate) / (2 * Math.PI)
      const bandwidth = (-Math.log(radius) * this.lpcRate) / Math.PI
      if (frequency > 150 && bandwidth < 500) candidates.push(frequency)
    }
    candidates.sort((x, y) => x - y)
    const f1 = candidates.find((f) => f >= 200 && f <= 1100) ?? 0
    const f2 = candidates.find((f) => f >= Math.max(600, f1 + 150) && f <= 3200) ?? 0
    return [f1, f2]
  }
}

/**
 * Complex roots of ``a[0] z^n + a[1] z^(n-1) + ... + a[n]`` by Durand–Kerner.
 * LPC polynomials are well conditioned (roots inside the unit circle), so a
 * few dozen iterations converge for order 12.
 */
export function polynomialRoots(a: Float64Array): Array<[number, number]> {
  const n = a.length - 1
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    // Classic start: powers of a complex number off the real axis.
    const angle = (2 * Math.PI * i) / n + 0.4
    re[i] = 0.9 * Math.cos(angle)
    im[i] = 0.9 * Math.sin(angle)
  }
  for (let iteration = 0; iteration < 60; iteration++) {
    let change = 0
    for (let i = 0; i < n; i++) {
      // p(z) by Horner.
      let pr = a[0]
      let pi = 0
      for (let k = 1; k <= n; k++) {
        const tr = pr * re[i] - pi * im[i] + a[k]
        pi = pr * im[i] + pi * re[i]
        pr = tr
      }
      // prod (z_i - z_j)
      let qr = a[0]
      let qi = 0
      for (let j = 0; j < n; j++) {
        if (j === i) continue
        const dr = re[i] - re[j]
        const di = im[i] - im[j]
        const tr = qr * dr - qi * di
        qi = qr * di + qi * dr
        qr = tr
      }
      const denom = qr * qr + qi * qi || 1e-30
      const stepR = (pr * qr + pi * qi) / denom
      const stepI = (pi * qr - pr * qi) / denom
      re[i] -= stepR
      im[i] -= stepI
      change = Math.max(change, Math.abs(stepR) + Math.abs(stepI))
    }
    if (change < 1e-9) break
  }
  return Array.from({ length: n }, (_, i) => [re[i], im[i]] as [number, number])
}

/** Autocorrelation LPC by Levinson–Durbin; ``a[0]`` is 1. */
export function lpc(signal: Float32Array, order: number): Float64Array | null {
  const r = new Float64Array(order + 1)
  for (let lag = 0; lag <= order; lag++) {
    let sum = 0
    for (let i = lag; i < signal.length; i++) sum += signal[i] * signal[i - lag]
    r[lag] = sum
  }
  if (r[0] <= 0) return null
  // Lag window and white-noise correction keep the recursion stable.
  r[0] *= 1.0001
  const a = new Float64Array(order + 1)
  const previous = new Float64Array(order + 1)
  a[0] = 1
  let error = r[0]
  for (let i = 1; i <= order; i++) {
    let acc = r[i]
    for (let j = 1; j < i; j++) acc += a[j] * r[i - j]
    const k = -acc / error
    previous.set(a)
    for (let j = 1; j < i; j++) a[j] = previous[j] + k * previous[i - j]
    a[i] = k
    error *= 1 - k * k
    if (error <= 0) return null
  }
  return a
}

/** Peak normalized autocorrelation between 70 and 400 Hz. */
export function pitchVoicing(signal: Float32Array, sampleRate: number): number {
  const minLag = Math.floor(sampleRate / 400)
  const maxLag = Math.min(signal.length - 1, Math.ceil(sampleRate / 70))
  let energy = 0
  for (let i = 0; i < signal.length; i++) energy += signal[i] * signal[i]
  if (energy <= 0) return 0
  let best = 0
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0
    let tail = 0
    for (let i = lag; i < signal.length; i++) {
      sum += signal[i] * signal[i - lag]
      tail += signal[i - lag] * signal[i - lag]
    }
    const value = sum / Math.sqrt(energy * tail + 1e-12)
    if (value > best) best = value
  }
  return Math.max(0, Math.min(1, best))
}
