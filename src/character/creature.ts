import * as THREE from "three"
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js"

import { createPlushMaterial, writeFace, type FacePose, type FaceUniforms } from "./face-material"

export interface EarPose {
  /** Lean away from upright, radians (droopy ears fall outward). */
  spread: number
  /** Curl along the ear, radians: > 0 tips back, < 0 tips forward. */
  bend: number
}

export interface ArmPose {
  /** Outward / upward lift from hanging, radians. */
  raise: number
  /** Forward (+) or back swing, radians. */
  swing: number
}

/** Whole-body pose. Head angles are split between the head and the body. */
export interface BodyPose {
  yaw: number
  pitch: number
  roll: number
  /** Vertical offset (hops, bobbing), body units. */
  lift: number
  /** Squash and stretch, 1 neutral; volume is preserved. */
  stretch: number
  ears: [EarPose, EarPose]
  arms: [ArmPose, ArmPose]
  /** Sprout sway, radians. */
  sprout: number
  /** Sprout glow, 0..1 ("an idea is growing" while thinking). */
  glow: number
}

export const NEUTRAL_BODY: BodyPose = {
  yaw: 0,
  pitch: 0,
  roll: 0,
  lift: 0,
  stretch: 1,
  ears: [
    { spread: 0.32, bend: 0.2 },
    { spread: 0.32, bend: 0.2 },
  ],
  arms: [
    { raise: 0, swing: 0 },
    { raise: 0, swing: 0 },
  ],
  sprout: 0,
  glow: 0,
}

const FLOOR_Y = -1
const HEAD_R = 0.6
/** Neck pivot above the floor, inside the squash group. */
const NECK_Y = 0.6
/** Head center above the neck pivot. */
const HEAD_UP = 0.42
const EAR_LENGTH = 0.6
const EAR_WIDTH = 0.12
const EAR_RINGS = 28
const EAR_SIDES = 28

const FUR = new THREE.Color("#FFF7F0")
const BELLY = new THREE.Color("#FFFFFF")
const INNER_EAR = new THREE.Color("#FFB4C2")
const SPROUT = new THREE.Color("#7DDBA8")

/**
 * "Mochi": a small plush spirit with long ears and a sprout, built
 * procedurally so every proportion stays tunable in code and nothing has to
 * be downloaded or licensed.
 */
export class Creature {
  readonly root = new THREE.Group()
  /** Meshes the pointer can poke. */
  readonly hitTargets: THREE.Object3D[] = []
  private readonly liftGroup = new THREE.Group()
  private readonly squash = new THREE.Group()
  private readonly head = new THREE.Group()
  private readonly ears: Ear[] = []
  private readonly arms: THREE.Group[] = []
  private readonly sprout = new THREE.Group()
  private readonly sproutMaterial: THREE.MeshPhysicalMaterial
  private readonly halo: THREE.Sprite
  private readonly face: FaceUniforms
  private readonly shadow: THREE.Mesh
  private shadowStrength = 0.4

  constructor() {
    const fur = createPlushMaterial({ color: "#FFFFFF", vertexColors: true }).material
    const headPlush = createPlushMaterial({ color: "#FFFFFF", vertexColors: true, face: true })
    this.face = headPlush.face!

    this.root.add(this.liftGroup)
    this.squash.position.y = FLOOR_Y
    this.liftGroup.add(this.squash)

    // Body.
    const body = new THREE.Mesh(bodyGeometry(), fur)
    this.squash.add(body)
    const tail = new THREE.Mesh(blobGeometry(0.11, (d) => FUR.clone().multiplyScalar(0.97 + 0.03 * d.z)), fur)
    tail.position.set(0, 0.2, -0.31)
    this.squash.add(tail)
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group()
      pivot.position.set(side * 0.255, 0.47, 0.05)
      const arm = new THREE.Mesh(armGeometry(), fur)
      pivot.add(arm)
      this.squash.add(pivot)
      this.arms.push(pivot)
    }
    // Feet stay planted: they lift with hops but never squash.
    for (const side of [-1, 1]) {
      const foot = new THREE.Mesh(footGeometry(), fur)
      foot.position.set(side * 0.16, FLOOR_Y + 0.055, 0.1)
      foot.rotation.y = side * 0.25
      this.liftGroup.add(foot)
    }

