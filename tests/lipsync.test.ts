import { describe, expect, it } from "vitest"

import { SpeechFeatureAnalyzer, type SpeechFrame } from "../src/lipsync/features"
import { MouthMapper, type MouthShape } from "../src/lipsync/mouth"
import { MouthTimeline } from "../src/lipsync/timeline"

const RATE = 24000

/** Klatt-style source-filter vowel: glottal pulses through formant resonators. */
function vowel(formants: number[], seconds: number, f0 = 130, gain = 0.3): Float32Array {
  const n = Math.round(seconds * RATE)
  const source = new Float32Array(n)
  const period = RATE / f0
  for (let i = 0; i < n; i++) {
    // Slight jitter keeps it from being a perfect pulse train.
    const phase = (i % period) / period
    source[i] = phase < 0.4 ? Math.sin((Math.PI * phase) / 0.4) ** 2 - 0.3 : -0.3 * (1 - (phase - 0.4) / 0.6)
  }
  let signal: Float32Array = source
  for (const [index, f] of formants.entries()) {
    signal = resonate(signal, f, 60 + 30 * index)
  }
  let peak = 0
  for (const x of signal) peak = Math.max(peak, Math.abs(x))
  return signal.map((x) => (x / peak) * gain)
}

function resonate(input: Float32Array, freq: number, bandwidth: number): Float32Array {
  const r = Math.exp((-Math.PI * bandwidth) / RATE)
  const theta = (2 * Math.PI * freq) / RATE
  const a1 = 2 * r * Math.cos(theta)
  const a2 = -r * r
  const out = new Float32Array(input.length)
  for (let i = 0; i < input.length; i++) {
    out[i] = input[i] + a1 * (out[i - 1] ?? 0) + a2 * (out[i - 2] ?? 0)
  }
  return out
}

function hiss(seconds: number, gain = 0.08): Float32Array {
  let seed = 7
  const n = Math.round(seconds * RATE)
  const out = new Float32Array(n)
  let previous = 0
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    const white = seed / 0x7fffffff - 0.5
    out[i] = (white - previous) * gain * 4 // first difference: high-passed noise
    previous = white
  }
  return out
}

const VOWELS: Record<string, number[]> = {
  a: [750, 1250, 2600],
  i: [280, 2300, 3000],
  u: [310, 800, 2300],
  e: [450, 2000, 2700],
  o: [480, 900, 2500],
}

function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y)
  return sorted[Math.floor(sorted.length / 2)]
}

function analyze(samples: Float32Array, chunk = 1200): SpeechFrame[] {
  const analyzer = new SpeechFeatureAnalyzer(RATE)
  const frames: SpeechFrame[] = []
  for (let i = 0; i < samples.length; i += chunk) {
    frames.push(...analyzer.push(samples.subarray(i, i + chunk)))
  }
  return frames
}

describe("SpeechFeatureAnalyzer", () => {
  it.each(Object.entries(VOWELS))("recovers F1 and F2 of /%s/", (_name, formants) => {
    const frames = analyze(vowel(formants, 0.5)).slice(5)
    expect(median(frames.map((f) => f.f1))).toBeGreaterThan(formants[0] * 0.8)
    expect(median(frames.map((f) => f.f1))).toBeLessThan(formants[0] * 1.2)
    const f2 = median(frames.map((f) => f.f2))
    // Back vowels may merge F1 and F2 into one peak; the mapper handles 0.
    if (formants[1] > 1100) {
      expect(f2).toBeGreaterThan(formants[1] * 0.85)
      expect(f2).toBeLessThan(formants[1] * 1.15)
    }
    expect(median(frames.map((f) => f.voicing))).toBeGreaterThan(0.5)
  })

  it("emits one frame per 10 ms regardless of chunk boundaries", () => {
    const samples = vowel(VOWELS.a, 1)
    const big = analyze(samples, 24000)
    const small = analyze(samples, 333)
    expect(big.length).toBe(small.length)
    expect(big.length).toBeGreaterThanOrEqual(97)
    expect(small[10].f1).toBeCloseTo(big[10].f1, 3)
  })

  it("places frames that straddle chunks at negative offsets", () => {
    const analyzer = new SpeechFeatureAnalyzer(RATE)
    analyzer.push(vowel(VOWELS.a, 0.0205))
    const frames = analyzer.push(vowel(VOWELS.a, 0.05))
    expect(frames[0].offset).toBeLessThan(0)
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i].offset - frames[i - 1].offset).toBeCloseTo(0.01, 6)
    }
  })

  it("reports hiss as unvoiced high-frequency energy", () => {
    const frames = analyze(hiss(0.4)).slice(3)
    expect(median(frames.map((f) => f.hf))).toBeGreaterThan(0.7)
    expect(median(frames.map((f) => f.voicing))).toBeLessThan(0.4)
  })
})

