import * as THREE from "three"

/**
 * Face pose in the SDF face's own units. All values are continuous so the
 * behavior layer can blend expressions, blinks and lip sync freely.
 */
export interface FacePose {
  /** Per-eye lid opening, 0 closed .. 1 open (blinks multiply into this). */
  eyeOpen: [number, number]
  /** Lower-lid crescent ("^ ^" smiling eyes), 0..1. */
  eyeHappy: number
  /** Inner-top lid cut (anger, determination), 0..1. */
  lidAngry: number
  /** Outer-top lid cut (sadness, worry), 0..1. */
  lidSad: number
  /** Eye size multiplier (surprise > 1). */
  eyeScale: number
  /** Gaze inside the face, -1..1 on each axis. */
  gaze: [number, number]
  mouthOpen: number
  /** -1 rounded .. 1 spread. */
  mouthSpread: number
  mouthTeeth: number
  /** Curvature, -1 frown .. 1 smile. */
  mouthSmile: number
  /** Asymmetry, -1..1 (smirk, "hmm"). */
  mouthSkew: number
  /** Brow raise, 0..1; brows fade in with raise or tilt. */
  brow: number
  /** Brow tilt: > 0 inner ends up (worry), < 0 inner ends down (anger). */
  browTilt: number
  blush: number
}

export const NEUTRAL_FACE: FacePose = {
  eyeOpen: [1, 1],
  eyeHappy: 0,
  lidAngry: 0,
  lidSad: 0,
  eyeScale: 1,
  gaze: [0, 0],
  mouthOpen: 0,
  mouthSpread: 0,
  mouthTeeth: 0,
  mouthSmile: 0.6,
  mouthSkew: 0,
  brow: 0,
  browTilt: 0,
  blush: 0,
}

