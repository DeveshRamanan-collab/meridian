/**
 * F0 test 10: raw WebGL2 at the size of the Atlas body. A 200,000-triangle torus with
 * per-vertex lighting turns for three seconds, then three more with a picking pass each
 * frame: the same mesh drawn into an ID buffer and one `readPixels` under the centre.
 * Frame times come from requestAnimationFrame, so the display's refresh rate caps them.
 */

import { now, percentile, round, sleep, type TestDef } from "../lab";

const AROUND = 400;
const TUBE = 250; // 400 x 250 quads = 200,000 triangles
const SECONDS = 3;

const VERTEX = `#version 300 es
in vec3 position;
in vec3 normal;
uniform mat4 mvp;
uniform mat4 model;
out vec3 shade;
flat out uint vertexId;
void main() {
  vec3 n = normalize(mat3(model) * normal);
  float light = max(dot(n, normalize(vec3(0.4, 0.7, 0.6))), 0.0);
  shade = vec3(0.30, 0.62, 0.80) * (0.22 + 0.78 * light);
  vertexId = uint(gl_VertexID);
  gl_Position = mvp * vec4(position, 1.0);
}`;

const COLOR = `#version 300 es
precision mediump float;
in vec3 shade;
out vec4 color;
void main() { color = vec4(shade, 1.0); }`;

const PICK = `#version 300 es
precision mediump float;
flat in uint vertexId;
out vec4 color;
void main() {
  uint id = vertexId + 1u;
  color = vec4(float(id & 255u), float((id >> 8) & 255u), float((id >> 16) & 255u), 255.0) / 255.0;
}`;

function torus(): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const R = 1;
  const r = 0.38;
  const positions = new Float32Array(AROUND * TUBE * 3);
  const normals = new Float32Array(AROUND * TUBE * 3);
  for (let i = 0; i < AROUND; i++) {
    const u = (i / AROUND) * Math.PI * 2;
    for (let j = 0; j < TUBE; j++) {
      const v = (j / TUBE) * Math.PI * 2;
      const k = (i * TUBE + j) * 3;
      const nx = Math.cos(u) * Math.cos(v);
      const ny = Math.sin(u) * Math.cos(v);
      const nz = Math.sin(v);
      positions[k] = R * Math.cos(u) + r * nx;
      positions[k + 1] = R * Math.sin(u) + r * ny;
      positions[k + 2] = r * nz;
      normals[k] = nx;
      normals[k + 1] = ny;
      normals[k + 2] = nz;
    }
  }
  const indices = new Uint32Array(AROUND * TUBE * 6);
  let at = 0;
  for (let i = 0; i < AROUND; i++) {
    for (let j = 0; j < TUBE; j++) {
      const a = i * TUBE + j;
      const b = ((i + 1) % AROUND) * TUBE + j;
      const c = ((i + 1) % AROUND) * TUBE + ((j + 1) % TUBE);
      const d = i * TUBE + ((j + 1) % TUBE);
      indices.set([a, b, d, b, c, d], at);
      at += 6;
    }
  }
  return { positions, normals, indices };
}

/** Column-major 4x4 matrices: just what one turning object needs. */
function multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k];
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

function perspective(fovY: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovY / 2);
  const nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}

function rotation(t: number): Float32Array {
  const a = t * 0.0006;
  const b = 0.9;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const cb = Math.cos(b);
  const sb = Math.sin(b);
  // Turn about z, then tilt about x, then move back from the camera.
  return new Float32Array([ca, sa * cb, sa * sb, 0, -sa, ca * cb, ca * sb, 0, 0, -sb, cb, 0, 0, 0, -3.4, 1]);
}

function compile(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram {
  const program = gl.createProgram()!;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`SHADER: ${gl.getShaderInfoLog(shader) ?? "compile failed"}`);
    gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, "position");
  gl.bindAttribLocation(program, 1, "normal");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`SHADER: ${gl.getProgramInfoLog(program) ?? "link failed"}`);
  return program;
}

function frameStats(intervals: number[]): Record<string, number> {
  const sorted = [...intervals].sort((a, b) => a - b);
  const median = percentile(sorted, 50);
  const low = percentile(sorted, 99);
  return {
    frames: intervals.length,
    medianMs: round(median, 2),
    onePercentLowMs: round(low, 2),
    medianFps: round(1000 / median, 1),
    onePercentLowFps: round(1000 / low, 1),
  };
}