describe("MouthMapper", () => {
  /** Speak a vowel sequence twice and return the second pass, mapper warmed up. */
  function speak(names: string[]): Record<string, MouthShape[]> {
    const mapper = new MouthMapper()
    const result: Record<string, MouthShape[]> = {}
    for (let pass = 0; pass < 2; pass++) {
      for (const name of names) {
        const samples = name === "s" ? hiss(0.3) : name === "_" ? new Float32Array(7200) : vowel(VOWELS[name], 0.3)
        const shapes = analyze(samples).map((frame) => mapper.map(frame))
        if (pass === 1) result[name] = shapes.slice(10)
      }
    }
    return result
  }

  const mean = (shapes: MouthShape[], key: keyof MouthShape) =>
    shapes.reduce((sum, s) => sum + s[key], 0) / shapes.length

  it("opens the jaw most for /a/ and least for /i/ and /u/", () => {
    const shapes = speak(["a", "i", "u", "e", "o"])
    expect(mean(shapes.a, "open")).toBeGreaterThan(0.55)
    expect(mean(shapes.a, "open")).toBeGreaterThan(mean(shapes.i, "open") + 0.2)
    expect(mean(shapes.a, "open")).toBeGreaterThan(mean(shapes.u, "open") + 0.2)
  })

  it("spreads lips for front vowels and rounds them for back vowels", () => {
    const shapes = speak(["a", "i", "u", "e", "o"])
    expect(mean(shapes.i, "spread")).toBeGreaterThan(0.4)
    expect(mean(shapes.e, "spread")).toBeGreaterThan(0.2)
    expect(mean(shapes.u, "spread")).toBeLessThan(-0.4)
    expect(mean(shapes.o, "spread")).toBeLessThan(-0.3)
  })

  it("shows teeth for hiss and closes in silence", () => {
    const shapes = speak(["a", "s", "_", "i"])
    expect(mean(shapes.s, "teeth")).toBeGreaterThan(0.5)
    expect(mean(shapes.s, "open")).toBeLessThan(0.25)
    expect(mean(shapes._.slice(8), "open")).toBeLessThan(0.02)
  })

  it("adapts to a higher voice", () => {
    const mapper = new MouthMapper()
    const scale = 1.18 // typical female/male formant ratio
    const scaled = (name: string) => VOWELS[name].map((f) => f * scale)
    let i: MouthShape[] = []
    let u: MouthShape[] = []
    for (let pass = 0; pass < 3; pass++) {
      for (const name of ["a", "i", "u", "e", "o"]) {
        const shapes = analyze(vowel(scaled(name), 0.3, 220)).map((frame) => mapper.map(frame))
        if (name === "i") i = shapes.slice(10)
        if (name === "u") u = shapes.slice(10)
      }
    }
    expect(mean(i, "spread")).toBeGreaterThan(0.3)
    expect(mean(u, "spread")).toBeLessThan(-0.3)
  })
})

describe("MouthTimeline", () => {
  const shape = (open: number): MouthShape => ({ open, spread: 0, teeth: 0, energy: open, rms: open })

  it("interpolates between keyframes and rests outside them", () => {
    const timeline = new MouthTimeline()
    timeline.add(1.0, shape(0))
    timeline.add(1.01, shape(1))
    expect(timeline.sample(1.005).open).toBeCloseTo(0.5)
    expect(timeline.sample(0.5).open).toBe(0)
    expect(timeline.sample(1.2).open).toBe(0)
  })

  it("forgets frames after a flush", () => {
    const timeline = new MouthTimeline()
    for (let i = 0; i < 100; i++) timeline.add(i * 0.01, shape(1))
    timeline.clearFrom(0.5)
    expect(timeline.sample(0.3).open).toBe(1)
    expect(timeline.sample(0.6).open).toBe(0)
    expect(timeline.end).toBeLessThan(0.5)
  })

  it("rests across playback gaps", () => {
    const timeline = new MouthTimeline()
    timeline.add(1, shape(1))
    timeline.add(1.5, shape(1))
    expect(timeline.sample(1.25).open).toBe(0)
  })
})