    // Head.
    this.head.position.y = NECK_Y
    this.squash.add(this.head)
    const headMesh = new THREE.Mesh(headGeometry(), headPlush.material)
    headMesh.position.y = HEAD_UP
    this.head.add(headMesh)
    this.hitTargets.push(headMesh, body)

    for (const side of [-1, 1]) {
      const ear = new Ear(fur)
      const base = sculptHead(new THREE.Vector3(side * 0.5, 0.86, -0.1).normalize(), new THREE.Vector3())
      ear.pivot.position.copy(base).multiplyScalar(0.9)
      ear.pivot.position.y += HEAD_UP
      this.head.add(ear.pivot)
      this.ears.push(ear)
    }

    this.sproutMaterial = new THREE.MeshPhysicalMaterial({
      color: SPROUT,
      roughness: 0.45,
      clearcoat: 0.6,
      clearcoatRoughness: 0.3,
      sheen: 0.5,
      sheenColor: new THREE.Color("#E6FFF0"),
      emissive: new THREE.Color("#6CFFB8"),
      emissiveIntensity: 0,
    })
    const top = sculptHead(new THREE.Vector3(0, 1, 0.12).normalize(), new THREE.Vector3())
    this.sprout.position.copy(top).multiplyScalar(0.97)
    this.sprout.position.y += HEAD_UP
    this.sprout.rotation.x = 0.12
    this.head.add(this.sprout)
    const stem = new THREE.Mesh(
      new THREE.TubeGeometry(
        new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, -0.02, 0), new THREE.Vector3(0, 0.07, 0), new THREE.Vector3(0.015, 0.13, 0)),
        12,
        0.013,
        8,
      ),
      this.sproutMaterial,
    )
    this.sprout.add(stem)
    for (const side of [-1, 1]) {
      const leaf = new THREE.Mesh(leafGeometry(), this.sproutMaterial)
      leaf.position.set(0.015, 0.13, 0)
      leaf.rotation.set(side * 0.15, side < 0 ? Math.PI : 0, 0.45)
      leaf.scale.setScalar(side < 0 ? 0.85 : 1)
      this.sprout.add(leaf)
    }
    this.halo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: radialTexture([
          [0, "rgba(255,255,255,1)"],
          [0.25, "rgba(255,255,255,0.45)"],
          [1, "rgba(255,255,255,0)"],
        ]),
        color: "#9DFFD0",
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        opacity: 0,
      }),
    )
    this.halo.position.set(0.015, 0.14, 0)
    this.halo.scale.setScalar(0.5)
    this.sprout.add(this.halo)

    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1.6, 1.0),
      new THREE.MeshBasicMaterial({
        map: radialTexture(
          [
            [0, "rgba(255,255,255,1)"],
            [0.3, "rgba(255,255,255,0.6)"],
            [1, "rgba(255,255,255,0)"],
          ],
          0.62,
        ),
        transparent: true,
        depthWrite: false,
        color: "#3B2F63",
      }),
    )
    this.shadow.rotation.x = -Math.PI / 2
    this.shadow.position.y = FLOOR_Y + 0.002
    this.root.add(this.shadow)
  }

  static readonly floorY = FLOOR_Y

  /** Shadow tint follows the page theme. */
  setShadowColor(color: THREE.ColorRepresentation, strength: number): void {
    const material = this.shadow.material as THREE.MeshBasicMaterial
    material.color.set(color)
    this.shadowStrength = strength
  }

  apply(face: FacePose, pose: BodyPose, time: number): void {
    writeFace(this.face, face, time)
    this.liftGroup.position.y = Math.max(pose.lift, -0.05)
    const widen = 1 / Math.sqrt(pose.stretch)
    this.squash.scale.set(widen, pose.stretch, widen)
    // The body follows the head a little; the neck takes the rest.
    this.squash.rotation.set(pose.pitch * 0.22, pose.yaw * 0.3, pose.roll * 0.35, "YXZ")
    this.head.rotation.set(pose.pitch * 0.85, pose.yaw * 0.75, pose.roll * 0.7, "YXZ")

    this.ears.forEach((ear, index) => {
      const side = index === 0 ? -1 : 1
      const p = pose.ears[index]
      ear.pivot.rotation.set(-0.18, side * 0.12, -side * p.spread)
      ear.bend(p.bend)
    })
    this.arms.forEach((pivot, index) => {
      const side = index === 0 ? -1 : 1
      const p = pose.arms[index]
      pivot.rotation.set(-p.swing, 0, side * (0.32 + p.raise), "XZY")
    })

    this.sprout.rotation.z = pose.sprout
    this.sproutMaterial.emissiveIntensity = pose.glow * 0.85
    const halo = this.halo.material as THREE.SpriteMaterial
    halo.opacity = pose.glow * 0.75
    this.halo.scale.setScalar(0.38 + pose.glow * 0.2)

    // Shadow tightens and darkens as the body comes closer to the floor.
    const height = Math.max(0, pose.lift + 0.03)
    const spread = 1 + height * 1.4
    this.shadow.scale.set(spread, spread, 1)
    ;(this.shadow.material as THREE.MeshBasicMaterial).opacity = this.shadowStrength / (1 + height * 4)
  }
}

