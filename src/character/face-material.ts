import * as THREE from "three"

/**
 * Face pose in the painted face's own units. All values are continuous so
 * the behavior layer can blend expressions, blinks and lip sync freely.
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
  /** Gaze inside the eye, -1..1 on each axis. */
  gaze: [number, number]
  /** Pupil size, 0.7 small (surprise) .. 1.3 large (affection). */
  pupil: number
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
  /** Heart-shaped highlights (loving), 0..1. */
  sparkle: number
  /** Tears welling on the lower lid (crying), 0..1. */
  tears: number
}

export const NEUTRAL_FACE: FacePose = {
  eyeOpen: [1, 1],
  eyeHappy: 0,
  lidAngry: 0,
  lidSad: 0,
  eyeScale: 1,
  gaze: [0, 0],
  pupil: 1,
  mouthOpen: 0,
  mouthSpread: 0,
  mouthTeeth: 0,
  mouthSmile: 0.6,
  mouthSkew: 0,
  brow: 0,
  browTilt: 0,
  blush: 0,
  sparkle: 0,
  tears: 0,
}

/**
 * The face lives in angular coordinates on the head sphere (radians of
 * longitude / latitude from the front), so features keep their shape on the
 * curved surface and the head can be sculpted without moving them.
 */
const FACE_GLSL = /* glsl */ `
uniform vec4 uEyeL;      // open, happy, angry, sad
uniform vec4 uEyeR;
uniform vec4 uEyeMisc;   // scale, gazeX, gazeY, brow raise
uniform vec4 uMouth;     // open, spread, teeth, smile
uniform vec4 uMouthMisc; // skew, blush, brow tilt, pupil
uniform vec4 uFaceFx;    // sparkle (hearts), tears, time, -
uniform vec3 uInk;
uniform vec3 uIrisDeep;
uniform vec3 uIrisLight;
uniform vec3 uMouthInside;
uniform vec3 uTongue;
uniform vec3 uBlushColor;
uniform vec3 uNose;
varying vec3 vFaceDir;

const vec2 EYE_R = vec2(0.148, 0.192);
const vec2 EYE_C = vec2(0.335, -0.06);
const float MOUTH_Y = -0.3;
const float NOSE_Y = -0.215;

float sdEllipse(vec2 p, vec2 r) {
  // Cheap ellipse distance (exact on the boundary, good near it).
  float k0 = length(p / r);
  float k1 = length(p / (r * r));
  return k0 * (k0 - 1.0) / max(k1, 1e-6);
}

float sdSegment(vec2 p, vec2 a, vec2 b, out float h) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}

float sdHeart(vec2 p) {
  p.x = abs(p.x);
  if (p.y + p.x > 1.0) return sqrt(dot(p - vec2(0.25, 0.75), p - vec2(0.25, 0.75))) - sqrt(2.0) / 4.0;
  vec2 a = p - vec2(0.0, 1.0);
  vec2 b = p - 0.5 * max(p.x + p.y, 0.0);
  return sqrt(min(dot(a, a), dot(b, b))) * sign(p.x - p.y);
}

float fill(float d) {
  float w = max(fwidth(d), 1e-5);
  return clamp(0.5 - d / w, 0.0, 1.0);
}

// Soft fill: anti-aliased edge plus a little extra blur.
float soft(float d, float blur) {
  float w = max(fwidth(d), 1e-5) + blur;
  return clamp(0.5 - d / w, 0.0, 1.0);
}

vec4 over(vec4 dst, vec3 src, float a) {
  return vec4(dst.rgb * (1.0 - a) + src * a, dst.a * (1.0 - a) + a);
}

struct EyeShape {
  float d;      // signed distance of the visible eye
  vec2 e;       // eye-normalized coordinates (full open radius)
  float open;
};

// Lid shape; side = -1 left, 1 right (inner side faces the nose).
EyeShape eyeShape(vec2 q, vec4 lid, float side, float scale) {
  vec2 R = EYE_R * scale;
  float open = clamp(lid.x, 0.0, 1.0);
  // The lids meet a little below the middle, on a soft "u" curve.
  vec2 c = vec2(0.0, -R.y * 0.3 * (1.0 - open));
  vec2 p = q - c;
  p.y -= (1.0 - open) * 0.32 * R.y * (p.x * p.x) / (R.x * R.x);
  float d = sdEllipse(p, vec2(R.x * (1.0 + 0.05 * (1.0 - open)), max(R.y * open, 0.0045)));
  // Smiling eyes: carve a large circle from below -> "^" crescent.
  float happy = clamp(lid.y, 0.0, 1.0);
  if (happy > 0.001) {
    float dc = length(q - vec2(0.0, -R.y * (2.25 - 1.45 * happy))) - R.y * 1.75;
    d = max(d, -dc);
  }
  float angry = clamp(lid.z, 0.0, 1.0);
  if (angry > 0.001) {
    vec2 n = normalize(vec2(-side * 0.6, 1.0));
    d = max(d, dot(q, n) - R.y * (1.05 - 0.8 * angry));
  }
  float sad = clamp(lid.w, 0.0, 1.0);
  if (sad > 0.001) {
    vec2 n = normalize(vec2(side * 0.65, 1.0));
    d = max(d, dot(q, n) - R.y * (1.05 - 0.75 * sad));
  }
  EyeShape s;
  s.d = d;
  s.e = q / R;
  s.open = open;
  return s;
}

vec3 irisColor(vec2 e, vec2 gaze, float pupil) {
  vec2 d = (e - gaze) * vec2(1.0, 0.93);
  float r = length(d);
  float aa = fwidth(r) * 1.5;
  // Iris: deep at the top under the lid, luminous toward the bottom.
  float vertical = smoothstep(0.65, -0.8, d.y);
  vec3 iris = mix(uIrisDeep, uIrisLight, vertical);
  float angle = atan(d.y, d.x);
  float fibers = sin(angle * 23.0 + sin(angle * 7.0) * 1.3) * 0.5 + 0.5;
  iris *= 0.9 + 0.14 * fibers * smoothstep(0.28, 0.72, r);
  // Bright caustic band on the far side of the light.
  iris += uIrisLight * 0.55 * smoothstep(0.2, 0.0, abs(r - 0.6) - 0.06) * smoothstep(-0.05, -0.75, d.y);
  vec3 col = mix(uInk, iris, smoothstep(0.86 + aa, 0.8 - aa, r));
  // Pupil.
  float pr = 0.37 * pupil;
  col = mix(col, uInk * 0.55, smoothstep(pr + aa, pr - aa, r));
  // Shadow of the upper lid and lashes.
  col = mix(col, uInk * 0.85, smoothstep(0.3, 1.0, e.y) * 0.45);
  return col;
}

// Glints are fixed to the eye (they reflect the room), not to the gaze.
float glints(vec2 e, float hearts, float time) {
  float big = sdEllipse((e - vec2(-0.36, 0.38)) * mat2(0.92, 0.38, -0.38, 0.92), vec2(0.27, 0.21));
  float small = length(e - vec2(0.36, -0.42)) - 0.11;
  float tiny = length(e - vec2(-0.05, 0.6)) - 0.055;
  float g = fill(min(big, small)) + fill(tiny) * 0.85;
  // Loving: the big glint becomes a heart.
  if (hearts > 0.001) {
    float size = 0.5;
    float h = sdHeart((e - vec2(-0.12, 0.08)) / size + vec2(0.0, 0.55)) * size;
    g = mix(g, max(fill(h), fill(small)), hearts);
  }
  // A slow twinkle on the small glint.
  float star = abs(e.x - 0.36) * abs(e.y + 0.42);
  g += fill((star - 0.0018) * 400.0) * (0.5 + 0.5 * sin(time * 2.1)) * 0.6 * step(length(e - vec2(0.36, -0.42)), 0.32);
  return clamp(g, 0.0, 1.0);
}

float lashTick(vec2 q, float side, float scale, float open) {
  vec2 R = EYE_R * scale;
  float a = 0.55;
  vec2 c = vec2(0.0, -R.y * 0.3 * (1.0 - open));
  vec2 base = c + vec2(side * R.x * cos(a) * 1.02, R.y * max(open, 0.04) * sin(a));
  vec2 tip = base + vec2(side * 0.048, 0.03 + 0.012 * open) * scale;
  float h;
  float d = sdSegment(q, base, tip, h);
  return d - mix(0.0115, 0.0035, h) * scale;
}

float brow(vec2 p, float side, float raise, float tilt, float scale) {
  vec2 q = p - vec2(0.0, EYE_R.y * scale + 0.068 + 0.05 * raise);
  q.y += side * 0.5 * tilt * q.x;
  q.y += 2.2 * q.x * q.x;
  return length(vec2(max(abs(q.x) - 0.045, 0.0), q.y)) - 0.0105;
}

struct Face {
  vec4 color;   // premultiplied
  float gloss;  // eyes: wet, glassy
  float height; // eye dome, for the bump
};

Face faceLayer(vec3 dir) {
  vec2 p = vec2(atan(dir.x, dir.z), asin(clamp(dir.y, -1.0, 1.0)));
  float scale = uEyeMisc.x;
  vec2 gaze = uEyeMisc.yz;
  float time = uFaceFx.z;
  Face f;
  f.color = vec4(0.0);
  f.gloss = 0.0;
  f.height = 0.0;

  // Blush: soft cheeks, with little strokes when it's strong.
  float blush = uMouthMisc.y;
  for (int s = 0; s < 2; s++) {
    float side = s == 0 ? -1.0 : 1.0;
    vec2 c = vec2(side * 0.53, -0.255);
    vec2 bq = (p - c) * vec2(1.0, 1.55);
    float b = 1.0 - smoothstep(0.0, 0.13, length(bq));
    f.color = over(f.color, uBlushColor, b * b * (0.42 + 0.45 * blush));
    if (blush > 0.55) {
      float strokes = 1e3;
      for (int k = -1; k <= 1; k++) {
        vec2 o = c + vec2(float(k) * 0.034, 0.0);
        float h;
        strokes = min(strokes, sdSegment(p, o + vec2(0.012, 0.016), o + vec2(-0.008, -0.016), h) - 0.0042);
      }
      f.color = over(f.color, uBlushColor * 0.82, fill(strokes) * smoothstep(0.55, 0.85, blush) * 0.85);
    }
  }

  for (int s = 0; s < 2; s++) {
    float side = s == 0 ? -1.0 : 1.0;
    vec4 lid = s == 0 ? uEyeL : uEyeR;
    vec2 center = vec2(side * EYE_C.x, EYE_C.y);
    vec2 q = p - center - gaze * vec2(0.022, 0.016);
    EyeShape eye = eyeShape(q, lid, side, scale);

    // Ink rim, heavier along the top lid like a lash line.
    float lash = 0.0055 + 0.0105 * smoothstep(-0.25, 0.85, eye.e.y);
    float rim = min(eye.d - lash, lashTick(q, side, scale, eye.open));
    f.color = over(f.color, uInk, fill(rim));

    float inside = fill(eye.d + 0.002);
    vec3 col = irisColor(eye.e, gaze * vec2(0.24, 0.2), uMouthMisc.w);
    float glint = glints(eye.e, uFaceFx.x, time) * smoothstep(0.35, 0.75, eye.open) * (1.0 - clamp(lid.y, 0.0, 1.0));
    col = mix(col, vec3(1.0), glint);
    f.color = over(f.color, col, inside);
    f.gloss = max(f.gloss, inside);
    float r2 = clamp(dot(eye.e, eye.e), 0.0, 1.0);
    f.height = max(f.height, (1.0 - r2) * (1.0 - r2) * inside);

    // Tears welling along the lower lid.
    float tears = uFaceFx.y;
    if (tears > 0.001) {
      vec2 tq = q - vec2(side * EYE_R.x * 0.25 * scale, -EYE_R.y * 0.82 * scale);
      float pool = sdEllipse(tq, vec2(EYE_R.x * 0.95 * scale, 0.014 + 0.012 * tears));
      float drop = length((q - vec2(side * EYE_R.x * 0.8 * scale, -EYE_R.y * scale - 0.03 - 0.06 * fract(time * 0.45))) * vec2(1.0, 0.75)) - 0.013;
      float t = min(pool, drop);
      f.color = over(f.color, vec3(0.78, 0.92, 1.0), fill(t) * tears * 0.8);
      f.gloss = max(f.gloss, fill(t) * tears);
    }

    float raise = uEyeMisc.w;
    float tilt = uMouthMisc.z;
    float ba = fill(brow(p - center - gaze * vec2(0.008, 0.006), side, raise, tilt, scale));
    ba *= smoothstep(0.1, 0.4, max(abs(raise), abs(tilt)));
    f.color = over(f.color, uInk, ba * 0.9);
  }

  // Nose: a tiny rounded triangle.
  vec2 np = p - vec2(0.0, NOSE_Y);
  float nose = sdEllipse(np * vec2(1.0, 1.0 + 0.9 * smoothstep(-0.01, 0.02, -np.y)), vec2(0.022, 0.0135));
  f.color = over(f.color, uNose, fill(nose));
  f.color = over(f.color, vec3(1.0), fill(length(np - vec2(-0.007, 0.004)) - 0.0045) * 0.7);

  // Mouth.
  float open = uMouth.x;
  float spread = uMouth.y;
  float teeth = uMouth.z;
  float smile = uMouth.w;
  float skew = uMouthMisc.x;
  vec2 q = p - vec2(skew * 0.012, MOUTH_Y);
  float w = 0.068 * (1.0 + 0.3 * spread) * (1.0 - 0.1 * open) + 0.01 * max(smile, 0.0);
  w = max(w, 0.03);
  float h = 0.0072 + 0.095 * open * (1.0 - 0.2 * max(spread, 0.0)) + 0.012 * max(-spread, 0.0) * open + 0.012 * teeth;
  float u = clamp(q.x / w, -1.4, 1.4);
  q.y -= smile * 0.03 * u * u * (1.0 - 0.45 * open) + skew * 0.013 * u;
  // Open smiles flatten the top lip into a "D".
  if (q.y > 0.0) q.y *= 1.0 + max(smile, 0.0) * 1.1 * smoothstep(0.05, 0.5, open);
  float stadium = length(vec2(max(abs(q.x) - (w - h), 0.0), q.y)) - h;
  float ellipse = sdEllipse(q, vec2(w, h));
  float dm = mix(stadium, ellipse, smoothstep(0.08, 0.45, open));
  float am = fill(dm);
  float inside = smoothstep(0.02, 0.12, open + teeth * 0.5);
  float rim = fill(dm + 0.0055);
  vec3 mouth = mix(uInk, uMouthInside, inside * rim);
  float dt = length((q - vec2(0.0, -h * 0.95)) * vec2(0.8, 1.2)) - h * 0.8;
  mouth = mix(mouth, uTongue, fill(dt) * rim * smoothstep(0.15, 0.38, open));
  float teethAmount = max(teeth, smoothstep(0.35, 0.8, open) * 0.4);
  float dTeeth = max(dm + 0.0055, (h * (1.0 - 0.42 * teethAmount)) - q.y);
  mouth = mix(mouth, vec3(1.0, 0.99, 0.98), fill(dTeeth) * smoothstep(0.08, 0.3, teethAmount) * inside);
  f.color = over(f.color, mouth, am);
  f.gloss = max(f.gloss, am * inside * 0.35);
  return f;
}
`

