/**
 * The WebGL side of the Atlas: one Three.js renderer on one canvas, drawing the body of
 * body.ts in the look of PLAN.md 11.7. It knows nothing about Preact, pointers or time; the
 * controller tells it the camera, the per-region colours and the layer, and asks it to draw.
 *
 * What a frame is made of, in order:
 *   1. the floor: a soft pool of light (a soft shadow in Daylight) and a hairline ring;
 *   2. a faint reflection: the shell again, mirrored below the floor and fading with depth;
 *   3. the inside: heart, vessels, lungs, bones, eyes and ears, as glowing meshes;
 *   4. the shell: a depth-only pass, then one translucent pass, so only the nearest surface
 *      is seen and the inside shows through it. Region washes, the hatch for missing data,
 *      the fresnel rim, hover and selection are all in its fragment shader;
 *   5. soreness pins as round points.
 * Picking renders region and pin ids into a target a quarter of the size and reads it back
 * once per camera move, so a hover lookup afterwards is an array read.
 *
 * Every colour arrives from `@/design/tokens`; the canvas is transparent and the page shows
 * through. All GL resources are released by `dispose()`.
 */
import {
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  DataTexture,
  FloatType,
  GLSL3,
  Mesh,
  NearestFilter,
  NoBlending,
  OneFactor,
  OneMinusSrcAlphaFactor,
  PerspectiveCamera,
  Points,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
  type IUniform,
} from "three";
import { rgba, theme } from "@/design/tokens";
import { NO_REGION, type BodyModel, type Vec3 } from "./body";
import { orbitPosition } from "./orbit";
import { regions, type RegionId } from "./regions";
import type { AtlasPin } from "./values";

export interface CameraState {
  yaw: number;
  pitch: number;
  distance: number;
  target: Vec3;
}

export interface PickResult {
  region: RegionId | null;
  /** Index into the pins last given to `setPins`, or -1. */
  pin: number;
}

export interface AtlasScene {
  readonly fov: number;
  setSize(width: number, height: number, pixelRatio: number): void;
  setCamera(camera: CameraState): void;
  /** `wash` and `fx` hold four floats per region: colour and strength; hatch, opacity, hover, selected. */
  setRegionData(wash: Float32Array, fx: Float32Array, othersOpacity: number): void;
  setLayer(layer: number): void;
  setHatchShift(pixels: number): void;
  setPins(pins: readonly AtlasPin[]): void;
  /** Re-reads every colour from the design tokens. */
  applyTheme(): void;
  render(): void;
  /** The region and pin under a point given in CSS pixels from the canvas's top left. */
  pick(x: number, y: number): PickResult;
  /** Where a point of the body lands on the canvas, in CSS pixels. */
  project(point: Vec3): [number, number];
  /** The ray under a point of the canvas. */
  ray(x: number, y: number): { origin: Vec3; direction: Vec3 };
  dispose(): void;
}

export const REGION_SLOTS = 64;
const NO_REGION_SLOT = REGION_SLOTS - 1;
const FOV = 26;
const LIFT = 0.006; // metres a hovered region rises: about 2% of its size

// ───────────────────────────────────────────────────────────── shaders

