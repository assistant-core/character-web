import type { MouthShape } from "../lipsync/mouth"
import type { Emotion } from "../voice/protocol"
import { EXPRESSIONS, blendExpression, type Expression } from "./expressions"
import type { FacePose } from "./face-material"
import type { BodyPose } from "./creature"
import { Spring, approach, noise, rng } from "./springs"

/**
 * What the character is doing in the conversation.
 * - idle: no call yet
 * - connecting: call starting
 * - listening: call open, nobody talking
 * - hearing: the user is talking
 * - thinking: the user finished, the reply has not started playing
 * - speaking: the reply is playing
 */
export type CharacterState = "idle" | "connecting" | "listening" | "hearing" | "thinking" | "speaking"

export interface BehaviorInput {
  state: CharacterState
  /** Lip-sync shape for the audio being heard right now. */
  mouth: MouthShape
  /** User's microphone level, 0..1. */
  micLevel: number
  /** Pointer in normalized view coordinates (-1..1), when recently moved. */
  pointer: [number, number] | null
  reducedMotion: boolean
}

export interface CharacterPose {
  face: FacePose
  body: BodyPose
}

/** Default mood between replies: friendly, attentive. */
const BASELINE: Emotion = "happy"

/**
 * Procedural performance: blinks, saccades, eye-head coordination, breathing,
 * prosody-driven head motion, backchannel nods and spring physics. Layered
 * on top of an expression chosen by emotion and conversation state.
 */
export class CharacterBehavior {
  private readonly random: () => number
  private time = 0
  private emotion: Emotion = BASELINE
  private emotionUntil = 0
  private emotionStart = 0
  private expression: Expression = { ...EXPRESSIONS[BASELINE] }
  private state: CharacterState = "idle"

  // Eyes.
  private readonly gazeX = new Spring(0, 34, 1)
  private readonly gazeY = new Spring(0, 34, 1)
  private saccadeAt = 0
  private saccade: [number, number] = [0, 0]
  private aversionUntil = 0
  private aversion: [number, number] = [0, 0]
  private blinkStart = -1
  private nextBlink = 2
  private doubleBlink = false

  // Head and body.
  private readonly yaw = new Spring(0, 5, 0.9)
  private readonly pitch = new Spring(0, 6, 0.75)
  private readonly roll = new Spring(0, 5, 0.85)
  private readonly lift = new Spring(0, 7, 0.55)
  private readonly stretch = new Spring(1, 14, 0.4)
  // Ears and arms are soft and lag the body: low damping, visible follow-through.
  private readonly earSpread = [new Spring(0.32, 9, 0.28), new Spring(0.32, 9, 0.28)]
  private readonly earBend = [new Spring(0.2, 8, 0.22), new Spring(0.2, 8, 0.22)]
  private readonly armRaise = [new Spring(0, 10, 0.45), new Spring(0, 10, 0.45)]
  private readonly armSwing = [new Spring(0, 9, 0.5), new Spring(0, 9, 0.5)]
  private readonly sproutSway = new Spring(0, 11, 0.16)
  private waveUntil = -1
  private nextTwitch = 3
  private slowEnergy = 0
  private lastAccent = 0
  private lipActive = 0
  private glow = 0

  // Listening.
  private userTalk = 0
  private lastBackchannel = 0

  constructor(seed = 1) {
    this.random = rng(seed)
    this.nextBlink = 1 + this.random() * 2
  }

  /** Show ``emotion`` for ``seconds``, then drift back to the baseline mood. */
  setEmotion(emotion: Emotion, seconds = 5): void {
    if (emotion !== this.emotion) this.emotionStart = this.time
    this.emotion = emotion
    this.emotionUntil = this.time + seconds
  }

  get currentEmotion(): Emotion {
    return this.emotion
  }

