import type { SpeechFrame } from "./features"

/**
 * Continuous mouth pose. Continuous parameters blend smoothly where discrete
 * visemes pop, and they map onto any rig (SDF face, VRM aa/ih/ou/ee/oh).
 */
export interface MouthShape {
  /** Jaw opening, 0 closed .. 1 wide open. */
  open: number
  /** Lip shape, -1 rounded (u, o) .. 0 neutral .. 1 spread (i, e). */
  spread: number
  /** Teeth showing with lips apart but jaw nearly closed (s, x, ch), 0..1. */
  teeth: number
  /** Loudness of the audio itself, 0..1; drives emphasis and head motion. */
  energy: number
  /** Echo reference: RMS of the audio being played, 0..1 full scale. */
  rms: number
}

export const REST_MOUTH: MouthShape = Object.freeze({
  open: 0,
  spread: 0,
  teeth: 0,
  energy: 0,
  rms: 0,
})

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x)

/**
 * Maps acoustic frames to mouth shapes with speaker adaptation.
 *
 * Loudness is normalized against a decaying peak (automatic gain), and F2 is
 * centred on the running mean of the current voice, so a high female voice
 * and a low male voice both get the full spread..round range.
 */
export class MouthMapper {
  private peakDb = -18
  private f2Mean = 1500
  private f1Mean = 550
  private previous: MouthShape = { ...REST_MOUTH }

  reset(): void {
    this.previous = { ...REST_MOUTH }
  }

  map(frame: SpeechFrame): MouthShape {
    const db = 20 * Math.log10(frame.rms + 1e-9)
    // Peak follower: instant attack, ~6 dB/s release over 10 ms hops.
    this.peakDb = Math.max(db, this.peakDb - 0.06, -40)
    const floorDb = this.peakDb - 30
    const energy = clamp01((db - floorDb) / (this.peakDb - floorDb))

    const voiced = clamp01((frame.voicing - 0.35) / 0.4)
    const hasFormants = frame.f1 > 0 && voiced > 0.2 && energy > 0.25
    if (hasFormants) {
      this.f1Mean += 0.02 * (frame.f1 - this.f1Mean)
      if (frame.f2 > 0) this.f2Mean += 0.02 * (frame.f2 - this.f2Mean)
    }

    let open: number
    let spread = 0
    if (hasFormants) {
      // F1 relative to the voice: low F1 (i, u) opens less than high F1 (a).
      const f1n = clamp01(0.5 + (frame.f1 - this.f1Mean) / (this.f1Mean * 0.9))
      open = Math.pow(energy, 1.15) * (0.3 + 0.7 * f1n)
      // A merged F1/F2 (no separate F2 peak) means a back, rounded vowel.
      const f2 = frame.f2 > 0 ? frame.f2 : frame.f1 + 350
      spread = clamp((f2 - this.f2Mean) / (this.f2Mean * 0.32), -1, 1)
      // Wide open vowels flatten the lips whatever F2 says.
      spread *= 1 - 0.5 * f1n
    } else {
      open = Math.pow(energy, 1.4) * 0.35
    }
    // Hiss without voicing: teeth together, lips apart.
    const hiss = clamp01((frame.hf - 0.35) / 0.35) * (1 - voiced) * clamp01(energy * 1.6)
    open *= 1 - 0.6 * hiss
    if (energy < 0.08) open = 0

    const raw: MouthShape = {
      open: clamp01(open),
      spread,
      teeth: hiss,
      energy,
      rms: frame.rms,
    }
    this.previous = smooth(this.previous, raw)
    return this.previous
  }
}

/** Fast attack, slower release, like real articulators. */
function smooth(previous: MouthShape, next: MouthShape): MouthShape {
  const follow = (a: number, b: number, attack: number, release: number) =>
    a + (b - a) * (b > a ? attack : release)
  return {
    open: follow(previous.open, next.open, 0.65, 0.35),
    spread: follow(previous.spread, next.spread, 0.3, 0.3),
    teeth: follow(previous.teeth, next.teeth, 0.5, 0.3),
    energy: follow(previous.energy, next.energy, 0.6, 0.25),
    rms: next.rms,
  }
}