const shellVertex = /* glsl */ `
in vec3 aRegion;
uniform highp sampler2D uRegions;
uniform float uLift;
out vec3 vN;
out vec3 vV;
out vec4 vWash;
out vec4 vFx;
out float vWorldY;
flat out float vId;
void main() {
  int a = int(aRegion.x + 0.5);
  int b = int(aRegion.y + 0.5);
  float w = aRegion.z;
  vec4 washA = texelFetch(uRegions, ivec2(a, 0), 0);
  vec4 washB = texelFetch(uRegions, ivec2(b, 0), 0);
  vWash = vec4(mix(washB.rgb * washB.a, washA.rgb * washA.a, w), mix(washB.a, washA.a, w));
  vFx = mix(texelFetch(uRegions, ivec2(b, 1), 0), texelFetch(uRegions, ivec2(a, 1), 0), w);
  vId = aRegion.x;
  vec4 world = modelMatrix * vec4(position + normal * (uLift * vFx.z), 1.0);
  vWorldY = world.y;
  vec4 mv = viewMatrix * world;
  vN = normalize(normalMatrix * normal);
  vV = -mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;

const shellFragment = /* glsl */ `
layout(location = 0) out highp vec4 fragColor;
uniform vec3 uBase;
uniform float uBaseAlpha;
uniform vec3 uRim;
uniform float uRimAlpha;
uniform vec3 uHatch;
uniform float uHatchAlpha;
uniform float uHatchShift;
uniform float uPx;
uniform float uShell;
uniform float uNight;
uniform float uMirror;
uniform vec3 uLight;
in vec3 vN;
in vec3 vV;
in vec4 vWash;
in vec4 vFx;
in float vWorldY;
void main() {
  vec3 n = normalize(vN);
  vec3 v = normalize(vV);
  float ndv = clamp(dot(n, v), 0.0, 1.0);
  float fres = pow(1.0 - ndv, 1.9);
  float lit = dot(n, uLight) * 0.5 + 0.5;
  float s = clamp(vWash.a, 0.0, 1.0);
  vec3 washCol = s > 0.001 ? vWash.rgb / vWash.a : uBase;
  float hatched = vFx.x;
  float opacity = vFx.y;
  float hover = vFx.z;
  float sel = vFx.w;

  // Fill: the glass of the shell, leaning towards the region's wash by its strength.
  vec3 fill = mix(uBase, washCol, s * 0.86);
  fill = mix(fill, uRim, (uNight > 0.5 ? lit : 1.0 - lit) * 0.2);
  fill = mix(fill, uRim, 0.08 * hover + 0.05 * sel);
  float peel = mix(0.26, 1.0, uShell);
  float a = mix(uBaseAlpha * (0.8 + 0.5 * fres), min(0.96, uBaseAlpha + 0.34), s) * peel;

  // Hatch for missing data: 1 px lines every 6 px at 45 degrees, in screen space.
  float c = (gl_FragCoord.x + gl_FragCoord.y) * 0.70710678 / uPx + uHatchShift;
  float m = abs(mod(c, 6.0) - 3.0);
  float aa = 0.6 / uPx;
  float line = smoothstep(2.5 - aa, 2.5 + aa, m) * hatched * uHatchAlpha;
  fill = mix(fill, uHatch, line);
  a = a + (1.0 - a) * line * 0.7;

  // Rim light over the fill, and a fine contour round the selected (and, fainter, the hovered) region:
  // both values fall from 1 inside the region to 0 outside it, so the contour is where they pass one half.
  float selLine = 1.0 - smoothstep(0.6, 1.5, abs(sel - 0.5) / max(fwidth(sel), 0.0001));
  float hoverLine = 1.0 - smoothstep(0.4, 1.2, abs(hover - 0.5) / max(fwidth(hover), 0.0001));
  float contour = max(selLine, 0.45 * hoverLine);
  float rim = clamp(fres * uRimAlpha * (1.0 + 1.0 * hover + 0.6 * sel) + contour, 0.0, 1.0);
  vec3 rimCol = mix(uRim, washCol, s * 0.4 * (1.0 - max(sel, contour)));
  float outA = rim + a * (1.0 - rim);
  vec3 outC = rimCol * rim + fill * a * (1.0 - rim);

  float k = opacity;
  if (uMirror > 0.5) {
    float f = clamp(1.0 + vWorldY * 2.1, 0.0, 1.0);
    k *= 0.3 * f * f;
  }
  fragColor = vec4(outC, outA) * k;
}`;

const depthFragment = /* glsl */ `
layout(location = 0) out highp vec4 fragColor;
void main() {
  fragColor = vec4(0.0);
}`;

const idFragment = /* glsl */ `
layout(location = 0) out highp vec4 fragColor;
flat in float vId;
void main() {
  fragColor = vec4((vId + 1.0) / 255.0, 0.0, 0.0, 1.0);
}`;

const innerVertex = /* glsl */ `
in float aSystem;
in float aRegion;
in float aGlow;
uniform highp sampler2D uRegions;
uniform float uVis[5];
uniform float uSilhouette;
uniform vec3 uSystemColor[5];
uniform float uPick;
out vec3 vN;
out vec3 vV;
out vec3 vColor;
out float vAlpha;
out float vMark;
flat out float vId;
void main() {
  int s = int(aSystem + 0.5);
  int r = int(aRegion + 0.5);
  bool hasRegion = r < ${NO_REGION_SLOT};
  int slot = hasRegion ? r : ${NO_REGION_SLOT};
  vec4 wash = texelFetch(uRegions, ivec2(slot, 0), 0);
  vec4 fx = texelFetch(uRegions, ivec2(slot, 1), 0);
  float vis = max(uVis[s], uSilhouette * aGlow);
  float organ = step(0.01, aGlow);
  float measured = organ * step(0.001, wash.a);
  vColor = mix(uSystemColor[s], wash.rgb, measured);
  float strength = mix(0.62, mix(0.6, 1.0, wash.a), organ);
  vAlpha = vis * fx.y * strength * (1.0 + 0.5 * fx.z + 0.5 * fx.w);
  vMark = vis * organ * max(fx.w, 0.5 * fx.z);
  vId = aRegion;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = -mv.xyz;
  gl_Position = projectionMatrix * mv;
  if (uPick > 0.5 && (!hasRegion || vis < 0.45)) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

const innerFragment = /* glsl */ `
layout(location = 0) out highp vec4 fragColor;
uniform float uAdd;
uniform vec3 uRim;
in vec3 vN;
in vec3 vV;
in vec3 vColor;
in float vAlpha;
in float vMark;
void main() {
  float ndv = abs(dot(normalize(vN), normalize(vV)));
  float core = 0.42 + 0.58 * ndv;
  // A selected or hovered organ gets a bright edge in the text colour.
  float edge = clamp(vMark * smoothstep(0.45, 0.8, 1.0 - ndv) * 1.2, 0.0, 1.0);
  float a = clamp(vAlpha * (core + 0.35 * pow(1.0 - ndv, 3.0)) + edge, 0.0, 1.0);
  vec3 c = mix(vColor * (0.82 + 0.3 * ndv), uRim, edge);
  fragColor = vec4(c * a, a * (1.0 - uAdd));
}`;

const floorVertex = /* glsl */ `
out vec2 vP;
void main() {
  vP = position.xz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const floorFragment = /* glsl */ `
layout(location = 0) out highp vec4 fragColor;
uniform vec3 uColor;
uniform float uPool;
uniform float uRing;
in vec2 vP;
void main() {
  float r = length(vP);
  float pool = exp(-r * r / 0.15) * uPool;
  float w = max(fwidth(r), 0.0005);
  float ring = (1.0 - smoothstep(w * 0.5, w * 1.5, abs(r - 0.5))) * uRing;
  float a = clamp(pool + ring, 0.0, 1.0) * (1.0 - smoothstep(0.9, 1.2, r));
  fragColor = vec4(uColor * a, a);
}`;

const pinVertex = /* glsl */ `
in vec3 aPin;
uniform float uPx;
out float vSel;
flat out float vIndex;
void main() {
  vSel = aPin.y;
  vIndex = aPin.z;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  mv.xyz *= 1.0 - 0.02 / length(mv.xyz); // two centimetres towards the eye, so the pin sits on the skin
  gl_Position = projectionMatrix * mv;
  gl_PointSize = (11.0 + 11.0 * aPin.x) * (1.0 + 0.3 * aPin.y) * uPx;
}`;

const pinFragment = /* glsl */ `
layout(location = 0) out highp vec4 fragColor;
uniform vec3 uColor;
uniform vec3 uRing;
uniform float uPick;
in float vSel;
flat in float vIndex;
void main() {
  float r = length(gl_PointCoord * 2.0 - 1.0);
  if (uPick > 0.5) {
    if (r > 0.92) discard;
    fragColor = vec4(0.0, (vIndex + 1.0) / 255.0, 0.0, 1.0);
    return;
  }
  float e = fwidth(r);
  float dot = 1.0 - smoothstep(0.46 - e, 0.46 + e, r);
  float ring = smoothstep(0.64 - e, 0.64 + e, r) * (1.0 - smoothstep(0.88 - e, 0.88 + e, r));
  float halo = (1.0 - smoothstep(0.0, 1.0, r)) * 0.22;
  vec3 c = mix(uColor, uRing, ring * vSel);
  float a = clamp(dot + ring * (0.5 + 0.5 * vSel) + halo, 0.0, 1.0);
  fragColor = vec4(c * a, a);
}`;

// ───────────────────────────────────────────────────────────── the scene

function premultiplied(fragmentShader: string, vertexShader: string, uniforms: Record<string, IUniform>): ShaderMaterial {
  return new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader,
    fragmentShader,
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: OneFactor,
    blendDstAlpha: OneMinusSrcAlphaFactor,
  });
}

function vec3Of(key: Parameters<typeof rgba>[0], into: Vector3): Vector3 {
  const c = rgba(key);
  return into.set(c[0], c[1], c[2]);
}

/** The triangles that lie wholly below `height`, as a new index list. */
function trianglesBelow(positions: Float32Array, indices: Uint32Array, height: number): Uint32Array {
  const out = new Uint32Array(indices.length);
  let n = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]!;
    const b = indices[t + 1]!;
    const c = indices[t + 2]!;
    if (positions[a * 3 + 1]! < height && positions[b * 3 + 1]! < height && positions[c * 3 + 1]! < height) {
      out[n++] = a;
      out[n++] = b;
      out[n++] = c;
    }
  }
  return out.slice(0, n);
}

/**
 * Builds the scene on `canvas`. Returns null when WebGL2 is not available, in which case
 * the caller falls back to the 2D map.
 */
export function createAtlasScene(canvas: HTMLCanvasElement, body: BodyModel): AtlasScene | null {
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl2", { alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: "high-performance" });
  } catch {
    gl = null;
  }
  if (!gl) return null;

  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true, premultipliedAlpha: true });
  } catch {
    return null;
  }
  renderer.autoClear = false;
  renderer.setClearAlpha(0);

  const camera = new PerspectiveCamera(FOV, 1, 0.1, 60);
  const cameraPosition: Vec3 = [0, 0, 1];
  let width = 1;
  let height = 1;

  // Per-region data: row 0 colour and strength, row 1 hatch, opacity, hover, selected.
  const regionData = new Float32Array(REGION_SLOTS * 2 * 4);
  const regionTexture = new DataTexture(regionData, REGION_SLOTS, 2, RGBAFormat, FloatType);
  regionTexture.minFilter = NearestFilter;
  regionTexture.magFilter = NearestFilter;
  regionTexture.generateMipmaps = false;
  regionTexture.needsUpdate = true;

  // Geometry.
  const shell = body.shell;
  const shellGeometry = new BufferGeometry();
  shellGeometry.setAttribute("position", new BufferAttribute(shell.positions, 3));
  shellGeometry.setAttribute("normal", new BufferAttribute(shell.normals, 3));
  const regionAttr = new Float32Array(shell.vertexCount * 3);
  for (let v = 0; v < shell.vertexCount; v++) {
    regionAttr[v * 3] = shell.region[v]!;
    regionAttr[v * 3 + 1] = shell.region2[v]!;
    regionAttr[v * 3 + 2] = shell.blend[v]!;
  }
  shellGeometry.setAttribute("aRegion", new BufferAttribute(regionAttr, 3));
  shellGeometry.setIndex(new BufferAttribute(shell.indices, 1));
  shellGeometry.computeBoundingSphere();

  // The reflection fades out below the knee, so it only needs the triangles near the floor.
  const lowGeometry = new BufferGeometry();
  for (const name of ["position", "normal", "aRegion"]) lowGeometry.setAttribute(name, shellGeometry.getAttribute(name));
  lowGeometry.setIndex(new BufferAttribute(trianglesBelow(shell.positions, shell.indices, 0.5), 1));

  const inner = body.internals;
  const innerGeometry = new BufferGeometry();
  innerGeometry.setAttribute("position", new BufferAttribute(inner.positions, 3));
  innerGeometry.setAttribute("normal", new BufferAttribute(inner.normals, 3));
  innerGeometry.setAttribute("aSystem", new BufferAttribute(Float32Array.from(inner.system), 1));
  innerGeometry.setAttribute("aRegion", new BufferAttribute(Float32Array.from(inner.region, (r) => (r === NO_REGION ? NO_REGION_SLOT : r)), 1));
  innerGeometry.setAttribute("aGlow", new BufferAttribute(inner.glow, 1));
  innerGeometry.setIndex(new BufferAttribute(inner.indices, 1));
  innerGeometry.computeBoundingSphere();

  const floorGeometry = new BufferGeometry();
  const F = 1.3;
  floorGeometry.setAttribute("position", new BufferAttribute(new Float32Array([-F, 0, -F, F, 0, -F, F, 0, F, -F, 0, F]), 3));
  floorGeometry.setIndex([0, 2, 1, 0, 3, 2]);
  floorGeometry.computeBoundingSphere();

  let pinGeometry = new BufferGeometry();

  // Uniforms shared by the shell's passes.
  const shared = {
    uRegions: { value: regionTexture },
    uLift: { value: LIFT },
  };
  const shellUniforms = (mirror: number): Record<string, IUniform> => ({
    ...shared,
    uBase: { value: new Vector3() },
    uBaseAlpha: { value: 0.6 },
    uRim: { value: new Vector3() },
    uRimAlpha: { value: 0.25 },
    uHatch: { value: new Vector3() },
    uHatchAlpha: { value: 0.5 },
    uHatchShift: { value: 0 },
    uPx: { value: 1 },
    uShell: { value: 1 },
    uNight: { value: 1 },
    uMirror: { value: mirror },
    uLight: { value: new Vector3(-0.42, 0.62, 0.66).normalize() },
  });

  const shellMaterial = premultiplied(shellFragment, shellVertex, shellUniforms(0));
  shellMaterial.depthFunc = 3; // LessEqualDepth
  const mirrorMaterial = premultiplied(shellFragment, shellVertex, shellUniforms(1));
  mirrorMaterial.depthFunc = 3;
  const depthMaterial = new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: shellVertex,
    fragmentShader: depthFragment,
    uniforms: { ...shared },
    transparent: true,
    colorWrite: false,
    depthWrite: true,
  });
  const idMaterial = new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: shellVertex,
    fragmentShader: idFragment,
    uniforms: { ...shared },
    blending: NoBlending,
  });

  const innerUniforms = (pick: number): Record<string, IUniform> => ({
    uRegions: shared.uRegions,
    uVis: { value: [0, 0, 0, 0, 0] },
    uSilhouette: { value: 1 },
    uSystemColor: { value: [new Vector3(), new Vector3(), new Vector3(), new Vector3(), new Vector3()] },
    uPick: { value: pick },
    uAdd: { value: 0.7 },
    uRim: { value: new Vector3() },
  });
  const innerMaterial = premultiplied(innerFragment, innerVertex, innerUniforms(0));
  const innerIdMaterial = new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: innerVertex,
    fragmentShader: idFragment,
    uniforms: innerUniforms(1),
    blending: NoBlending,
  });

  const floorMaterial = premultiplied(floorFragment, floorVertex, {
    uColor: { value: new Vector3() },
    uPool: { value: 0.1 },
    uRing: { value: 0.14 },
  });
  floorMaterial.depthTest = false;

  const pinUniforms = (pick: number): Record<string, IUniform> => ({
    uColor: { value: new Vector3() },
    uRing: { value: new Vector3() },
    uPx: { value: 1 },
    uPick: { value: pick },
  });
  const pinMaterial = premultiplied(pinFragment, pinVertex, pinUniforms(0));
  const pinIdMaterial = new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: pinVertex,
    fragmentShader: pinFragment,
    uniforms: pinUniforms(1),
    blending: NoBlending,
  });

  // The visible scene, in drawing order.
  const scene = new Scene();
  const ordered = (object: Mesh | Points, order: number) => {
    object.renderOrder = order;
    object.frustumCulled = false;
    scene.add(object);
    return object;
  };
  ordered(new Mesh(floorGeometry, floorMaterial), 0);
  const mirrorDepth = ordered(new Mesh(lowGeometry, depthMaterial), 1);
  const mirrorShell = ordered(new Mesh(lowGeometry, mirrorMaterial), 2);
  mirrorDepth.scale.y = -1;
  mirrorShell.scale.y = -1;
  ordered(new Mesh(innerGeometry, innerMaterial), 3);
  ordered(new Mesh(shellGeometry, depthMaterial), 4);
  ordered(new Mesh(shellGeometry, shellMaterial), 5);
  const pinPoints = ordered(new Points(pinGeometry, pinMaterial), 6);
  pinPoints.visible = false;

  // The picking scenes.
  const idScene = new Scene();
  const idShell = new Mesh(shellGeometry, idMaterial);
  idShell.frustumCulled = false;
  const idPins = new Points(pinGeometry, pinIdMaterial);
  idPins.frustumCulled = false;
  idPins.visible = false;
  idScene.add(idShell, idPins);
  const idInnerScene = new Scene();
  const idInner = new Mesh(innerGeometry, innerIdMaterial);
  idInner.frustumCulled = false;
  idInnerScene.add(idInner);

  let idTarget = new WebGLRenderTarget(4, 4, { depthBuffer: true });
  let idPixels = new Uint8Array(4 * 4 * 4);
  let idStale = true;
  let pinCount = 0;

  const scratch = new Vector3();

  function eachShellMaterial(apply: (u: Record<string, IUniform>) => void): void {
    apply(shellMaterial.uniforms);
    apply(mirrorMaterial.uniforms);
  }

  function applyTheme(): void {
    const night = theme.peek() === "night";
    const bg = rgba("bg2");
    const neutral = rgba("neutral");
    const mixBase = night ? 0.34 : 0.42;
    eachShellMaterial((u) => {
      (u.uBase!.value as Vector3).set(
        bg[0] + (neutral[0] - bg[0]) * mixBase,
        bg[1] + (neutral[1] - bg[1]) * mixBase,
        bg[2] + (neutral[2] - bg[2]) * mixBase,
      );
      u.uBaseAlpha!.value = night ? 0.5 : 0.7;
      vec3Of("text1", u.uRim!.value as Vector3);
      u.uRimAlpha!.value = night ? 0.5 : 0.36;
      vec3Of(night ? "text2" : "text3", u.uHatch!.value as Vector3);
      u.uHatchAlpha!.value = night ? 0.3 : 0.42;
      u.uNight!.value = night ? 1 : 0;
    });
    const systems: Parameters<typeof rgba>[0][] = ["neutral", "heart", "breath", "body", "env"];
    for (const m of [innerMaterial, innerIdMaterial]) {
      systems.forEach((key, i) => vec3Of(key, (m.uniforms.uSystemColor!.value as Vector3[])[i]!));
      m.uniforms.uAdd!.value = night ? 0.72 : 0;
      vec3Of("text1", m.uniforms.uRim!.value as Vector3);
    }
    vec3Of("text1", floorMaterial.uniforms.uColor!.value as Vector3);
    floorMaterial.uniforms.uPool!.value = night ? 0.085 : 0.1;
    floorMaterial.uniforms.uRing!.value = night ? 0.16 : 0.2;
    for (const m of [pinMaterial, pinIdMaterial]) {
      vec3Of("watch", m.uniforms.uColor!.value as Vector3);
      vec3Of("text1", m.uniforms.uRing!.value as Vector3);
    }
  }
  applyTheme();

  return {
    fov: FOV,

    setSize(w, h, pixelRatio) {
      width = Math.max(1, w);
      height = Math.max(1, h);
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      const tw = Math.max(2, Math.ceil((width * pixelRatio) / 4));
      const th = Math.max(2, Math.ceil((height * pixelRatio) / 4));
      if (tw !== idTarget.width || th !== idTarget.height) {
        idTarget.dispose();
        idTarget = new WebGLRenderTarget(tw, th, { depthBuffer: true });
        idPixels = new Uint8Array(tw * th * 4);
      }
      eachShellMaterial((u) => (u.uPx!.value = pixelRatio));
      pinMaterial.uniforms.uPx!.value = pixelRatio;
      pinIdMaterial.uniforms.uPx!.value = pixelRatio / 4;
      idStale = true;
    },

    setCamera(c) {
      orbitPosition(cameraPosition, c.target, c.yaw, c.pitch, c.distance);
      camera.position.set(cameraPosition[0], cameraPosition[1], cameraPosition[2]);
      camera.lookAt(c.target[0], c.target[1], c.target[2]);
      camera.near = Math.max(0.1, c.distance - 2.5);
      camera.far = c.distance + 2.5;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      idStale = true;
    },

    setRegionData(wash, fx, othersOpacity) {
      regionData.fill(0);
      regionData.set(wash.subarray(0, Math.min(wash.length, NO_REGION_SLOT * 4)), 0);
      regionData.set(fx.subarray(0, Math.min(fx.length, NO_REGION_SLOT * 4)), REGION_SLOTS * 4);
      regionData[REGION_SLOTS * 4 + NO_REGION_SLOT * 4 + 1] = othersOpacity;
      regionTexture.needsUpdate = true;
    },

    setLayer(layer) {
      const silhouette = Math.min(1, Math.max(0, 1 - layer));
      eachShellMaterial((u) => (u.uShell!.value = silhouette));
      for (const m of [innerMaterial, innerIdMaterial]) {
        const vis = m.uniforms.uVis!.value as number[];
        for (let s = 1; s <= 4; s++) vis[s] = Math.min(1, Math.max(0, 1 - Math.abs(layer - s)));
        m.uniforms.uSilhouette!.value = silhouette;
      }
      idStale = true;
    },

    setHatchShift(pixels) {
      eachShellMaterial((u) => (u.uHatchShift!.value = pixels));
    },

    setPins(pins) {
      pinCount = Math.min(pins.length, 254);
      pinGeometry.dispose();
      pinGeometry = new BufferGeometry();
      const position = new Float32Array(pinCount * 3);
      const data = new Float32Array(pinCount * 3);
      for (let i = 0; i < pinCount; i++) {
        const p = pins[i]!;
        position.set(p.position, i * 3);
        data[i * 3] = Math.min(1, Math.max(0, p.intensity));
        data[i * 3 + 1] = p.selected ? 1 : 0;
        data[i * 3 + 2] = i;
      }
      pinGeometry.setAttribute("position", new BufferAttribute(position, 3));
      pinGeometry.setAttribute("aPin", new BufferAttribute(data, 3));
      pinPoints.geometry = pinGeometry;
      idPins.geometry = pinGeometry;
      pinPoints.visible = pinCount > 0;
      idPins.visible = pinCount > 0;
      idStale = true;
    },

    applyTheme,

    render() {
      renderer.setRenderTarget(null);
      renderer.clear(true, true, true);
      renderer.render(scene, camera);
    },

    pick(x, y) {
      if (idStale) {
        renderer.setRenderTarget(idTarget);
        renderer.clear(true, true, true);
        renderer.render(idScene, camera);
        renderer.clearDepth();
        renderer.render(idInnerScene, camera);
        renderer.readRenderTargetPixels(idTarget, 0, 0, idTarget.width, idTarget.height, idPixels);
        renderer.setRenderTarget(null);
        idStale = false;
      }
      if (x < 0 || y < 0 || x >= width || y >= height) return { region: null, pin: -1 };
      const ix = Math.min(idTarget.width - 1, Math.floor((x / width) * idTarget.width));
      const iy = Math.min(idTarget.height - 1, Math.floor((1 - y / height) * idTarget.height));
      const at = (iy * idTarget.width + ix) * 4;
      const pin = idPixels[at + 1]! - 1;
      const region = idPixels[at]! - 1;
      return {
        region: pin < 0 && region >= 0 && region < regions.length ? regions[region]!.id : null,
        pin: pin >= 0 && pin < pinCount ? pin : -1,
      };
    },

    project(point) {
      scratch.set(point[0], point[1], point[2]).project(camera);
      return [(scratch.x * 0.5 + 0.5) * width, (1 - (scratch.y * 0.5 + 0.5)) * height];
    },

    ray(x, y) {
      scratch.set((x / width) * 2 - 1, -((y / height) * 2 - 1), 0.5).unproject(camera);
      const dx = scratch.x - cameraPosition[0];
      const dy = scratch.y - cameraPosition[1];
      const dz = scratch.z - cameraPosition[2];
      const len = Math.hypot(dx, dy, dz) || 1;
      return { origin: [cameraPosition[0], cameraPosition[1], cameraPosition[2]], direction: [dx / len, dy / len, dz / len] };
    },

    dispose() {
      shellGeometry.dispose();
      lowGeometry.dispose();
      innerGeometry.dispose();
      floorGeometry.dispose();
      pinGeometry.dispose();
      for (const m of [shellMaterial, mirrorMaterial, depthMaterial, idMaterial, innerMaterial, innerIdMaterial, floorMaterial, pinMaterial, pinIdMaterial]) m.dispose();
      regionTexture.dispose();
      idTarget.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
