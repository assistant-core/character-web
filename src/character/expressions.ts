import type { Emotion } from "../voice/protocol"

/** Expression targets an emotion pulls the face and body toward. */
export interface Expression {
  smile: number
  eyeHappy: number
  lidAngry: number
  lidSad: number
  eyeScale: number
  eyeOpen: number
  brow: number
  browTilt: number
  blush: number
  mouthOpen: number
  mouthSpread: number
  skew: number
  /** Ears perked (+) or drooping (-), radians. */
  ears: number
  /** Ear asymmetry, radians (confusion, thinking). */
  earTilt: number
  /** Both arms up (+) or tucked in (-), radians. */
  arms: number
  /** Right paw forward and up (paw to chin, a little "hi"), 0..1.3. */
  armAsym: number
  /** Pupil size, 1 neutral. */
  pupil: number
  /** Heart glints, 0..1. */
  sparkle: number
  /** Tears, 0..1. */
  tears: number
  roll: number
  pitch: number
  lift: number
  /** Gaze offset while holding this expression. */
  gaze: [number, number]
  /** Rhythmic bounce (laughter), 0..1. */
  bounce: number
}

const BASE: Expression = {
  smile: 0.6,
  eyeHappy: 0,
  lidAngry: 0,
  lidSad: 0,
  eyeScale: 1,
  eyeOpen: 1,
  brow: 0,
  browTilt: 0,
  blush: 0,
  mouthOpen: 0,
  mouthSpread: 0,
  skew: 0,
  ears: 0,
  earTilt: 0,
  arms: 0,
  armAsym: 0,
  pupil: 1,
  sparkle: 0,
  tears: 0,
  roll: 0,
  pitch: 0,
  lift: 0,
  gaze: [0, 0],
  bounce: 0,
}

const preset = (overrides: Partial<Expression>): Expression => ({ ...BASE, ...overrides })

export const EXPRESSIONS: Record<Emotion, Expression> = {
  neutral: preset({ smile: 0.35 }),
  happy: preset({ smile: 0.85, eyeHappy: 0.12, blush: 0.2, ears: 0.1, arms: 0.08 }),
  laughing: preset({ smile: 1, eyeHappy: 0.95, blush: 0.5, mouthOpen: 0.5, ears: 0.18, arms: 0.55, bounce: 1, pitch: -0.06 }),
  loving: preset({ smile: 0.95, eyeHappy: 0.2, blush: 0.9, sparkle: 1, pupil: 1.15, ears: 0.06, arms: 0.2, roll: 0.09 }),
  kissy: preset({ smile: 0.2, eyeHappy: 0.6, blush: 0.75, mouthSpread: -1, mouthOpen: 0.14, eyeOpen: 0.6, arms: 0.15 }),
  winking: preset({ smile: 0.9, eyeHappy: 0.2, skew: 0.5, blush: 0.25, roll: 0.07, armAsym: 0.9 }),
  cool: preset({ smile: 0.55, skew: 0.6, eyeOpen: 0.7, lidAngry: 0.15, pitch: -0.06, ears: -0.04 }),
  confident: preset({ smile: 0.7, skew: 0.55, eyeOpen: 0.86, brow: 0.25, pitch: -0.07, ears: 0.1, arms: -0.12 }),
  relaxed: preset({ smile: 0.65, eyeHappy: 0.55, eyeOpen: 0.8, ears: -0.12, roll: 0.06 }),
  delicious: preset({ smile: 0.95, eyeHappy: 0.85, blush: 0.5, skew: 0.3, mouthOpen: 0.16, arms: 0.3 }),
  silly: preset({ smile: 0.9, skew: 0.8, eyeHappy: 0.4, earTilt: 0.35, roll: 0.13, bounce: 0.4, arms: 0.3 }),
  thinking: preset({ smile: 0.15, skew: 0.45, brow: 0.3, browTilt: 0.25, earTilt: 0.25, roll: 0.1, gaze: [0.55, 0.6], pitch: -0.05, armAsym: 1.25 }),
  sleepy: preset({ smile: 0.3, eyeOpen: 0.32, ears: -0.45, pitch: 0.09, lift: -0.02, arms: -0.1 }),
  embarrassed: preset({ smile: 0.45, eyeHappy: 0.3, blush: 1, gaze: [-0.35, -0.5], roll: -0.09, ears: -0.3, arms: -0.15 }),
  confused: preset({ smile: -0.1, skew: -0.6, brow: 0.3, browTilt: 0.5, earTilt: 0.45, roll: -0.15 }),
  surprised: preset({ smile: 0.1, eyeScale: 1.14, pupil: 0.78, brow: 0.9, mouthOpen: 0.42, mouthSpread: -0.7, ears: 0.32, arms: 0.4, lift: 0.03 }),
  shocked: preset({ smile: -0.2, eyeScale: 1.2, pupil: 0.68, brow: 1, mouthOpen: 0.6, mouthSpread: -0.5, ears: 0.42, arms: 0.75, lift: 0.04 }),
  sad: preset({ smile: -0.55, lidSad: 0.5, browTilt: 0.7, pupil: 1.12, ears: -0.65, pitch: 0.11, lift: -0.02, gaze: [0, -0.35], arms: -0.12 }),
  crying: preset({ smile: -0.8, lidSad: 0.65, eyeHappy: 0.35, browTilt: 0.9, tears: 1, ears: -0.8, pitch: 0.13, lift: -0.03, arms: -0.05 }),
  angry: preset({ smile: -0.45, lidAngry: 0.65, browTilt: -0.9, pupil: 0.85, ears: -0.18, pitch: 0.07, arms: -0.2 }),
}

/** Linear blend of two expressions. */
export function blendExpression(a: Expression, b: Expression, t: number): Expression {
  const mix = (x: number, y: number) => x + (y - x) * t
  const out = { ...a }
  for (const key of Object.keys(a) as Array<keyof Expression>) {
    if (key === "gaze") out.gaze = [mix(a.gaze[0], b.gaze[0]), mix(a.gaze[1], b.gaze[1])]
    else (out[key] as number) = mix(a[key] as number, b[key] as number)
  }
  return out
}

/** Whole-word, case-insensitive match; JS \b is ASCII-only, so Vietnamese needs lookarounds. */
const words = (...alternatives: string[]) =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}])`, "iu")

const CUES: Array<[RegExp, Emotion]> = [
  [words("ha ?ha", "hihi", "hehe", "lol"), "laughing"],
  [words("xin lỗi", "rất tiếc", "tiếc quá", "buồn", "sorry", "unfortunately", "sadly"), "sad"],
  [words("wow", "ồ", "ôi", "trời ơi", "thật sao", "really", "no way"), "surprised"],
  [words("tuyệt", "tuyệt vời", "chúc mừng", "giỏi quá", "great", "awesome", "congrat\\w*", "amazing", "wonderful"), "happy"],
  [words("hmm+", "ừm+", "để xem", "để mình xem", "let me see", "let me think"), "thinking"],
]

/**
 * Lightweight sentence-level cue when the server sends no emotion (realtime
 * mode). Bilingual on purpose: Vietnamese first, English parity.
 */
export function emotionFromText(text: string): Emotion | null {
  const normalized = text.normalize("NFC")
  for (const [pattern, emotion] of CUES) if (pattern.test(normalized)) return emotion
  return null
}
