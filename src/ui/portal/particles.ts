/**
 * The Portal's particle field: instanced points on a WebGL2 canvas.
 *
 * Every particle is one instance with a seed, a spawn time and a ring slot. Where it is and
 * how bright it is are computed in the vertex shader from the seed and its age alone, so a
 * frame costs one draw call and a handful of uniforms; the CPU uploads data only when new
 * particles are spawned. Three kinds share the buffer:
 *
 *   data  (kind 0)  spirals in from outside and settles on the ring of its family
 *   dust  (kind 1)  drifts round the idle ring and reacts to the gravity well
 *   burst (kind 2)  the dropped file dissolving, then being drawn into the ring
 *
 * Night draws additively (a premultiplied colour with almost no alpha adds light to the page
 * behind the canvas); Daylight draws ordinary ink dots, because light cannot be added to a
 * white page.
 */
import type { Rng } from "@/util/random";

export const MAX_RINGS = 16;
export const DUST_COUNT = 520;
export const BURST_COUNT = 900;
/** Seconds a data particle takes to reach its ring, on average. */
export const INFALL_SECONDS = 2.3;
/** Radius of the idle ring in ring units; the SVG ring in Portal.tsx is drawn at the same radius. */
export const IDLE_RING_RADIUS = 0.78;

const STRIDE = 10; // floats per instance: seed 4, info 4 (spawn, slot, kind, spare), origin 2
const NEVER = 1e9;

const VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aSeed;
layout(location = 2) in vec4 aInfo;
layout(location = 3) in vec2 aOrigin;

uniform vec2 uViewport;
uniform vec2 uCenter;
uniform float uUnit;
uniform float uDpr;
uniform float uTime;
uniform float uPhase;
uniform float uIdle;
uniform float uWell;
uniform float uCollapse;
uniform float uInfall;
uniform float uIdleRadius;
uniform float uRadius[${MAX_RINGS}];
uniform float uWidth[${MAX_RINGS}];
uniform float uAlpha[${MAX_RINGS}];
uniform vec3 uColor[${MAX_RINGS}];
uniform vec3 uBrandA;
uniform vec3 uBrandB;

out vec2 vUv;
out vec4 vColor;

const float TAU = 6.28318530718;
const float ARMS = 3.0;

float gauss(vec2 s) {
  return clamp(sqrt(-2.0 * log(max(s.x, 0.0001))) * cos(TAU * s.y), -2.6, 2.6);
}