const FACE_GLSL = /* glsl */ `
uniform vec4 uEyeL;      // open, happy, angry, sad
uniform vec4 uEyeR;
uniform vec4 uEyeMisc;   // scale, gazeX, gazeY, brow raise
uniform vec4 uMouth;     // open, spread, teeth, smile
uniform vec4 uMouthMisc; // skew, blush, brow tilt, -
uniform vec3 uInk;
uniform vec3 uMouthInside;
uniform vec3 uTongue;
uniform vec3 uBlushColor;
varying vec3 vFacePos;
varying vec3 vFaceNormal;

float sdEllipse(vec2 p, vec2 r) {
  // Cheap ellipse distance (exact on the boundary, good near it).
  float k0 = length(p / r);
  float k1 = length(p / (r * r));
  return k0 * (k0 - 1.0) / max(k1, 1e-5);
}

float fill(float d) {
  float w = max(fwidth(d), 1e-4);
  return clamp(0.5 - d / w, 0.0, 1.0);
}

// One eye in local coordinates; side = -1 left, 1 right (inner side faces 0).
float eye(vec2 p, vec4 lid, float side, float scale) {
  float R = 0.09 * scale;
  float open = clamp(lid.x, 0.0, 1.0);
  // A closed eye keeps a thin curved line instead of vanishing.
  vec2 radii = vec2(R * (1.0 + 0.08 * (1.0 - open)), max(R * open, 0.011));
  vec2 q = p;
  q.y += (1.0 - open) * 0.012 * (q.x * q.x) / (R * R) * R; // lid closes on a curve
  float d = sdEllipse(q, radii);
  // Smiling eyes: carve a large circle from below -> crescent.
  float happy = clamp(lid.y, 0.0, 1.0);
  if (happy > 0.001) {
    float dc = length(p - vec2(0.0, -R * (2.15 - 1.25 * happy))) - R * 1.6;
    d = max(d, -dc);
  }
  // Angry: inner-top cut. Sad: outer-top cut.
  float angry = clamp(lid.z, 0.0, 1.0);
  if (angry > 0.001) {
    vec2 n = normalize(vec2(-side * 0.55, 1.0));
    d = max(d, dot(p, n) - R * (1.05 - 0.75 * angry));
  }
  float sad = clamp(lid.w, 0.0, 1.0);
  if (sad > 0.001) {
    vec2 n = normalize(vec2(side * 0.6, 1.0));
    d = max(d, dot(p, n) - R * (1.05 - 0.7 * sad));
  }
  return d;
}

float highlight(vec2 p, float scale, float open) {
  float R = 0.09 * scale;
  float h1 = length(p - vec2(-0.32, 0.36) * R) - 0.24 * R;
  float h2 = length(p - vec2(0.3, -0.28) * R) - 0.1 * R;
  return min(h1, h2) + (1.0 - smoothstep(0.55, 0.9, open)) * 0.05;
}

// Short arched stroke above the eye. raise lifts it; tilt > 0 lifts the
// inner end (worry), tilt < 0 drops it (anger).
float brow(vec2 p, float side, float raise, float tilt, float scale) {
  vec2 q = p - vec2(0.0, 0.09 * scale + 0.045 + 0.035 * raise);
  q.y += side * 0.45 * tilt * q.x;
  q.y += 1.4 * q.x * q.x;
  return length(vec2(max(abs(q.x) - 0.052, 0.0), q.y)) - 0.011;
}

// Premultiplied "over" compositing.
vec4 over(vec4 dst, vec3 src, float a) {
  return vec4(dst.rgb * (1.0 - a) + src * a, dst.a * (1.0 - a) + a);
}

// Premultiplied face layer over the body.
vec4 faceColor(vec2 p) {
  vec2 gaze = uEyeMisc.yz * vec2(0.034, 0.026);
  float scale = uEyeMisc.x;
  vec4 layer = vec4(0.0);

  // Blush under the material's other layers.
  float blush = uMouthMisc.y;
  for (int s = 0; s < 2; s++) {
    float side = s == 0 ? -1.0 : 1.0;
    vec2 c = vec2(side * 0.4, -0.06);
    float b = blush * (1.0 - smoothstep(0.0, 0.1, length((p - c) * vec2(1.0, 1.5))));
    layer = over(layer, uBlushColor, b * 0.55);
  }

  for (int s = 0; s < 2; s++) {
    float side = s == 0 ? -1.0 : 1.0;
    vec4 lid = s == 0 ? uEyeL : uEyeR;
    vec2 ep = p - vec2(side * 0.285, 0.1) - gaze;
    float d = eye(ep, lid, side, scale);
    float a = fill(d);
    layer = over(layer, uInk, a);
    float hl = fill(highlight(ep, scale, lid.x)) * a;
    layer = over(layer, vec3(1.0), hl * 0.95);
    float raise = uEyeMisc.w;
    float tilt = uMouthMisc.z;
    float ba = fill(brow(p - vec2(side * 0.285, 0.1) - gaze * 0.4, side, raise, tilt, scale));
    ba *= smoothstep(0.1, 0.4, max(abs(raise), abs(tilt)));
    layer = over(layer, uInk, ba);
  }

  // Mouth.
  float open = uMouth.x;
  float spread = uMouth.y;
  float teeth = uMouth.z;
  float smile = uMouth.w;
  float skew = uMouthMisc.x;
  vec2 q = p - vec2(skew * 0.016, -0.14);
  float w = 0.125 * (1.0 + 0.28 * spread) * (1.0 - 0.15 * open) + 0.01 * smile;
  w = max(w, 0.05);
  float h = 0.019 + 0.1 * open * (1.0 - 0.2 * max(spread, 0.0)) + 0.016 * max(-spread, 0.0) * open + 0.02 * teeth;
  float u = clamp(q.x / w, -1.4, 1.4);
  // Smile bends the ends up; skew lifts one corner.
  q.y -= smile * 0.05 * u * u * (1.0 - 0.45 * open) + skew * 0.02 * u;
  // Open smiles flatten the top lip into a "D".
  if (q.y > 0.0) q.y *= 1.0 + max(smile, 0.0) * 1.1 * smoothstep(0.05, 0.5, open);
  float stadium = length(vec2(max(abs(q.x) - (w - h), 0.0), q.y)) - h;
  float ellipse = sdEllipse(q, vec2(w, h));
  float dm = mix(stadium, ellipse, smoothstep(0.08, 0.45, open));
  float am = fill(dm);
  // Lips apart: dark interior with an ink rim; closed: ink stroke.
  float inside = smoothstep(0.02, 0.12, open + teeth * 0.5);
  float rim = fill(dm + 0.011);
  vec3 mouth = mix(uInk, uMouthInside, inside * rim);
  // Tongue rests on the floor of the mouth.
  float dt = length((q - vec2(0.0, -h * 0.95)) * vec2(0.85, 1.25)) - h * 0.78;
  mouth = mix(mouth, uTongue, fill(dt) * rim * smoothstep(0.18, 0.4, open));
  // Upper teeth band: hiss shows it, wide vowels a little.
  float teethAmount = max(teeth, smoothstep(0.35, 0.8, open) * 0.45);
  float dTeeth = max(dm + 0.011, (h * (1.0 - 0.42 * teethAmount)) - q.y);
  mouth = mix(mouth, vec3(0.97, 0.98, 1.0), fill(dTeeth) * smoothstep(0.08, 0.3, teethAmount) * inside);
  return over(layer, mouth, am);
}
`

