import { describe, expect, it } from "vitest"

import { EchoGate } from "../src/audio/echo-gate"

const FRAME = 0.04
const frame = (value = 1) => new Int16Array(640).fill(value).buffer
const isSilent = (buffer: ArrayBuffer) => new Int16Array(buffer).every((x) => x === 0)

/** Feed ``count`` frames; returns decisions. */
function run(gate: EchoGate, count: number, mic: number, playback: number, start: number) {
  return Array.from({ length: count }, (_, i) => gate.process(frame(), mic, playback, start + i * FRAME))
}

describe("EchoGate", () => {
  it("passes the microphone through when nothing plays", () => {
    const gate = new EchoGate()
    const decisions = run(gate, 10, 0.002, 0, 0)
    expect(decisions.every((d) => d.send.length === 1 && !isSilent(d.send[0]))).toBe(true)
    expect(decisions.some((d) => d.bargeIn)).toBe(false)
  })

  it("sends silence for residual echo while the character speaks", () => {
    const gate = new EchoGate()
    // Residual echo 25 dB under playback.
    const decisions = run(gate, 100, 0.2 * 0.056, 0.2, 0)
    expect(decisions.every((d) => d.send.every(isSilent))).toBe(true)
    expect(gate.echoRatio).toBeGreaterThan(0.04)
  })

  it("opens with pre-roll when the user talks over playback", () => {
    const gate = new EchoGate()
    run(gate, 50, 0.004, 0.2, 0)
    const decisions = run(gate, 5, 0.15, 0.2, 2)
    const opening = decisions.find((d) => d.bargeIn)
    expect(opening).toBeDefined()
    expect(opening!.send.length).toBeGreaterThanOrEqual(3)
    expect(opening!.send.every((b) => !isSilent(b))).toBe(true)
    // Speech keeps flowing after opening.
    expect(decisions.at(-1)!.send.every((b) => !isSilent(b))).toBe(true)
  })

  it("ignores a single loud click", () => {
    const gate = new EchoGate()
    run(gate, 20, 0.004, 0.2, 0)
    const click = gate.process(frame(), 0.3, 0.2, 1)
    const after = run(gate, 10, 0.004, 0.2, 1.04)
    expect(click.bargeIn).toBe(false)
    expect([click, ...after].every((d) => d.send.every(isSilent))).toBe(true)
  })

  it("closes again after a false alarm while playback continues", () => {
    const gate = new EchoGate({ closeFrames: 5 })
    run(gate, 20, 0.004, 0.2, 0)
    run(gate, 4, 0.15, 0.2, 1)
    expect(gate.isOpen).toBe(true)
    const quiet = run(gate, 8, 0.004, 0.2, 1.2)
    expect(gate.isOpen).toBe(false)
    expect(quiet.at(-1)!.send.every(isSilent)).toBe(true)
  })

  it("keeps gating through the echo tail, then passes", () => {
    const gate = new EchoGate()
    run(gate, 20, 0.004, 0.2, 0)
    const tail = gate.process(frame(), 0.004, 0, 0.8 + 0.1)
    const after = gate.process(frame(), 0.004, 0, 0.8 + 0.5)
    expect(tail.send.every(isSilent)).toBe(true)
    expect(after.send.every((b) => !isSilent(b))).toBe(true)
  })

  it("does not learn a loud talker as echo", () => {
    const gate = new EchoGate()
    run(gate, 20, 0.004, 0.2, 0)
    const before = gate.echoRatio
    run(gate, 30, 0.2, 0.2, 1)
    expect(gate.echoRatio).toBeLessThanOrEqual(before)
  })
})