void main() {
  float kind = aInfo.z;
  float age = uTime - aInfo.x;
  vec2 pos = vec2(0.0);
  vec3 color = vec3(1.0);
  float alpha = 0.0;
  float size = 1.0;

  if (kind < 0.5) {
    int slot = int(aInfo.y + 0.5);
    float life = uInfall * (0.85 + 0.3 * aSeed.y);
    float p = clamp(age / life, 0.0, 1.0);
    float e = 1.0 - pow(1.0 - p, 3.0);
    float flight = 1.0 - e;
    float ringR = uRadius[slot] + gauss(aSeed.zw) * uWidth[slot];
    float startR = 1.3 + 0.14 * fract(aSeed.x * 13.7);
    float r = mix(startR, ringR, e);
    // Particles arrive along a few spiral arms that turn with the time of birth. Each arm is
    // a narrow jet far out and fans across its whole sector as it lands, so rings fill evenly.
    float sector = TAU / ARMS;
    float arm = floor(aSeed.x * ARMS);
    float across = fract(aSeed.x * ARMS) - 0.5;
    float fan = 1.0 - 0.84 * pow(flight, 0.6);
    float omega = 0.1 / pow(max(ringR, 0.25), 1.5);
    float theta = arm * sector + aInfo.x * 0.8 + across * sector * fan + omega * uTime - pow(flight, 1.25) * (2.5 + 0.5 * aSeed.y);
    r += sin(uTime * 0.7 + aSeed.w * TAU) * 0.004 * e;

    float c = clamp(uCollapse * 1.5 - 0.5 * aSeed.y, 0.0, 1.0);
    float ce = c * c * (3.0 - 2.0 * c);
    r *= 1.0 - ce;
    theta += ce * ce * 4.5;

    pos = r * vec2(cos(theta), sin(theta));
    color = uColor[slot];
    float twinkle = 0.84 + 0.16 * sin(uTime * (1.0 + 2.0 * aSeed.w) + aSeed.z * TAU);
    alpha = smoothstep(0.0, 0.22 * life, age) * mix(uAlpha[slot], 0.72, flight) * twinkle;
    alpha *= 1.0 - smoothstep(0.7, 1.0, c);
    float big = pow(aSeed.w, 6.0);
    size = 1.05 + 2.2 * big - 0.25 * flight + ce * 0.8;
  } else if (kind < 1.5) {
    float spread = 0.012 + 0.055 * uWell;
    float r = uIdleRadius * (1.0 + 0.07 * uWell) + gauss(aSeed.zw) * spread;
    float theta = aSeed.x * TAU + uPhase * (0.55 + 0.9 * aSeed.y);
    pos = r * vec2(cos(theta), sin(theta));
    color = mix(uBrandA, uBrandB, 0.5 + 0.5 * sin(theta + 0.9));
    alpha = uIdle * (0.3 + 0.7 * aSeed.w) * (0.55 + 0.45 * uWell);
    size = 1.0 + 1.9 * pow(aSeed.w, 3.0) + 0.9 * uWell;
  } else {
    float life = 1.0 + 0.9 * aSeed.y;
    float p = clamp(age / life, 0.0, 1.0);
    float d = 1.0 - exp(-5.0 * p);
    float a0 = aSeed.x * TAU;
    vec2 puff = aOrigin + vec2(cos(a0), sin(a0)) * d * (0.04 + 0.34 * aSeed.w);
    float swirl = p * p * 2.4;
    float cs = cos(swirl);
    float sn = sin(swirl);
    pos = vec2(cs * puff.x - sn * puff.y, sn * puff.x + cs * puff.y);
    float rr = max(length(pos), 0.04);
    pos *= mix(1.0, uIdleRadius / rr, smoothstep(0.15, 1.0, p) * 0.9);
    color = mix(uBrandA, uBrandB, aSeed.z);
    alpha = smoothstep(0.0, 0.05, p) * (1.0 - smoothstep(0.5, 1.0, p));
    size = 1.3 + 2.4 * pow(aSeed.w, 3.0);
  }

  if (age < 0.0 || alpha < 0.004) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vUv = vec2(0.0);
    vColor = vec4(0.0);
    return;
  }
  float halfPx = size * 2.1 * uDpr * clamp(uUnit / (uDpr * 184.0), 0.62, 1.25);
  vec2 px = uCenter + pos * uUnit + aCorner * halfPx;
  vec2 clip = px / uViewport * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  vUv = aCorner;
  vColor = vec4(color, alpha);
}`;

const FRAG = `#version 300 es
precision mediump float;
in vec2 vUv;
in vec4 vColor;
uniform float uAdditive;
uniform float uHalo;
out vec4 outColor;