export interface FaceUniforms {
  uEyeL: { value: THREE.Vector4 }
  uEyeR: { value: THREE.Vector4 }
  uEyeMisc: { value: THREE.Vector4 }
  uMouth: { value: THREE.Vector4 }
  uMouthMisc: { value: THREE.Vector4 }
  uInk: { value: THREE.Color }
  uMouthInside: { value: THREE.Color }
  uTongue: { value: THREE.Color }
  uBlushColor: { value: THREE.Color }
}

/**
 * Patch a physical material so the face is painted in its own shading: the
 * eyes and mouth catch the same lights, clearcoat and environment as the
 * body, which reads as a printed vinyl toy rather than a sticker.
 */
export function applyFace(material: THREE.MeshPhysicalMaterial, faceCenterY: number): FaceUniforms {
  const uniforms: FaceUniforms = {
    uEyeL: { value: new THREE.Vector4(1, 0, 0, 0) },
    uEyeR: { value: new THREE.Vector4(1, 0, 0, 0) },
    uEyeMisc: { value: new THREE.Vector4(1, 0, 0, 0) },
    uMouth: { value: new THREE.Vector4(0, 0, 0, 0.6) },
    uMouthMisc: { value: new THREE.Vector4(0, 0, 0, 0) },
    uInk: { value: new THREE.Color("#023166") },
    uMouthInside: { value: new THREE.Color("#0A1A3A") },
    uTongue: { value: new THREE.Color("#F2777A") },
    uBlushColor: { value: new THREE.Color("#FB923C") },
  }
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vFacePos;\nvarying vec3 vFaceNormal;",
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvFacePos = position;\nvFaceNormal = normal;",
      )
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${FACE_GLSL}`)
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float faceFacing = smoothstep(0.35, 0.75, normalize(vFaceNormal).z);
        vec4 face = faceColor(vFacePos.xy - vec2(0.0, ${faceCenterY.toFixed(3)}));
        float faceMask = face.a * faceFacing;
        diffuseColor.rgb = diffuseColor.rgb * (1.0 - faceMask) + face.rgb * faceFacing;`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.18, faceMask);`,
      )
  }
  material.customProgramCacheKey = () => "assistant-character-face"
  return uniforms
}

export function writeFace(uniforms: FaceUniforms, face: FacePose): void {
  uniforms.uEyeL.value.set(face.eyeOpen[0], face.eyeHappy, face.lidAngry, face.lidSad)
  uniforms.uEyeR.value.set(face.eyeOpen[1], face.eyeHappy, face.lidAngry, face.lidSad)
  uniforms.uEyeMisc.value.set(face.eyeScale, face.gaze[0], face.gaze[1], face.brow)
  uniforms.uMouth.value.set(face.mouthOpen, face.mouthSpread, face.mouthTeeth, face.mouthSmile)
  uniforms.uMouthMisc.value.set(face.mouthSkew, face.blush, face.browTilt, 0)
}
