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
  /** Prong spread (+) or droop (-), radians. */
  prongs: number
  /** Prong asymmetry, radians (confusion, thinking). */
  prongTilt: number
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
  prongs: 0,
  prongTilt: 0,
  roll: 0,
  pitch: 0,
  lift: 0,
  gaze: [0, 0],
  bounce: 0,
}

const preset = (overrides: Partial<Expression>): Expression => ({ ...BASE, ...overrides })

export const EXPRESSIONS: Record<Emotion, Expression> = {
  neutral: preset({ smile: 0.35 }),
  happy: preset({ smile: 0.85, eyeHappy: 0.1, blush: 0.12, prongs: 0.08 }),
  laughing: preset({ smile: 1, eyeHappy: 0.95, blush: 0.4, mouthOpen: 0.45, prongs: 0.14, bounce: 1, pitch: -0.05 }),
  loving: preset({ smile: 0.95, eyeHappy: 0.7, blush: 0.85, prongs: 0.1, roll: 0.08 }),
  kissy: preset({ smile: 0.2, eyeHappy: 0.6, blush: 0.7, mouthSpread: -1, mouthOpen: 0.12, eyeOpen: 0.6 }),
  winking: preset({ smile: 0.9, eyeHappy: 0.2, skew: 0.5, blush: 0.2, roll: 0.06 }),
  cool: preset({ smile: 0.55, skew: 0.6, eyeOpen: 0.72, lidAngry: 0.15, pitch: -0.05 }),
  confident: preset({ smile: 0.7, skew: 0.55, eyeOpen: 0.85, brow: 0.25, pitch: -0.06 }),
  relaxed: preset({ smile: 0.65, eyeHappy: 0.5, eyeOpen: 0.8, prongs: -0.05, roll: 0.05 }),
  delicious: preset({ smile: 0.95, eyeHappy: 0.8, blush: 0.4, skew: 0.3, mouthOpen: 0.15 }),
  silly: preset({ smile: 0.9, skew: 0.8, eyeHappy: 0.4, prongTilt: 0.2, roll: 0.12, bounce: 0.4 }),
  thinking: preset({ smile: 0.15, skew: 0.45, brow: 0.3, browTilt: 0.25, prongTilt: 0.15, roll: 0.1, gaze: [0.55, 0.6], pitch: -0.05 }),
  sleepy: preset({ smile: 0.3, eyeOpen: 0.35, prongs: -0.18, pitch: 0.08, lift: -0.03 }),
  embarrassed: preset({ smile: 0.45, eyeHappy: 0.3, blush: 1, gaze: [-0.35, -0.5], roll: -0.08, prongs: -0.06 }),
  confused: preset({ smile: -0.1, skew: -0.6, brow: 0.3, browTilt: 0.5, prongTilt: 0.3, roll: -0.14 }),
  surprised: preset({ smile: 0.1, eyeScale: 1.22, brow: 0.9, mouthOpen: 0.42, mouthSpread: -0.7, prongs: 0.22, lift: 0.03 }),
  shocked: preset({ smile: -0.2, eyeScale: 1.3, brow: 1, mouthOpen: 0.6, mouthSpread: -0.5, prongs: 0.3, lift: 0.04 }),
  sad: preset({ smile: -0.55, lidSad: 0.55, browTilt: 0.7, prongs: -0.32, pitch: 0.1, lift: -0.03, gaze: [0, -0.35] }),
  crying: preset({ smile: -0.8, lidSad: 0.75, eyeHappy: 0.45, browTilt: 0.9, prongs: -0.4, pitch: 0.12, lift: -0.04 }),
  angry: preset({ smile: -0.45, lidAngry: 0.65, browTilt: -0.9, prongs: 0.05, pitch: 0.06 }),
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
