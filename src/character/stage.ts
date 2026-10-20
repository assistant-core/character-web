import * as THREE from "three"
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js"

import { Creature } from "./creature"

export type Theme = "light" | "dark"

interface Palette {
  top: string
  bottom: string
  glow: string
  glow2: string
  floor: string
  particles: [string, string]
  particleOpacity: number
  stars: number
  shadow: string
  shadowStrength: number
  key: number
  rimA: string
  rimB: string
  hemiSky: string
  hemiGround: string
  hemi: number
}

const PALETTES: Record<Theme, Palette> = {
  light: {
    top: "#A9BEFF",
    bottom: "#FAD6E6",
    glow: "#F3EEFF",
    glow2: "#FFC6B3",
    floor: "#E7C4E4",
    particles: ["#FFFFFF", "#FFF0F6"],
    particleOpacity: 0.9,
    stars: 0,
    shadow: "#4A2F78",
    shadowStrength: 0.4,
    key: 2.6,
    rimA: "#B4CCFF",
    rimB: "#FFC2DA",
    hemiSky: "#EEF2FF",
    hemiGround: "#F3E2EC",
    hemi: 0.95,
  },
  dark: {
    top: "#0B1030",
    bottom: "#2A1840",
    glow: "#4B4FA8",
    glow2: "#7A3B78",
    floor: "#3A2A5C",
    particles: ["#BFD7FF", "#FFC4E1"],
    particleOpacity: 0.9,
    stars: 1,
    shadow: "#05030F",
    shadowStrength: 0.55,
    key: 2.1,
    rimA: "#7FA6FF",
    rimB: "#FF8CC6",
    hemiSky: "#B9C6FF",
    hemiGround: "#4A2E5E",
    hemi: 0.75,
  },
}