  /** A short gesture: a nod, a hop of excitement, ears up, a wave, a giggle. */
  cue(gesture: "nod" | "hop" | "perk" | "wave" | "giggle"): void {
    if (gesture === "nod") {
      this.pitch.kick(1.6)
      this.earBend.forEach((s) => s.kick(2.6))
      this.sproutSway.kick(1.5)
    } else if (gesture === "hop") {
      this.lift.kick(0.9)
      this.stretch.kick(1.6)
      this.earSpread.forEach((s) => s.kick(2.2))
      this.earBend.forEach((s) => s.kick(-2))
      this.armRaise.forEach((s) => s.kick(4))
      this.sproutSway.kick(3)
    } else if (gesture === "perk") {
      this.earSpread.forEach((s) => s.kick(-2.6))
      this.stretch.kick(0.8)
    } else if (gesture === "wave") {
      this.waveUntil = this.time + 1.7
    } else {
      this.setEmotion("laughing", 1.6)
      this.cue("hop")
      this.roll.kick(this.random() < 0.5 ? -0.8 : 0.8)
    }
  }

  update(dt: number, input: BehaviorInput): CharacterPose {
    dt = Math.min(dt, 0.1)
    this.time += dt
    const t = this.time
    const motion = input.reducedMotion ? 0.3 : 1

    if (input.state !== this.state) this.enterState(input.state)
    if (t > this.emotionUntil && this.emotion !== BASELINE) this.emotion = BASELINE

    // Expression: emotion, tinted by what the conversation is doing.
    let target = EXPRESSIONS[this.emotion]
    if (this.state === "thinking" && this.emotion === BASELINE) {
      target = blendExpression(target, EXPRESSIONS.thinking, 0.8)
    }
    for (const key of Object.keys(target) as Array<keyof Expression>) {
      if (key === "gaze") {
        this.expression.gaze = [
          approach(this.expression.gaze[0], target.gaze[0], dt, 0.25),
          approach(this.expression.gaze[1], target.gaze[1], dt, 0.25),
        ]
      } else {
        ;(this.expression[key] as number) = approach(this.expression[key] as number, target[key] as number, dt, 0.16)
      }
    }
    const expr = this.expression
    const attentive = this.state === "listening" || this.state === "hearing" ? 1 : 0

    // Lip sync weight: on while reply audio is audible.
    const mouth = input.mouth
    this.lipActive = approach(this.lipActive, mouth.energy > 0.02 ? 1 : 0, dt, mouth.energy > 0.02 ? 0.03 : 0.25)
    const lip = this.lipActive

    // --- Eyes: saccades, aversion, pointer, blinks ---------------------------------
    const pointer = input.pointer
    if (t >= this.saccadeAt) {
      const listeningLike = attentive || this.state === "speaking"
      const radius = (this.state === "idle" && !pointer ? 0.55 : listeningLike ? 0.1 : 0.16) * (0.4 + 0.6 * motion)
      const angle = this.random() * Math.PI * 2
      const previous = this.saccade
      this.saccade =
        this.state === "idle" && !pointer && this.random() < 0.35
          ? [0, 0]
          : [Math.cos(angle) * radius * this.random(), Math.sin(angle) * radius * 0.7 * this.random()]
      this.saccadeAt = t + (listeningLike ? 0.5 + this.random() * 1.6 : 1.2 + this.random() * 3)
      // Large gaze shifts often carry a blink.
      if (Math.hypot(this.saccade[0] - previous[0], this.saccade[1] - previous[1]) > 0.3 && this.random() < 0.5) {
        this.startBlink()
      }
    }
    let gazeTarget: [number, number] = [this.saccade[0] + expr.gaze[0], this.saccade[1] + expr.gaze[1]]
    if (pointer && this.state !== "thinking") {
      gazeTarget = [pointer[0] * 0.75 + this.saccade[0] * 0.3, pointer[1] * 0.6 + this.saccade[1] * 0.3]
    }
    if (t < this.aversionUntil) gazeTarget = this.aversion
    const gx = this.gazeX.update(clamp(gazeTarget[0], -1, 1), dt)
    const gy = this.gazeY.update(clamp(gazeTarget[1], -1, 1), dt)

    if (this.blinkStart < 0 && t >= this.nextBlink) this.startBlink()
    let blink = 1
    if (this.blinkStart >= 0) {
      const age = t - this.blinkStart
      const sleepy = this.emotion === "sleepy" ? 2.2 : 1
      const close = 0.055 * sleepy
      const hold = 0.03 * sleepy
      const open = 0.13 * sleepy
      if (age < close) blink = 1 - age / close
      else if (age < close + hold) blink = 0
      else if (age < close + hold + open) blink = easeOut((age - close - hold) / open)
      else {
        blink = 1
        this.blinkStart = -1
        if (this.doubleBlink) {
          this.doubleBlink = false
          this.nextBlink = t + 0.08
        } else {
          // Humans blink every 2-6 s; a little more while speaking.
          const base = this.state === "speaking" ? 2.2 : 3.2
          this.nextBlink = t + base * (0.45 + this.random() * 1.1)
          this.doubleBlink = this.random() < 0.15
        }
      }
    }
    const eyeOpen: [number, number] = [expr.eyeOpen * blink, expr.eyeOpen * blink]
    if (this.emotion === "winking" && t - this.emotionStart < 0.9) eyeOpen[1] *= 0.06

    // --- Head: follows the eyes, then prosody and listening on top -----------------------
    const energy = mouth.energy * lip
    this.slowEnergy = approach(this.slowEnergy, energy, dt, 0.35)
    const accent = energy - this.slowEnergy
    if (accent > 0.22 && t - this.lastAccent > 0.28) {
      // Stressed syllable: a small nod and a bounce, like a beat gesture.
      this.lastAccent = t
      this.pitch.kick(0.9 * accent * motion)
      this.lift.kick(0.18 * accent * motion)
      this.stretch.kick(-0.6 * accent * motion)
      this.earBend.forEach((s) => s.kick(1.6 * accent * motion))
      // Beat gesture with one paw, alternating sides.
      this.armRaise[this.random() < 0.5 ? 0 : 1].kick(2.4 * accent * motion)
    }

    if (this.state === "hearing") {
      this.userTalk += input.micLevel > 0.08 ? dt : 0
      if (input.micLevel < 0.04 && this.userTalk > 1.4 && t - this.lastBackchannel > 2.6) {
        // A pause after a stretch of speech: "mm-hm" nod.
        this.lastBackchannel = t
        this.userTalk = 0
        if (this.random() < 0.6) this.cue("nod")
      }
    }

    const idleSway = motion * (this.state === "idle" ? 1 : 0.6)
    const headYaw =
      gx * 0.2 + (pointer ? pointer[0] * 0.28 : 0) + noise(t * 0.23, 1) * 0.05 * idleSway + noise(t * 0.9, 2) * 0.04 * energy * motion
    const headPitch =
      -gy * 0.1 - (pointer ? pointer[1] * 0.12 : 0) + expr.pitch + attentive * 0.05 + 0.05 * energy * motion + noise(t * 0.31, 3) * 0.02 * idleSway
    const headRoll = expr.roll + noise(t * 0.27, 4) * 0.035 * idleSway + noise(t * 1.1, 5) * 0.03 * energy * motion
    const yaw = this.yaw.update(headYaw, dt)
    const pitch = this.pitch.update(headPitch, dt)
    const roll = this.roll.update(headRoll, dt)

    // Floating bob, breathing, laughter bounce.
    const bob = Math.sin(t * Math.PI * 2 * 0.32) * 0.014 * motion
    const breath = Math.sin(t * Math.PI * 2 * 0.24)
    const laugh = expr.bounce * (this.emotion === "laughing" || this.emotion === "silly" ? 1 : 0)
    const laughWave = Math.abs(Math.sin(t * Math.PI * 4.6))
    const lift = this.lift.update(expr.lift + bob + laugh * laughWave * 0.03 * motion, dt)
    const stretch = this.stretch.update(1 + breath * 0.009 * motion + laugh * (laughWave - 0.5) * 0.035 * motion, dt)

    // Now and then one ear twitches, like a small animal hearing something.
    if (t >= this.nextTwitch) {
      const index = this.random() < 0.5 ? 0 : 1
      this.earBend[index].kick((this.random() < 0.5 ? -1 : 1) * 3.2 * motion)
      this.earSpread[index].kick(-1.6 * motion)
      this.nextTwitch = t + 3.5 + this.random() * 6
    }

    // Ears: expression pose plus follow-through from head and body motion.
    const droop = Math.max(0, -expr.ears)
    const perk = Math.max(0, expr.ears)
    const ears = ([0, 1] as const).map((index) => {
      const side = index === 0 ? -1 : 1
      const spreadTarget =
        0.3 + droop * 1.05 - perk * 0.55 - attentive * 0.07 + side * expr.earTilt * 0.5 + this.roll.velocity * 0.12 * side +
        this.lift.velocity * 0.7 + noise(t * 0.5, 11 + index) * 0.03 * motion
      const bendTarget =
        0.2 + droop * 0.55 - perk * 0.3 + (side > 0 ? expr.earTilt * 1.4 : 0) - this.pitch.velocity * 0.3 +
        noise(t * 0.7, 13 + index) * 0.05 * motion
      return {
        spread: clamp(this.earSpread[index].update(spreadTarget, dt), -0.15, 1.5),
        bend: clamp(this.earBend[index].update(bendTarget, dt), -0.6, 1.4),
      }
    }) as BodyPose["ears"]

    // Arms: hang, gesture, wave.
    const waving = t < this.waveUntil
    const arms = ([0, 1] as const).map((index) => {
      const side = index === 0 ? -1 : 1
      const right = side > 0
      // armAsym brings the right paw forward and up (to the chin, a little "hi").
      const reach = right ? expr.armAsym : 0
      let raiseTarget =
        expr.arms - reach * 0.35 + breath * 0.03 * motion + energy * 0.12 * motion + laugh * laughWave * 0.25 * motion
      let swingTarget = noise(t * 0.4, 21 + index) * 0.06 * motion + reach * 1.55
      raiseTarget -= this.lift.velocity * 0.25
      if (right && waving) {
        raiseTarget = 1.5 + Math.sin(t * 12) * 0.36
        swingTarget = 0.95
      }
      return {
        raise: this.armRaise[index].update(raiseTarget, dt),
        swing: this.armSwing[index].update(swingTarget, dt),
      }
    }) as BodyPose["arms"]

    const sprout = this.sproutSway.update(-this.roll.value * 0.6 + noise(t * 0.45, 31) * 0.08 * motion, dt)

    this.glow = approach(this.glow, this.state === "thinking" ? 1 : 0, dt, 0.25)
    const glow = this.glow * (0.6 + 0.4 * Math.sin(t * Math.PI * 2 * 1.1))

    // --- Mouth: lip sync blended with the expression ---------------------------------
    const mouthOpen = clamp(mouth.open * lip + expr.mouthOpen * (1 - lip) + laugh * laughWave * 0.25 * (1 - lip), 0, 1)
    const face: FacePose = {
      eyeOpen,
      eyeHappy: clamp(expr.eyeHappy + laugh * 0.1, 0, 1),
      lidAngry: expr.lidAngry,
      lidSad: expr.lidSad,
      eyeScale: expr.eyeScale + attentive * 0.03,
      gaze: [gx, gy],
      pupil: expr.pupil * (1 + attentive * 0.06),
      mouthOpen,
      mouthSpread: clamp(mouth.spread * lip * 0.9 + expr.mouthSpread * (1 - 0.6 * lip), -1, 1),
      mouthTeeth: mouth.teeth * lip,
      mouthSmile: expr.smile * (1 - 0.3 * mouthOpen),
      mouthSkew: expr.skew * (1 - 0.5 * lip),
      brow: expr.brow,
      browTilt: expr.browTilt,
      blush: expr.blush,
      sparkle: expr.sparkle,
      tears: expr.tears,
    }
    return { face, body: { yaw, pitch, roll, lift, stretch, ears, arms, sprout, glow } }
  }

  private enterState(state: CharacterState): void {
    const previous = this.state
    this.state = state
    if (state === "connecting") this.cue("perk")
    if (state === "listening" && previous === "connecting") this.cue("hop")
    if (state === "hearing") this.userTalk = 0
    if (state === "thinking" && previous === "hearing") this.cue("nod")
    if (state === "speaking" && this.random() < 0.4) {
      // Speakers often glance away as they start an utterance.
      const side = this.random() < 0.5 ? -1 : 1
      this.aversion = [side * 0.5, 0.3]
      this.aversionUntil = this.time + 0.5 + this.random() * 0.6
    }
  }

  private startBlink(): void {
    if (this.blinkStart < 0) this.blinkStart = this.time
  }
}

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x)
const easeOut = (x: number) => 1 - (1 - x) * (1 - x)