/** One long ear, curled in place each frame along its length. */
class Ear {
  readonly pivot = new THREE.Group()
  private readonly geometry: THREE.BufferGeometry
  private readonly basePositions: Float32Array
  private readonly baseNormals: Float32Array
  private readonly ringT: Float32Array
  private lastBend = Number.NaN

  constructor(material: THREE.Material) {
    this.geometry = earGeometry()
    this.basePositions = (this.geometry.attributes.position.array as Float32Array).slice()
    this.baseNormals = (this.geometry.attributes.normal.array as Float32Array).slice()
    this.ringT = (this.geometry.attributes.ringT.array as Float32Array).slice()
    ;(this.geometry.attributes.position as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage)
    ;(this.geometry.attributes.normal as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage)
    const mesh = new THREE.Mesh(this.geometry, material)
    mesh.frustumCulled = false
    this.pivot.add(mesh)
  }

  bend(amount: number): void {
    if (Math.abs(amount - this.lastBend) < 1e-4) return
    this.lastBend = amount
    // Centerline of the curled ear, sampled per ring.
    const steps = EAR_RINGS
    const cy = new Float32Array(steps + 1)
    const cz = new Float32Array(steps + 1)
    const angle = (t: number) => amount * Math.pow(t, 1.4)
    let y = 0
    let z = 0
    for (let i = 0; i <= steps; i++) {
      cy[i] = y
      cz[i] = z
      const t = (i + 0.5) / steps
      const a = angle(t)
      y += (Math.cos(a) * EAR_LENGTH) / steps
      z -= (Math.sin(a) * EAR_LENGTH) / steps
    }
    const positions = this.geometry.attributes.position.array as Float32Array
    const normals = this.geometry.attributes.normal.array as Float32Array
    const count = positions.length / 3
    for (let v = 0; v < count; v++) {
      const t = this.ringT[v]
      const f = t * steps
      const i = Math.min(steps - 1, Math.floor(f))
      const k = f - i
      const py = cy[i] + (cy[i + 1] - cy[i]) * k
      const pz = cz[i] + (cz[i + 1] - cz[i]) * k
      const a = angle(t)
      const s = Math.sin(a)
      const c = Math.cos(a)
      const j = v * 3
      const bx = this.basePositions[j]
      const by = this.basePositions[j + 1] - t * EAR_LENGTH
      const bz = this.basePositions[j + 2]
      // Offset from the centerline in the bent frame: d = (0, c, -s), ez = (0, s, c).
      positions[j] = bx
      positions[j + 1] = py + by * c + bz * s
      positions[j + 2] = pz - by * s + bz * c
      const nx = this.baseNormals[j]
      const ny = this.baseNormals[j + 1]
      const nz = this.baseNormals[j + 2]
      normals[j] = nx
      normals[j + 1] = ny * c + nz * s
      normals[j + 2] = -ny * s + nz * c
    }
    this.geometry.attributes.position.needsUpdate = true
    this.geometry.attributes.normal.needsUpdate = true
  }
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Head shape from a unit direction: wide mochi cheeks, a soft flat face. */
function sculptHead(d: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  const cheeks = smoothstep(0.3, -0.5, d.y) * (1 - 0.4 * Math.abs(d.z))
  const x = d.x * 1.1 * (1 + 0.075 * cheeks)
  let y = d.y * 0.9
  if (d.y < 0) y *= 0.95
  const z = d.z * (d.z > 0 ? 0.92 : 0.97) * (1 + 0.04 * cheeks)
  return out.set(x, y, z).multiplyScalar(HEAD_R)
}

function headGeometry(): THREE.BufferGeometry {
  let geometry: THREE.BufferGeometry = new THREE.SphereGeometry(1, 160, 112)
  geometry.deleteAttribute("uv")
  geometry.deleteAttribute("normal")
  geometry = mergeVertices(geometry, 1e-6)
  const position = geometry.attributes.position as THREE.BufferAttribute
  const faceDir = new Float32Array(position.count * 3)
  const colors = new Float32Array(position.count * 3)
  const d = new THREE.Vector3()
  const p = new THREE.Vector3()
  const color = new THREE.Color()
  for (let i = 0; i < position.count; i++) {
    d.fromBufferAttribute(position, i).normalize()
    faceDir.set([d.x, d.y, d.z], i * 3)
    sculptHead(d, p)
    position.setXYZ(i, p.x, p.y, p.z)
    // Baked occlusion under the chin, where the head meets the body.
    const occlusion = 1 - 0.22 * smoothstep(-0.55, -0.98, d.y)
    color.copy(FUR).multiplyScalar(occlusion)
    colors.set([color.r, color.g, color.b], i * 3)
  }
  geometry.setAttribute("faceDir", new THREE.BufferAttribute(faceDir, 3))
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3))
  geometry.computeVertexNormals()
  return geometry
}