/**
 * Fur lighting: wrapped diffuse with a warm subsurface tint in the
 * terminator and a soft fresnel fuzz, so the body reads as plush rather
 * than plastic. Shared by every furry part.
 */
const PLUSH_UNIFORMS = /* glsl */ `
uniform float uWrap;
uniform vec3 uSubsurface;
uniform vec3 uFuzz;
uniform float uGrain;
varying vec3 vObjectPos;

float grainHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float grainNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(grainHash(i), grainHash(i + vec3(1, 0, 0)), f.x), mix(grainHash(i + vec3(0, 1, 0)), grainHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(grainHash(i + vec3(0, 0, 1)), grainHash(i + vec3(1, 0, 1)), f.x), mix(grainHash(i + vec3(0, 1, 1)), grainHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
`

const WRAP_FIND = "float dotNL = saturate( dot( geometryNormal, directLight.direction ) );\n\n\tvec3 irradiance = dotNL * directLight.color;"
const WRAP_REPLACE = /* glsl */ `
  float rawNL = dot( geometryNormal, directLight.direction );
  float dotNL = saturate( ( rawNL + uWrap ) / ( 1.0 + uWrap ) );
  float litNL = saturate( rawNL );
  vec3 irradiance = ( litNL + ( dotNL - litNL ) * uSubsurface ) * directLight.color;`

