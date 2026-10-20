import * as THREE from "three"
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js"

import { applyFace, writeFace, type FacePose, type FaceUniforms } from "./face-material"

/** Whole-body pose; the plug is all head, so this is head motion too. */
export interface BodyPose {
  yaw: number
  pitch: number
  roll: number
  /** Vertical offset (hops, bobbing), body units. */
  lift: number
  /** Squash and stretch, 1 neutral; volume is preserved. */
  stretch: number
  /** Per prong: outward bend and forward tilt, radians. */
  prongs: [ProngPose, ProngPose]
  /** Prong tip glow, 0..1 ("charging" while thinking). */
  glow: number
}

export interface ProngPose {
  bend: number
  tilt: number
}

export const NEUTRAL_BODY: BodyPose = {
  yaw: 0,
  pitch: 0,
  roll: 0,
  lift: 0,
  stretch: 1,
  prongs: [
    { bend: 0, tilt: 0 },
    { bend: 0, tilt: 0 },
  ],
  glow: 0,
}

const BRAND_BLUE = "#1B84FE"
const DEPTH_RATIO = 0.62
const SUPERELLIPSE = 3.1
const FACE_CENTER_Y = 0.03
const FLOOR_Y = -1.14
const CABLE_SEGMENTS = 48
const CABLE_RADIUS = 0.034
const CABLE_SIDES = 10

/**
 * The Assistant Core plug mascot, built procedurally: no asset to license
 * or download, and every proportion is tunable in code.
 */
export class PlugCharacter {
  readonly root = new THREE.Group()
  /** Pivot at the base of the body; head motion rotates around it. */
  private readonly body = new THREE.Group()
  private readonly prongPivots: THREE.Group[] = []
  private readonly prongMaterial: THREE.MeshPhysicalMaterial
  private readonly face: FaceUniforms
  private readonly cable: THREE.Mesh
  private readonly cablePositions: THREE.BufferAttribute
  private readonly cableNormals: THREE.BufferAttribute
  private readonly shadow: THREE.Mesh
  private readonly neckWorld = new THREE.Vector3()

  constructor() {
    const skin = new THREE.MeshPhysicalMaterial({
      color: BRAND_BLUE,
      roughness: 0.4,
      clearcoat: 0.55,
      clearcoatRoughness: 0.28,
      sheen: 0.15,
      sheenRoughness: 0.6,
      sheenColor: new THREE.Color("#B9DDFF"),
    })
    this.face = applyFace(skin, FACE_CENTER_Y)

    this.body.position.y = -0.55
    this.root.add(this.body)
    const head = new THREE.Mesh(bodyGeometry(), skin)
    head.position.y = 0.55
    this.body.add(head)

    this.prongMaterial = new THREE.MeshPhysicalMaterial({
      color: BRAND_BLUE,
      roughness: 0.32,
      clearcoat: 0.7,
      clearcoatRoughness: 0.2,
      emissive: new THREE.Color("#4DA7FF"),
      emissiveIntensity: 0,
    })
    const prongGeometry = new THREE.CapsuleGeometry(0.078, 0.26, 8, 20)
    prongGeometry.translate(0, 0.19, 0)
    prongGeometry.scale(1, 1, 0.78)
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group()
      pivot.position.set(side * 0.27, 0.55 + 0.45, 0)
      const prong = new THREE.Mesh(prongGeometry, this.prongMaterial)
      pivot.add(prong)
      this.body.add(pivot)
      this.prongPivots.push(pivot)
    }