function bodyGeometry(): THREE.BufferGeometry {
  const curve = new THREE.SplineCurve(
    [
      [0, 0.015],
      [0.17, 0.02],
      [0.28, 0.06],
      [0.345, 0.15],
      [0.365, 0.27],
      [0.345, 0.39],
      [0.29, 0.5],
      [0.2, 0.61],
      [0.09, 0.69],
      [0, 0.71],
    ].map(([x, y]) => new THREE.Vector2(x, y)),
  )
  const points = curve.getPoints(90)
  points[0].x = 0
  points[points.length - 1].x = 0
  let geometry: THREE.BufferGeometry = new THREE.LatheGeometry(points, 96)
  geometry.deleteAttribute("uv")
  geometry.deleteAttribute("normal")
  geometry = mergeVertices(geometry, 1e-6)
  const position = geometry.attributes.position as THREE.BufferAttribute
  const colors = new Float32Array(position.count * 3)
  const color = new THREE.Color()
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i)
    const y = position.getY(i)
    const z = position.getZ(i) * 0.9
    position.setZ(i, z)
    const phi = Math.atan2(x, z)
    const belly = 1 - smoothstep(0.7, 1, Math.hypot(phi / 1.0, (y - 0.27) / 0.22))
    color.copy(FUR).lerp(BELLY, belly)
    const occlusion = (1 - 0.32 * smoothstep(0.46, 0.68, y)) * (1 - 0.18 * smoothstep(0.12, 0.02, y))
    color.multiplyScalar(occlusion)
    colors.set([color.r, color.g, color.b], i * 3)
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3))
  geometry.computeVertexNormals()
  return geometry
}