export interface FaceUniforms {
  uEyeL: { value: THREE.Vector4 }
  uEyeR: { value: THREE.Vector4 }
  uEyeMisc: { value: THREE.Vector4 }
  uMouth: { value: THREE.Vector4 }
  uMouthMisc: { value: THREE.Vector4 }
  uFaceFx: { value: THREE.Vector4 }
  uInk: { value: THREE.Color }
  uIrisDeep: { value: THREE.Color }
  uIrisLight: { value: THREE.Color }
  uMouthInside: { value: THREE.Color }
  uTongue: { value: THREE.Color }
  uBlushColor: { value: THREE.Color }
  uNose: { value: THREE.Color }
}

export interface PlushOptions {
  color: THREE.ColorRepresentation
  /** Use per-vertex colors (belly, inner ears, soles, baked occlusion). */
  vertexColors?: boolean
  roughness?: number
  sheen?: THREE.ColorRepresentation
  emissive?: THREE.ColorRepresentation
  /** Paint the face; the mesh needs a ``faceDir`` attribute. */
  face?: boolean
}

export interface PlushMaterial {
  material: THREE.MeshPhysicalMaterial
  face: FaceUniforms | null
}

const plushUniforms = {
  uWrap: { value: 0.5 },
  uGrain: { value: 0.0016 },
  uSubsurface: { value: new THREE.Color("#FFD2C8") },
  uFuzz: { value: new THREE.Color("#FFF1F6") },
}

