import * as THREE from "three"
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js"

import { PlugCharacter } from "./plug"

/**
 * Renderer, camera and lights for the character. The canvas is transparent
 * so the page's own background (light or dark theme) shows through.
 */
export class Stage {
  readonly renderer: THREE.WebGLRenderer
  readonly scene = new THREE.Scene()
  readonly camera = new THREE.PerspectiveCamera(28, 1, 0.1, 50)
  readonly character = new PlugCharacter()
  private readonly observer: ResizeObserver

  constructor(private readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    // Khronos PBR Neutral keeps the brand blue's hue and saturation.
    this.renderer.toneMapping = THREE.NeutralToneMapping
    this.renderer.toneMappingExposure = 1
    this.renderer.setClearColor(0x000000, 0)
    const canvas = this.renderer.domElement
    canvas.setAttribute("aria-hidden", "true")
    container.appendChild(canvas)

    const pmrem = new THREE.PMREMGenerator(this.renderer)
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    this.scene.environmentIntensity = 0.4
    pmrem.dispose()

    const key = new THREE.DirectionalLight("#FFF6EC", 2.2)
    key.position.set(-2.2, 3, 3.2)
    const rim = new THREE.DirectionalLight("#B9DDFF", 2.4)
    rim.position.set(2.6, 1.6, -2.4)
    const fill = new THREE.HemisphereLight("#EFF7FF", "#0D416F", 0.6)
    this.scene.add(key, rim, fill, this.character.root)

    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(container)
    this.resize()
  }

  render(): void {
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
    this.camera.aspect = width / height
    // Fit the character (about 2.3 units tall with prongs and cable, 1.6
    // wide) in either orientation, with some headroom for the UI.
    const fov = THREE.MathUtils.degToRad(this.camera.fov)
    const fitHeight = 2.15
    const fitWidth = 1.95
    const distanceForHeight = fitHeight / 2 / Math.tan(fov / 2)
    const distanceForWidth = fitWidth / 2 / Math.tan(fov / 2) / this.camera.aspect
    const distance = Math.max(distanceForHeight, distanceForWidth)
    this.camera.position.set(0, 0.12, distance)
    this.camera.lookAt(0, -0.18, 0)
    this.camera.updateProjectionMatrix()
  }
}