export const webgl: TestDef = {
  id: "10",
  title: "WebGL2 at Atlas size",
  purpose: "Frame times for a 200,000-triangle lit mesh, without and with a picking pass each frame.",
  timeoutMs: 60_000,
  needsFullAccess: false,
  async run(ctx) {
    const canvas = document.createElement("canvas");
    canvas.className = "stage-canvas";
    ctx.stage.replaceChildren(canvas);
    ctx.stage.hidden = false;
    const dpr = window.devicePixelRatio || 1;
    const cssWidth = Math.max(240, Math.min(640, ctx.stage.clientWidth || 640));
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssWidth * 0.6 * dpr);
    const gl = canvas.getContext("webgl2", { antialias: true, powerPreference: "high-performance" });
    if (!gl) {
      ctx.stage.hidden = true;
      return { status: "failed", summary: "WebGL2 is not available.", data: { webgl2: false } };
    }
    try {
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      const data: Record<string, unknown> = {
        webgl2: true,
        renderer: info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER)),
        vendor: info ? String(gl.getParameter(info.UNMASKED_VENDOR_WEBGL)) : String(gl.getParameter(gl.VENDOR)),
        maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
        canvas: { width: canvas.width, height: canvas.height },
        triangles: AROUND * TUBE * 2,
      };

      const mesh = torus();
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      for (const [location, array] of [
        [0, mesh.positions],
        [1, mesh.normals],
      ] as const) {
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, array, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 0, 0);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
      const colorProgram = compile(gl, VERTEX, COLOR);
      const pickProgram = compile(gl, VERTEX, PICK);

      // The ID buffer: colour and depth at the canvas's size.
      const pickTarget = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, pickTarget);
      for (const [attachment, format] of [
        [gl.COLOR_ATTACHMENT0, gl.RGBA8],
        [gl.DEPTH_ATTACHMENT, gl.DEPTH_COMPONENT24],
      ] as const) {
        const storage = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, storage);
        gl.renderbufferStorage(gl.RENDERBUFFER, format, canvas.width, canvas.height);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, storage);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      const projection = perspective(0.8, canvas.width / canvas.height, 0.1, 20);
      const draw = (program: WebGLProgram, t: number): void => {
        const model = rotation(t);
        gl.useProgram(program);
        gl.uniformMatrix4fv(gl.getUniformLocation(program, "mvp"), false, multiply(projection, model));
        gl.uniformMatrix4fv(gl.getUniformLocation(program, "model"), false, model);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.enable(gl.DEPTH_TEST);
        gl.clearColor(0.06, 0.07, 0.09, 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.drawElements(gl.TRIANGLES, mesh.indices.length, gl.UNSIGNED_INT, 0);
      };

      const pixel = new Uint8Array(4);
      let readMs = 0;
      let hits = 0;
      const pass = async (picking: boolean): Promise<number[]> => {
        const intervals: number[] = [];
        const start = now();
        let last = 0;
        await new Promise<void>((resolve) => {
          const frame = (t: number): void => {
            if (picking) {
              gl.bindFramebuffer(gl.FRAMEBUFFER, pickTarget);
              draw(pickProgram, t);
              const r0 = now();
              gl.readPixels(canvas.width >> 1, canvas.height >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
              readMs += now() - r0;
              if (pixel[0] || pixel[1] || pixel[2]) hits += 1;
              gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            }
            draw(colorProgram, t);
            if (last) intervals.push(t - last);
            last = t;
            if (now() - start < SECONDS * 1000) requestAnimationFrame(frame);
            else resolve();
          };
          requestAnimationFrame(frame);
        });
        return intervals;
      };

      ctx.progress("Drawing for three seconds");
      data.plain = frameStats(await pass(false));
      await sleep(100);
      ctx.progress("Drawing with a picking pass");
      const picked = await pass(true);
      data.picking = { ...frameStats(picked), readPixelsMsEach: round(readMs / Math.max(1, picked.length + 1), 3), centreHits: hits };
      const error = gl.getError();
      data.glError = error === gl.NO_ERROR ? null : error;
      const plain = data.plain as Record<string, number>;
      const pick = data.picking as Record<string, number>;
      return {
        status: "passed",
        summary:
          `200,000 triangles: median ${plain.medianMs} ms (${plain.medianFps} fps), 1% low ${plain.onePercentLowMs} ms; ` +
          `with picking ${pick.medianMs} ms, 1% low ${pick.onePercentLowMs} ms, readPixels ${pick.readPixelsMsEach} ms. ` +
          `Largest texture ${data.maxTextureSize} px.`,
        data,
      };
    } finally {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      ctx.stage.hidden = true;
      ctx.stage.replaceChildren();
    }
  },
};