    // Cable: a tube rebuilt in place every frame from the neck to the floor.
    const cableGeometry = new THREE.BufferGeometry()
    const vertexCount = (CABLE_SEGMENTS + 1) * (CABLE_SIDES + 1)
    this.cablePositions = new THREE.BufferAttribute(new Float32Array(vertexCount * 3), 3)
    this.cableNormals = new THREE.BufferAttribute(new Float32Array(vertexCount * 3), 3)
    this.cablePositions.setUsage(THREE.DynamicDrawUsage)
    this.cableNormals.setUsage(THREE.DynamicDrawUsage)
    cableGeometry.setAttribute("position", this.cablePositions)
    cableGeometry.setAttribute("normal", this.cableNormals)
    const indices: number[] = []
    for (let i = 0; i < CABLE_SEGMENTS; i++) {
      for (let j = 0; j < CABLE_SIDES; j++) {
        const a = i * (CABLE_SIDES + 1) + j
        const b = a + CABLE_SIDES + 1
        indices.push(a, b, a + 1, b, b + 1, a + 1)
      }
    }
    cableGeometry.setIndex(indices)
    this.cable = new THREE.Mesh(
      cableGeometry,
      new THREE.MeshPhysicalMaterial({ color: BRAND_BLUE, roughness: 0.45, clearcoat: 0.3 }),
    )
    this.cable.frustumCulled = false
    this.root.add(this.cable)

    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1.7, 0.9),
      new THREE.MeshBasicMaterial({
        map: shadowTexture(),
        transparent: true,
        depthWrite: false,
        color: "#0D416F",
      }),
    )
    this.shadow.rotation.x = -Math.PI / 2
    this.shadow.position.y = FLOOR_Y + 0.001
    this.root.add(this.shadow)
  }

  /** Lowest point of the character; the camera frames from here. */
  static readonly floorY = FLOOR_Y

  apply(face: FacePose, pose: BodyPose, time: number): void {
    writeFace(this.face, face)
    const stretch = pose.stretch
    const widen = 1 / Math.sqrt(stretch)
    this.body.scale.set(widen, stretch, widen)
    this.body.position.y = -0.55 + pose.lift
    this.body.rotation.set(pose.pitch, pose.yaw, pose.roll, "YXZ")
    this.prongPivots.forEach((pivot, index) => {
      const side = index === 0 ? -1 : 1
      const prong = pose.prongs[index]
      pivot.rotation.set(prong.tilt, 0, -side * prong.bend)
    })
    this.prongMaterial.emissiveIntensity = pose.glow * 0.9

    // Shadow tightens and darkens as the body comes closer to the floor.
    const height = Math.max(0, pose.lift + 0.06)
    const spread = 1 + height * 1.2
    this.shadow.scale.set(spread, spread, 1)
    ;(this.shadow.material as THREE.MeshBasicMaterial).opacity = 0.55 / (1 + height * 3)

    this.updateCable(time)
  }

  private updateCable(time: number): void {
    this.root.updateMatrixWorld()
    // The neck tip in root space follows every body motion.
    this.neckWorld.set(0, 0.55 - 0.66, 0)
    this.body.localToWorld(this.neckWorld)
    this.root.worldToLocal(this.neckWorld)
    const start = this.neckWorld
    const down = new THREE.Vector3(0, -1, 0).applyQuaternion(this.body.quaternion).normalize()
    const sway = Math.sin(time * 0.7) * 0.015
    const curve = new THREE.CatmullRomCurve3(
      [
        start.clone(),
        start.clone().addScaledVector(down, 0.12),
        new THREE.Vector3(start.x * 0.5 - 0.06 + sway, (start.y + FLOOR_Y) / 2 - 0.05, -0.08),
        new THREE.Vector3(-0.28, FLOOR_Y + CABLE_RADIUS + 0.02, -0.22),
        new THREE.Vector3(-0.75, FLOOR_Y + CABLE_RADIUS, -0.45),
        new THREE.Vector3(-1.6, FLOOR_Y + CABLE_RADIUS, -0.9),
      ],
      false,
      "centripetal",
    )
    const frames = curve.computeFrenetFrames(CABLE_SEGMENTS, false)
    const point = new THREE.Vector3()
    const normal = new THREE.Vector3()
    const positions = this.cablePositions.array as Float32Array
    const normals = this.cableNormals.array as Float32Array
    for (let i = 0; i <= CABLE_SEGMENTS; i++) {
      curve.getPointAt(i / CABLE_SEGMENTS, point)
      const n = frames.normals[i]
      const b = frames.binormals[i]
      for (let j = 0; j <= CABLE_SIDES; j++) {
        const angle = (j / CABLE_SIDES) * Math.PI * 2
        const sin = Math.sin(angle)
        const cos = -Math.cos(angle)
        normal.set(cos * n.x + sin * b.x, cos * n.y + sin * b.y, cos * n.z + sin * b.z).normalize()
        const k = (i * (CABLE_SIDES + 1) + j) * 3
        positions[k] = point.x + CABLE_RADIUS * normal.x
        positions[k + 1] = point.y + CABLE_RADIUS * normal.y
        positions[k + 2] = point.z + CABLE_RADIUS * normal.z
        normals[k] = normal.x
        normals[k + 1] = normal.y
        normals[k + 2] = normal.z
      }
    }
    this.cablePositions.needsUpdate = true
    this.cableNormals.needsUpdate = true
  }
}

/**
 * Body as a lathe with a superellipse cross-section: a flat-fronted,
 * rounded plug head that tapers to the neck, smooth everywhere.
 */
function bodyGeometry(): THREE.BufferGeometry {
  const path = new THREE.Path()
  path.moveTo(0, -0.665)
  path.quadraticCurveTo(0.075, -0.665, 0.09, -0.63)
  path.lineTo(0.13, -0.56)
  path.quadraticCurveTo(0.16, -0.5, 0.2, -0.47)
  path.bezierCurveTo(0.48, -0.45, 0.565, -0.3, 0.565, -0.02)
  path.lineTo(0.565, 0.33)
  path.quadraticCurveTo(0.565, 0.45, 0.445, 0.45)
  path.lineTo(0, 0.45)
  const profile = path.getSpacedPoints(110)

  const rings = 96
  const positions: number[] = []
  const indices: number[] = []
  const exponent = 2 / SUPERELLIPSE
  for (const point of profile) {
    for (let j = 0; j <= rings; j++) {
      const theta = (j / rings) * Math.PI * 2
      const c = Math.cos(theta)
      const s = Math.sin(theta)
      const x = Math.sign(c) * Math.abs(c) ** exponent
      const z = Math.sign(s) * Math.abs(s) ** exponent
      positions.push(point.x * x, point.y, point.x * DEPTH_RATIO * z)
    }
  }
  for (let i = 0; i < profile.length - 1; i++) {
    for (let j = 0; j < rings; j++) {
      const a = i * (rings + 1) + j
      const b = a + rings + 1
      indices.push(a, a + 1, b, b, a + 1, b + 1)
    }
  }
  let geometry = new THREE.BufferGeometry()
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry = mergeVertices(geometry, 1e-5)
  geometry.computeVertexNormals()
  return geometry
}

function shadowTexture(): THREE.Texture {
  const canvas = document.createElement("canvas")
  canvas.width = 256
  canvas.height = 128
  const context = canvas.getContext("2d")!
  const gradient = context.createRadialGradient(128, 64, 0, 128, 64, 128)
  gradient.addColorStop(0, "rgba(255,255,255,1)")
  gradient.addColorStop(0.35, "rgba(255,255,255,0.55)")
  gradient.addColorStop(1, "rgba(255,255,255,0)")
  context.setTransform(1, 0, 0, 0.5, 0, 32)
  context.fillStyle = gradient
  context.fillRect(0, 0, 256, 256)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}