/** Shared plush lighting knobs (they affect every fur material). */
export const plush = plushUniforms

export function createPlushMaterial(options: PlushOptions): PlushMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    color: options.color,
    vertexColors: options.vertexColors ?? false,
    roughness: options.roughness ?? 0.78,
    metalness: 0,
    sheen: 1,
    sheenRoughness: 0.42,
    sheenColor: new THREE.Color(options.sheen ?? "#FFF4F8"),
    clearcoat: options.face ? 0.0001 : 0,
    clearcoatRoughness: 0.5,
    emissive: new THREE.Color(options.emissive ?? "#000000"),
  })
  const face: FaceUniforms | null = options.face
    ? {
        uEyeL: { value: new THREE.Vector4(1, 0, 0, 0) },
        uEyeR: { value: new THREE.Vector4(1, 0, 0, 0) },
        uEyeMisc: { value: new THREE.Vector4(1, 0, 0, 0) },
        uMouth: { value: new THREE.Vector4(0, 0, 0, 0.6) },
        uMouthMisc: { value: new THREE.Vector4(0, 0, 0, 1) },
        uFaceFx: { value: new THREE.Vector4(0, 0, 0, 0) },
        uInk: { value: new THREE.Color("#2A2343") },
        uIrisDeep: { value: new THREE.Color("#1F3D99") },
        uIrisLight: { value: new THREE.Color("#74E0FF") },
        uMouthInside: { value: new THREE.Color("#7A2E45") },
        uTongue: { value: new THREE.Color("#FF8DA1") },
        uBlushColor: { value: new THREE.Color("#FF8FA3") },
        uNose: { value: new THREE.Color("#F2788F") },
      }
    : null

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, plushUniforms)
    if (face) Object.assign(shader.uniforms, face)
    let fragment = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${PLUSH_UNIFORMS}${face ? FACE_GLSL : ""}`)
      .replace(
        "#include <lights_physical_pars_fragment>",
        THREE.ShaderChunk.lights_physical_pars_fragment.replace(WRAP_FIND, WRAP_REPLACE),
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        {
          // Fine plush grain: two octaves of noise bumped into the normal,
          // faded out where it would shimmer (far away or on the face paint).
          vec3 gp = vObjectPos * 150.0;
          float grainFade = 1.0 - smoothstep(0.35, 0.9, length(fwidth(gp)));
          float g = ( grainNoise(gp) * 0.65 + grainNoise(gp * 2.7) * 0.35 ) * uGrain * grainFade * ( 1.0 - faceMaskForGrain );
          vec3 dpdx = dFdx( - vViewPosition );
          vec3 dpdy = dFdy( - vViewPosition );
          vec3 r1 = cross( dpdy, normal );
          vec3 r2 = cross( normal, dpdx );
          float det = dot( dpdx, r1 );
          vec3 grad = sign( det ) * ( dFdx( g ) * r1 + dFdy( g ) * r2 );
          normal = normalize( abs( det ) * normal - grad );
        }`,
      )
      .replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>
        float fuzz = pow( 1.0 - saturate( dot( normal, geometryViewDir ) ), 2.4 );
        reflectedLight.indirectDiffuse += uFuzz * fuzz * 0.55 * ( 1.0 - faceGloss );`,
      )
    if (face) {
      fragment = fragment
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          float faceFacing = smoothstep( 0.0, 0.3, vFaceDir.z );
          Face faceData = faceLayer( normalize( vFaceDir ) );
          vec4 faceCol = faceData.color * faceFacing;
          float faceGloss = faceData.gloss * faceFacing;
          float faceHeight = faceData.height * faceFacing;
          diffuseColor.rgb = diffuseColor.rgb * ( 1.0 - faceCol.a ) + faceCol.rgb;
          float faceMaskForGrain = faceCol.a;`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          roughnessFactor = mix( roughnessFactor, 0.22, faceCol.a );`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
          {
            // Eye domes: bump the normal so the glass catches the room.
            float hgt = faceHeight * 0.022;
            vec3 dpdx = dFdx( - vViewPosition );
            vec3 dpdy = dFdy( - vViewPosition );
            float hx = dFdx( hgt );
            float hy = dFdy( hgt );
            vec3 r1 = cross( dpdy, normal );
            vec3 r2 = cross( normal, dpdx );
            float det = dot( dpdx, r1 );
            vec3 grad = sign( det ) * ( hx * r1 + hy * r2 );
            normal = normalize( abs( det ) * normal - grad );
          }`,
        )
        .replace(
          "#include <clearcoat_normal_fragment_maps>",
          `#include <clearcoat_normal_fragment_maps>
          clearcoatNormal = normalize( mix( clearcoatNormal, normal, faceGloss ) );`,
        )
        .replace(
          "#include <lights_physical_fragment>",
          `#include <lights_physical_fragment>
          material.clearcoat = faceGloss;
          material.clearcoatRoughness = mix( material.clearcoatRoughness, 0.16, faceGloss );
          material.sheenColor *= 1.0 - faceCol.a;`,
        )
    } else {
      fragment = fragment.replace(
        "#include <color_fragment>",
        "#include <color_fragment>\nconst float faceGloss = 0.0;\nconst float faceMaskForGrain = 0.0;",
      )
    }
    shader.fragmentShader = fragment
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vObjectPos;${face ? "\nattribute vec3 faceDir;\nvarying vec3 vFaceDir;" : ""}`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>\nvObjectPos = position;${face ? "\nvFaceDir = faceDir;" : ""}`)
  }
  material.customProgramCacheKey = () => (face ? "plush-face" : "plush")
  return { material, face }
}

export function writeFace(uniforms: FaceUniforms, face: FacePose, time: number): void {
  uniforms.uEyeL.value.set(face.eyeOpen[0], face.eyeHappy, face.lidAngry, face.lidSad)
  uniforms.uEyeR.value.set(face.eyeOpen[1], face.eyeHappy, face.lidAngry, face.lidSad)
  uniforms.uEyeMisc.value.set(face.eyeScale, face.gaze[0], face.gaze[1], face.brow)
  uniforms.uMouth.value.set(face.mouthOpen, face.mouthSpread, face.mouthTeeth, face.mouthSmile)
  uniforms.uMouthMisc.value.set(face.mouthSkew, face.blush, face.browTilt, face.pupil)
  uniforms.uFaceFx.value.set(face.sparkle, face.tears, time, 0)
}
