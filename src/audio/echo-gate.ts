/**
 * Echo-aware barge-in gate for the microphone uplink.
 *
 * The browser's echo canceller removes most of the character's own voice
 * from the microphone, but laptop speakers and phones on speaker leave a
 * residue that server VAD would hear as the user talking, and the character
 * would interrupt itself. While the character speaks, the gate sends silence
 * unless the microphone is clearly louder than the expected echo (playback
 * level times the learned echo ratio) for a few frames. Then it opens, sends
 * a short pre-roll, and reports a barge-in candidate so playback can duck
 * until the server confirms with ``input_audio.speech_started``.
 */

export interface GateDecision {
  /** Frames to send now, oldest first (pre-roll on opening). */
  send: ArrayBuffer[]
  /** The gate opened during playback: the user may be interrupting. */
  bargeIn: boolean
}

export interface EchoGateOptions {
  /** Minimum microphone RMS that can count as speech during playback. */
  floor?: number
  /** How far above the expected echo speech must be (linear ratio). */
  margin?: number
  /** Consecutive loud frames (40 ms each) needed to open. */
  openFrames?: number
  /** Quiet frames before an open gate closes again during playback. */
  closeFrames?: number
  /** Frames replayed when the gate opens, so speech onsets are not clipped. */
  preRollFrames?: number
}

const PLAYBACK_ACTIVE_RMS = 0.004
/** Echo tail after playback stops (room reverberation, device buffers). */
const TAIL_SECONDS = 0.3

export class EchoGate {
  private readonly floor: number
  private readonly margin: number
  private readonly openFrames: number
  private readonly closeFrames: number
  private readonly preRollFrames: number
  /** Learned microphone/playback ratio of residual echo. */
  echoRatio = 0.05
  private loudRun = 0
  private quietRun = 0
  private open = false
  private lastPlaybackAt = -Infinity
  private preRoll: ArrayBuffer[] = []

  constructor(options: EchoGateOptions = {}) {
    this.floor = options.floor ?? 0.012
    this.margin = options.margin ?? 3
    this.openFrames = options.openFrames ?? 3
    this.closeFrames = options.closeFrames ?? 20
    this.preRollFrames = options.preRollFrames ?? 4
  }

  /**
   * Decide for one microphone frame.
   * @param playbackRms Peak playback RMS around the frame's time (echo reference).
   */
  process(pcm: ArrayBuffer, micRms: number, playbackRms: number, time: number): GateDecision {
    if (playbackRms > PLAYBACK_ACTIVE_RMS) this.lastPlaybackAt = time
    const echoActive = time - this.lastPlaybackAt < TAIL_SECONDS

    if (!echoActive) {
      // Nothing playing: full duplex, pass everything.
      this.reset(false)
      return { send: [pcm], bargeIn: false }
    }

    const reference = Math.max(playbackRms, PLAYBACK_ACTIVE_RMS)
    const threshold = Math.max(this.floor, reference * this.echoRatio * this.margin)
    const loud = micRms > threshold

    if (this.open) {
      this.quietRun = loud ? 0 : this.quietRun + 1
      if (this.quietRun >= this.closeFrames) {
        // A false alarm (cough, door): back to sending silence.
        this.reset(false)
        return { send: [silence(pcm)], bargeIn: false }
      }
      return { send: [pcm], bargeIn: false }
    }

    this.preRoll.push(pcm)
    if (this.preRoll.length > this.preRollFrames) this.preRoll.shift()
    if (loud) {
      this.loudRun++
      if (this.loudRun >= this.openFrames) {
        this.open = true
        this.quietRun = 0
        const send = this.preRoll
        this.preRoll = []
        return { send, bargeIn: true }
      }
    } else {
      this.loudRun = 0
      // Learn the residual echo level from frames that are plainly echo.
      // Rise quickly, decay slowly, and never learn from loud frames.
      const ratio = micRms / reference
      const rate = ratio > this.echoRatio ? 0.1 : 0.01
      this.echoRatio = Math.min(0.5, Math.max(0.005, this.echoRatio + rate * (ratio - this.echoRatio)))
    }
    return { send: [silence(pcm)], bargeIn: false }
  }

  get isOpen(): boolean {
    return this.open
  }

  private reset(open: boolean): void {
    this.open = open
    this.loudRun = 0
    this.quietRun = 0
    this.preRoll = []
  }
}

function silence(pcm: ArrayBuffer): ArrayBuffer {
  return new ArrayBuffer(pcm.byteLength)
}