void main() {
  float d = dot(vUv, vUv);
  if (d > 1.0) discard;
  float halo = exp(-d * 4.5) * uHalo;
  float core = 1.0 - smoothstep(0.03, 0.26, d);
  float a = vColor.a * min(1.0, halo + core);
  outColor = vec4(vColor.rgb * a, a * (1.0 - uAdditive));
}`;

export interface FieldFrame {
  time: number;
  /** Integrated phase of the idle dust, in radians at unit speed. */
  phase: number;
  idle: number;
  well: number;
  collapse: number;
}

export interface FieldLook {
  /** One colour per ring slot, as 0..1 floats. */
  ringColors: readonly (readonly number[])[];
  brandA: readonly number[];
  brandB: readonly number[];
  /** 1 adds light to the page (Night), 0 paints over it (Daylight). */
  additive: number;
  halo: number;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export class ParticleField {
  /** Returns null when WebGL2 is missing or the shaders do not build; the Portal then shows the plain view. */
  static create(canvas: HTMLCanvasElement, capacity: number): ParticleField | null {
    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
    } catch {
      gl = null;
    }
    if (!gl) return null;
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    const program = gl.createProgram();
    if (!vs || !fs || !program) return null;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    return new ParticleField(canvas, gl, program, capacity);
  }

  private readonly data: Float32Array;
  private readonly total: number;
  private readonly dataStart = DUST_COUNT + BURST_COUNT;
  private dataCount = 0;
  private dirtyFrom = Infinity;
  private dirtyTo = -1;
  private readonly vao: WebGLVertexArrayObject | null;
  private readonly instanceBuffer: WebGLBuffer | null;
  private readonly quadBuffer: WebGLBuffer | null;
  private readonly u: Record<string, WebGLUniformLocation | null> = {};
  private readonly radius = new Float32Array(MAX_RINGS);
  private readonly width = new Float32Array(MAX_RINGS);
  private readonly alpha = new Float32Array(MAX_RINGS);
  private readonly colorData = new Float32Array(MAX_RINGS * 3);
  private center: [number, number] = [0, 0];
  private unit = 1;
  private dpr = 1;
  private disposed = false;

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly gl: WebGL2RenderingContext,
    private readonly program: WebGLProgram,
    readonly capacity: number,
  ) {
    this.total = this.dataStart + capacity;
    this.data = new Float32Array(this.total * STRIDE);
    for (let i = 0; i < this.total; i++) {
      const o = i * STRIDE;
      this.data[o + 4] = NEVER;
      this.data[o + 6] = i < DUST_COUNT ? 1 : i < this.dataStart ? 2 : 0;
    }

    const names = [
      "uViewport", "uCenter", "uUnit", "uDpr", "uTime", "uPhase", "uIdle", "uWell", "uCollapse", "uInfall", "uIdleRadius",
      "uRadius", "uWidth", "uAlpha", "uColor", "uBrandA", "uBrandB", "uAdditive", "uHalo",
    ];
    for (const n of names) this.u[n] = gl.getUniformLocation(program, n);

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.instanceBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW);
    const bytes = STRIDE * 4;
    const attr = (loc: number, size: number, offset: number) => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, bytes, offset * 4);
      gl.vertexAttribDivisor(loc, 1);
    };
    attr(1, 4, 0);
    attr(2, 4, 4);
    attr(3, 2, 8);
    gl.bindVertexArray(null);

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
  }

  /** Data particles spawned so far. */
  get count(): number {
    return this.dataCount;
  }

  get full(): boolean {
    return this.dataCount >= this.capacity;
  }

  /** Gives the dust its seeds. Call once, with a seeded generator, before the first frame. */
  seedDust(rng: Rng): void {
    for (let i = 0; i < DUST_COUNT; i++) {
      const o = i * STRIDE;
      for (let k = 0; k < 4; k++) this.data[o + k] = rng.next();
      this.data[o + 4] = -NEVER;
    }
    this.markDirty(0, DUST_COUNT);
  }

  /** Sets the canvas backing size. Returns true when it changed. */
  resize(cssWidth: number, cssHeight: number, dpr: number): boolean {
    const w = Math.max(1, Math.round(cssWidth * dpr));
    const h = Math.max(1, Math.round(cssHeight * dpr));
    this.dpr = dpr;
    if (this.canvas.width === w && this.canvas.height === h) return false;
    this.canvas.width = w;
    this.canvas.height = h;
    return true;
  }

  /** Ring centre and the length of one ring unit, in CSS pixels from the canvas's top left. */
  setGeometry(centerX: number, centerY: number, unit: number): void {
    this.center = [centerX, centerY];
    this.unit = unit;
  }

  setRing(slot: number, radius: number, width: number, alpha: number): void {
    if (slot < 0 || slot >= MAX_RINGS) return;
    this.radius[slot] = radius;
    this.width[slot] = width;
    this.alpha[slot] = alpha;
  }

  setLook(look: FieldLook): void {
    const gl = this.gl;
    if (this.disposed) return;
    for (let i = 0; i < MAX_RINGS; i++) {
      const c = look.ringColors[i] ?? look.ringColors[look.ringColors.length - 1] ?? [1, 1, 1];
      this.colorData[i * 3] = c[0] ?? 1;
      this.colorData[i * 3 + 1] = c[1] ?? 1;
      this.colorData[i * 3 + 2] = c[2] ?? 1;
    }
    gl.useProgram(this.program);
    gl.uniform3fv(this.u.uColor!, this.colorData);
    gl.uniform3f(this.u.uBrandA!, look.brandA[0] ?? 1, look.brandA[1] ?? 1, look.brandA[2] ?? 1);
    gl.uniform3f(this.u.uBrandB!, look.brandB[0] ?? 1, look.brandB[1] ?? 1, look.brandB[2] ?? 1);
    gl.uniform1f(this.u.uAdditive!, look.additive);
    gl.uniform1f(this.u.uHalo!, look.halo);
  }

  /**
   * Adds `count` data particles to ring `slot`, born evenly between `t0` and `t1` (seconds on
   * the field's clock; a time in the future keeps the particle hidden until then). Returns how
   * many fitted.
   */
  spawn(slot: number, count: number, t0: number, t1: number, rng: Rng): number {
    const n = Math.max(0, Math.min(Math.floor(count), this.capacity - this.dataCount));
    if (n === 0) return 0;
    const first = this.dataStart + this.dataCount;
    for (let j = 0; j < n; j++) {
      const o = (first + j) * STRIDE;
      this.data[o] = rng.next();
      this.data[o + 1] = rng.next();
      this.data[o + 2] = rng.next();
      this.data[o + 3] = rng.next();
      this.data[o + 4] = t0 + ((t1 - t0) * (j + rng.next())) / n;
      this.data[o + 5] = Math.min(MAX_RINGS - 1, Math.max(0, slot));
      this.data[o + 6] = 0;
    }
    this.dataCount += n;
    this.markDirty(first, first + n);
    return n;
  }

  /** The dropped file dissolving: a puff at `origin` (ring units from the centre) starting at `time`. */
  burst(originX: number, originY: number, time: number, rng: Rng): void {
    for (let i = DUST_COUNT; i < this.dataStart; i++) {
      const o = i * STRIDE;
      for (let k = 0; k < 4; k++) this.data[o + k] = rng.next();
      this.data[o + 4] = time + rng.next() * 0.12;
      this.data[o + 8] = originX;
      this.data[o + 9] = originY;
    }
    this.markDirty(DUST_COUNT, this.dataStart);
  }

  /** Removes every data particle (the dust and any burst stay). */
  clearData(): void {
    this.dataCount = 0;
  }

  private markDirty(from: number, to: number): void {
    this.dirtyFrom = Math.min(this.dirtyFrom, from);
    this.dirtyTo = Math.max(this.dirtyTo, to);
  }

  draw(frame: FieldFrame): void {
    const gl = this.gl;
    if (this.disposed || gl.isContextLost()) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    if (this.dirtyTo > this.dirtyFrom) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, this.dirtyFrom * STRIDE * 4, this.data, this.dirtyFrom * STRIDE, (this.dirtyTo - this.dirtyFrom) * STRIDE);
      this.dirtyFrom = Infinity;
      this.dirtyTo = -1;
    }
    const d = this.dpr;
    gl.uniform2f(this.u.uViewport!, this.canvas.width, this.canvas.height);
    gl.uniform2f(this.u.uCenter!, this.center[0] * d, this.center[1] * d);
    gl.uniform1f(this.u.uUnit!, this.unit * d);
    gl.uniform1f(this.u.uDpr!, d);
    gl.uniform1f(this.u.uTime!, frame.time);
    gl.uniform1f(this.u.uPhase!, frame.phase);
    gl.uniform1f(this.u.uIdle!, frame.idle);
    gl.uniform1f(this.u.uWell!, frame.well);
    gl.uniform1f(this.u.uCollapse!, frame.collapse);
    gl.uniform1f(this.u.uInfall!, INFALL_SECONDS);
    gl.uniform1f(this.u.uIdleRadius!, IDLE_RING_RADIUS);
    gl.uniform1fv(this.u.uRadius!, this.radius);
    gl.uniform1fv(this.u.uWidth!, this.width);
    gl.uniform1fv(this.u.uAlpha!, this.alpha);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.dataStart + this.dataCount);
    gl.bindVertexArray(null);
  }

  /** Clears the canvas without drawing: used when the loop goes to sleep. */
  blank(): void {
    if (this.disposed || this.gl.isContextLost()) return;
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    gl.deleteBuffer(this.instanceBuffer);
    gl.deleteBuffer(this.quadBuffer);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}
