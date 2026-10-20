/** Damped spring toward a target; stable for any frame time. */
export class Spring {
  velocity = 0

  constructor(
    public value: number,
    /** Angular frequency, rad/s: how fast it reaches the target. */
    public frequency = 8,
    /** 1 = critically damped, < 1 overshoots and wobbles. */
    public damping = 1,
  ) {}

  update(target: number, dt: number): number {
    // Semi-implicit Euler, sub-stepped so long frames stay stable.
    const steps = Math.max(1, Math.ceil(dt / 0.008))
    const h = dt / steps
    const w = this.frequency
    for (let i = 0; i < steps; i++) {
      const acceleration = w * w * (target - this.value) - 2 * this.damping * w * this.velocity
      this.velocity += acceleration * h
      this.value += this.velocity * h
    }
    return this.value
  }

  /** Add an instantaneous push (velocity units). */
  kick(velocity: number): void {
    this.velocity += velocity
  }
}

/** Exponential approach with a time constant, for slow blends. */
export function approach(current: number, target: number, dt: number, seconds: number): number {
  return target + (current - target) * Math.exp(-dt / Math.max(seconds, 1e-4))
}

/** Seeded RNG (mulberry32), so behavior is reproducible in tests. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Smooth 1D value noise in -1..1. */
export function noise(t: number, seed = 0): number {
  const i = Math.floor(t)
  const f = t - i
  const hash = (n: number) => {
    const x = Math.sin((n + seed * 101.3) * 127.1) * 43758.5453
    return (x - Math.floor(x)) * 2 - 1
  }
  const u = f * f * (3 - 2 * f)
  return hash(i) * (1 - u) + hash(i + 1) * u
}