const BACKDROP_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`

const BACKDROP_FRAGMENT = /* glsl */ `
uniform vec3 uTop;
uniform vec3 uBottom;
uniform vec3 uGlow;
uniform vec3 uGlow2;
uniform vec3 uFloor;
uniform vec2 uResolution;
uniform vec2 uCenter;
uniform float uTime;
uniform float uStars;
varying vec2 vUv;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  float aspect = uResolution.x / uResolution.y;
  vec2 uv = vUv;
  vec3 col = mix(uBottom, uTop, smoothstep(0.05, 1.0, uv.y));
  // Halo behind the character and a warm bloom low on one side.
  vec2 c = (uv - uCenter) * vec2(aspect, 1.0);
  col = mix(col, uGlow, exp(-dot(c, c) * 3.2) * 0.55);
  vec2 c2 = (uv - vec2(0.88, 0.12)) * vec2(aspect, 1.0);
  col = mix(col, uGlow2, exp(-dot(c2, c2) * 4.0) * 0.45);
  vec2 c3 = (uv - vec2(0.1, 0.85)) * vec2(aspect, 1.0);
  col = mix(col, uGlow2, exp(-dot(c3, c3) * 6.0) * 0.18);
  // A soft pool of light on the floor under the character.
  vec2 f = (uv - vec2(uCenter.x, uCenter.y - 0.26)) * vec2(aspect * 0.9, 3.6);
  col = mix(col, uFloor, exp(-dot(f, f) * 2.2) * 0.5);

  if (uStars > 0.0) {
    vec2 grid = uv * vec2(aspect, 1.0) * 60.0;
    vec2 cell = floor(grid);
    float h = hash(cell);
    if (h > 0.965) {
      vec2 pos = cell + 0.5 + (vec2(hash(cell + 1.3), hash(cell + 7.1)) - 0.5) * 0.7;
      float d = length(grid - pos);
      float twinkle = 0.55 + 0.45 * sin(uTime * (0.6 + h * 2.0) + h * 40.0);
      float star = smoothstep(0.12 + 0.1 * fract(h * 13.0), 0.0, d) * twinkle;
      col += vec3(0.85, 0.9, 1.0) * star * uStars * smoothstep(0.2, 0.9, uv.y) * 0.8;
    }
  }

  float vignette = smoothstep(0.35, 1.25, length((uv - vec2(0.5, 0.52)) * vec2(aspect, 1.0)));
  col *= 1.0 - vignette * 0.22;
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
  // Dither in display space to hide banding in the long gradients.
  gl_FragColor.rgb += (hash(gl_FragCoord.xy + fract(uTime)) - 0.5) / 255.0;
}
`

const PARTICLE_VERTEX = /* glsl */ `
attribute float aSeed;
uniform float uTime;
uniform float uPixelRatio;
uniform float uHeight;
varying float vSeed;
varying float vFade;
void main() {
  vec3 p = position;
  float speed = 0.04 + aSeed * 0.06;
  p.y = mod(p.y + uTime * speed + aSeed * 10.0, uHeight) - uHeight * 0.45;
  p.x += sin(uTime * 0.3 + aSeed * 30.0) * 0.12;
  p.z += cos(uTime * 0.25 + aSeed * 20.0) * 0.08;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float size = mix(6.0, 22.0, pow(fract(aSeed * 7.31), 2.0));
  gl_PointSize = size * uPixelRatio * (3.0 / -mv.z);
  vSeed = aSeed;
  // Fade in and out at the ends of the loop.
  float y01 = (p.y + uHeight * 0.45) / uHeight;
  vFade = smoothstep(0.0, 0.15, y01) * smoothstep(1.0, 0.7, y01);
}
`

const PARTICLE_FRAGMENT = /* glsl */ `
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform float uOpacity;
uniform float uTime;
varying float vSeed;
varying float vFade;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r = length(q);
  float disc = smoothstep(1.0, 0.0, r);
  disc = disc * disc;
  float twinkle = 0.6 + 0.4 * sin(uTime * (1.0 + vSeed * 2.0) + vSeed * 50.0);
  vec3 col = mix(uColorA, uColorB, fract(vSeed * 3.7));
  gl_FragColor = vec4(col, disc * uOpacity * twinkle * vFade);
  #include <colorspace_fragment>
}
`

const PARTICLE_COUNT = 90

/**
 * Renderer, camera, lights and a painted backdrop for the character. The
 * backdrop is drawn in the scene so the soft light around the character and
 * the page background are one image.
 */
export class Stage {
  readonly renderer: THREE.WebGLRenderer
  readonly scene = new THREE.Scene()
  readonly camera = new THREE.PerspectiveCamera(26, 1, 0.1, 50)
  readonly character = new Creature()
  private readonly observer: ResizeObserver
  private readonly backdrop: THREE.ShaderMaterial
  private readonly particles: THREE.ShaderMaterial
  private readonly key: THREE.DirectionalLight
  private readonly rimA: THREE.DirectionalLight
  private readonly rimB: THREE.DirectionalLight
  private readonly hemi: THREE.HemisphereLight
  private readonly raycaster = new THREE.Raycaster()
  private insets = { top: 72, bottom: 200 }
  private readonly target = new THREE.Vector3()

  constructor(private readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    // Khronos PBR Neutral keeps pastel hues true and whites white.
    this.renderer.toneMapping = THREE.NeutralToneMapping
    this.renderer.toneMappingExposure = 1.05
    const canvas = this.renderer.domElement
    canvas.setAttribute("aria-hidden", "true")
    container.appendChild(canvas)

    const pmrem = new THREE.PMREMGenerator(this.renderer)
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    this.scene.environmentIntensity = 0.55
    pmrem.dispose()

    this.backdrop = new THREE.ShaderMaterial({
      vertexShader: BACKDROP_VERTEX,
      fragmentShader: BACKDROP_FRAGMENT,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color() },
        uBottom: { value: new THREE.Color() },
        uGlow: { value: new THREE.Color() },
        uGlow2: { value: new THREE.Color() },
        uFloor: { value: new THREE.Color() },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uCenter: { value: new THREE.Vector2(0.5, 0.55) },
        uTime: { value: 0 },
        uStars: { value: 0 },
      },
    })
    const backdrop = new THREE.Mesh(fullscreenTriangle(), this.backdrop)
    backdrop.frustumCulled = false
    backdrop.renderOrder = -10
    this.scene.add(backdrop)

    this.particles = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: PARTICLE_FRAGMENT,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: this.renderer.getPixelRatio() },
        uHeight: { value: 3.4 },
        uColorA: { value: new THREE.Color() },
        uColorB: { value: new THREE.Color() },
        uOpacity: { value: 1 },
      },
    })
    this.scene.add(particleField(this.particles))

    this.key = new THREE.DirectionalLight("#FFF1E2", 2.5)
    this.key.position.set(-2.4, 3.2, 3.4)
    this.rimA = new THREE.DirectionalLight("#A8C8FF", 2.6)
    this.rimA.position.set(2.8, 1.8, -2.6)
    this.rimB = new THREE.DirectionalLight("#FFB3D1", 2.0)
    this.rimB.position.set(-2.8, 0.6, -2.2)
    this.hemi = new THREE.HemisphereLight("#E6EEFF", "#FFD9CF", 1)
    this.scene.add(this.key, this.rimA, this.rimB, this.hemi, this.character.root)

    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(container)
    this.setTheme("light")
    this.resize()
  }

  setTheme(theme: Theme): void {
    const p = PALETTES[theme]
    const u = this.backdrop.uniforms
    u.uTop.value.set(p.top)
    u.uBottom.value.set(p.bottom)
    u.uGlow.value.set(p.glow)
    u.uGlow2.value.set(p.glow2)
    u.uFloor.value.set(p.floor)
    u.uStars.value = p.stars
    this.particles.uniforms.uColorA.value.set(p.particles[0])
    this.particles.uniforms.uColorB.value.set(p.particles[1])
    this.particles.uniforms.uOpacity.value = p.particleOpacity
    this.key.intensity = p.key
    this.rimA.color.set(p.rimA)
    this.rimB.color.set(p.rimB)
    this.hemi.color.set(p.hemiSky)
    this.hemi.groundColor.set(p.hemiGround)
    this.hemi.intensity = p.hemi
    this.character.setShadowColor(p.shadow, p.shadowStrength)
  }

  /** Screen space the page UI covers, so the character is framed between. */
  setInsets(top: number, bottom: number): void {
    if (top === this.insets.top && bottom === this.insets.bottom) return
    this.insets = { top, bottom }
    this.resize()
  }

  /** Whether a client-space point lands on the character. */
  hits(clientX: number, clientY: number): boolean {
    const rect = this.canvas.getBoundingClientRect()
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1)
    this.raycaster.setFromCamera(ndc, this.camera)
    return this.raycaster.intersectObjects(this.character.hitTargets, false).length > 0
  }

  render(time: number): void {
    this.backdrop.uniforms.uTime.value = time
    this.particles.uniforms.uTime.value = time
    this.renderer.render(this.scene, this.camera)
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement
  }

  dispose(): void {
    this.observer.disconnect()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }

  private resize(): void {
    const width = Math.max(1, this.container.clientWidth)
    const height = Math.max(1, this.container.clientHeight)
    this.renderer.setSize(width, height, false)
    this.backdrop.uniforms.uResolution.value.set(width, height)
    this.camera.aspect = width / height

    // Fit the character (floor to ear tips, about 2.15 tall and 1.7 wide)
    // in the band between the top bar and the dock.
    const top = Math.min(this.insets.top, height * 0.25)
    const bottom = Math.min(this.insets.bottom, height * 0.4)
    const band = Math.max(0.35, (height - top - bottom) / height)
    const fov = THREE.MathUtils.degToRad(this.camera.fov)
    const fitHeight = 2.2 / band
    const fitWidth = 1.85
    const distanceForHeight = fitHeight / 2 / Math.tan(fov / 2)
    const distanceForWidth = fitWidth / 2 / Math.tan(fov / 2) / this.camera.aspect
    const distance = Math.min(9, Math.max(distanceForHeight, distanceForWidth, 4.2))
    const halfHeight = distance * Math.tan(fov / 2)
    // Put the character's middle at the middle of the free band.
    const centerY = 0.06
    const bandCenterNdc = (bottom - top) / height
    this.target.set(0, centerY - bandCenterNdc * halfHeight, 0)
    this.camera.position.set(0, this.target.y + 0.35, distance)
    this.camera.lookAt(this.target)
    this.camera.updateProjectionMatrix()
    // The backdrop halo sits behind the head.
    const headNdc = new THREE.Vector3(0, 0.15, 0).project(this.camera)
    this.backdrop.uniforms.uCenter.value.set(0.5, headNdc.y * 0.5 + 0.5)
  }
}

function fullscreenTriangle(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
  return geometry
}

function particleField(material: THREE.ShaderMaterial): THREE.Points {
  const positions = new Float32Array(PARTICLE_COUNT * 3)
  const seeds = new Float32Array(PARTICLE_COUNT)
  let state = 7
  const random = () => ((state = (state * 16807) % 2147483647) - 1) / 2147483646
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    // A loose shell around the character, keeping its silhouette clear.
    const angle = random() * Math.PI * 2
    const radius = 1.1 + random() * 2.2
    positions[i * 3] = Math.cos(angle) * radius * 1.3
    positions[i * 3 + 1] = random() * 3.4
    positions[i * 3 + 2] = Math.sin(angle) * radius * 0.6 - 1.2
    seeds[i] = random()
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 1))
  const points = new THREE.Points(geometry, material)
  points.frustumCulled = false
  return points
}