/** Ear: a flattened, tapering capsule with a pink inner face. */
function earGeometry(): THREE.BufferGeometry {
  const positions: number[] = []
  const colors: number[] = []
  const ringT: number[] = []
  const indices: number[] = []
  const color = new THREE.Color()
  for (let i = 0; i <= EAR_RINGS; i++) {
    const t = i / EAR_RINGS
    // Wide in the middle, rounded at the tip, embedded at the base.
    const r = EAR_WIDTH * (0.72 + 0.42 * Math.sin(Math.PI * Math.min(1, t * 1.05))) * Math.sqrt(Math.max(0, 1 - Math.pow(t, 5)))
    for (let j = 0; j <= EAR_SIDES; j++) {
      const a = (j / EAR_SIDES) * Math.PI * 2
      const cx = Math.sin(a)
      const cz = Math.cos(a)
      // Front face slightly cupped, back rounded.
      const depth = cz > 0 ? 0.42 : 0.55
      positions.push(cx * r, t * EAR_LENGTH, cz * r * depth - (cz > 0 ? 0.012 * (1 - cx * cx) * Math.sin(Math.PI * t) : 0))
      const inner =
        smoothstep(0.35, 0.7, cz) * smoothstep(0.08, 0.22, t) * smoothstep(0.98, 0.82, t) * smoothstep(0.92, 0.6, Math.abs(cx))
      color.copy(FUR).lerp(INNER_EAR, inner)
      color.multiplyScalar(1 - 0.18 * smoothstep(0.15, 0, t))
      colors.push(color.r, color.g, color.b)
      ringT.push(t)
    }
  }
  for (let i = 0; i < EAR_RINGS; i++) {
    for (let j = 0; j < EAR_SIDES; j++) {
      const a = i * (EAR_SIDES + 1) + j
      const b = a + EAR_SIDES + 1
      indices.push(a, a + 1, b, b, a + 1, b + 1)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3))
  geometry.setAttribute("ringT", new THREE.Float32BufferAttribute(ringT, 1))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

function armGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.CapsuleGeometry(0.074, 0.15, 10, 20)
  geometry.translate(0, -0.115, 0)
  geometry.scale(1, 1, 0.92)
  return tint(geometry, (p) => FUR.clone().multiplyScalar(1 - 0.12 * smoothstep(-0.02, 0.05, p.y)))
}

function footGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.SphereGeometry(1, 32, 20)
  geometry.scale(0.125, 0.07, 0.16)
  return tint(geometry, (p) => FUR.clone().lerp(INNER_EAR, smoothstep(-0.02, -0.06, p.y) * 0.6).multiplyScalar(1 - 0.08 * smoothstep(0.02, 0.07, p.y)))
}

function blobGeometry(radius: number, colorAt: (d: THREE.Vector3) => THREE.Color): THREE.BufferGeometry {
  const geometry = new THREE.SphereGeometry(radius, 28, 20)
  return tint(geometry, (p) => colorAt(p.clone().normalize()))
}

function leafGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.SphereGeometry(1, 24, 12)
  const position = geometry.attributes.position as THREE.BufferAttribute
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i)
    const y = position.getY(i)
    const z = position.getZ(i)
    const u = (x + 1) / 2
    // Pointed at both ends, widest a third of the way along, slightly cupped.
    const width = Math.pow(Math.sin(Math.PI * u), 0.8) * (1 - 0.25 * u)
    position.setXYZ(i, u * 0.11, y * 0.012 + 0.012 * Math.sin(Math.PI * u) * Math.abs(z), z * 0.045 * width)
  }
  geometry.computeVertexNormals()
  return geometry
}

function tint(geometry: THREE.BufferGeometry, colorAt: (p: THREE.Vector3) => THREE.Color): THREE.BufferGeometry {
  const position = geometry.attributes.position as THREE.BufferAttribute
  const colors = new Float32Array(position.count * 3)
  const p = new THREE.Vector3()
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i)
    const c = colorAt(p)
    colors.set([c.r, c.g, c.b], i * 3)
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3))
  return geometry
}

function radialTexture(stops: Array<[number, string]>, squash = 1): THREE.Texture {
  const canvas = document.createElement("canvas")
  canvas.width = 256
  canvas.height = 256
  const context = canvas.getContext("2d")!
  const gradient = context.createRadialGradient(128, 128, 0, 128, 128, 128)
  for (const [offset, color] of stops) gradient.addColorStop(offset, color)
  context.setTransform(1, 0, 0, squash, 0, 128 * (1 - squash))
  context.fillStyle = gradient
  context.fillRect(0, 0, 256, 256)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}
