/**
 * The procedural body of the Atlas (PLAN.md 10.3, tier 1).
 *
 * A stylised, androgynous figure with no facial features, generated at run time from the
 * geometry written in this file, so it carries no licence obligations. The figure is a
 * signed-distance field: tapered capsules and ellipsoids joined with a smooth minimum, one
 * limb at a time so legs never web together. The field is turned into triangles with surface
 * nets on a regular grid; normals come from the field's gradient, and every vertex is
 * painted with the region it belongs to.
 *
 * Coordinates are metres. The figure stands on y = 0, is about 1.75 tall, faces +z, and its
 * own left side is +x (so it appears on the viewer's right from the front). It holds an
 * A-pose with the arms clear of the torso so each can be picked.
 *
 * Plain TypeScript: no DOM, no WebGL. It runs under Node for tests and takes roughly a tenth
 * of a second in a browser (the budget is 250 ms).
 */
import { regionIndex, regions, type RegionId } from "./regions";

export type Vec3 = [number, number, number];

/** The outer surface. `region`, `region2` and `blend` are per vertex. */
export interface ShellMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** Index into `regions` of the region the vertex belongs to. */
  region: Uint8Array;
  /** The neighbouring region the colour blends towards near a boundary (equal to `region` far from one). */
  region2: Uint8Array;
  /** Weight of `region` against `region2`: 1 well inside a region, 0.5 exactly on a boundary. */
  blend: Float32Array;
  vertexCount: number;
  triangleCount: number;
}

/** The glowing things inside the shell: organs, vessels, bones, eyes and ears. */
export interface InternalMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** 1 cardiovascular, 2 respiratory, 3 musculoskeletal, 4 sensory (the Atlas layers). */
  system: Uint8Array;
  /** Index into `regions`, or `NO_REGION`. */
  region: Uint8Array;
  /** How visible the vertex is in the plain silhouette view, 0 to 1 (the heart shows; bones do not). */
  glow: Float32Array;
  vertexCount: number;
}

export interface RegionAnchor {
  /** Middle of the region's surface (or of the organ). */
  center: Vec3;
  /** Average outward direction; near zero for regions that wrap around a limb. */
  normal: Vec3;
  /** Distance from the centre to the furthest vertex. */
  radius: number;
}

export interface BodyModel {
  shell: ShellMesh;
  internals: InternalMesh;
  anchors: Record<RegionId, RegionAnchor>;
  bounds: { min: Vec3; max: Vec3 };
  height: number;
  /** Milliseconds the build took. */
  buildMs: number;
}

export const NO_REGION = 255;
export const BODY_HEIGHT = 1.75;

// ───────────────────────────────────────────────────────────── landmarks (left side, +x)

const SHOULDER: Vec3 = [0.18, 1.42, -0.012];
const ELBOW: Vec3 = [0.263, 1.147, -0.015];
const WRIST: Vec3 = [0.319, 0.901, 0.023];
const FINGERTIP: Vec3 = [0.353, 0.722, 0.052];
const HIP: Vec3 = [0.09, 0.9, 0];
const KNEE: Vec3 = [0.086, 0.5, 0.008];
const ANKLE: Vec3 = [0.08, 0.085, -0.012];

function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function along(a: Vec3, b: Vec3, metres: number): Vec3 {
  const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  return lerp3(a, b, metres / d);
}

// ───────────────────────────────────────────────────────────── primitives

const CORE = 0;
const ARM_L = 1;
const ARM_R = 2;
const LEG_L = 3;
const LEG_R = 4;

const K_LEGS = 0.012; // the legs stay separate almost up to the pelvis
const K_LEG_CORE = 0.05;
const K_ARM_CORE = 0.036;
const BIG = 1000;

/** One shape of the field. `kind` 0 is a tapered capsule, 1 an ellipsoid (optionally turned about z). */
interface Prim {
  kind: number;
  group: number;
  k: number; // blend radius used when the shape joins its group
  ax: number; ay: number; az: number;
  bax: number; bay: number; baz: number;
  r1: number; r2: number; l2: number; rr: number; a2: number; il2: number;
  cx: number; cy: number; cz: number;
  ix: number; iy: number; iz: number;
  cs: number; sn: number; rmin: number;
  x0: number; x1: number; y0: number; y1: number; z0: number; z1: number;
}

function cone(group: number, k: number, a: Vec3, r1: number, b: Vec3, r2: number): Prim {
  const bax = b[0] - a[0];
  const bay = b[1] - a[1];
  const baz = b[2] - a[2];
  const l2 = bax * bax + bay * bay + baz * baz;
  const rr = r1 - r2;
  const r = Math.max(r1, r2);
  return {
    kind: 0, group, k,
    ax: a[0], ay: a[1], az: a[2], bax, bay, baz, r1, r2, l2, rr, a2: l2 - rr * rr, il2: 1 / l2,
    cx: 0, cy: 0, cz: 0, ix: 0, iy: 0, iz: 0, cs: 1, sn: 0, rmin: 0,
    x0: Math.min(a[0], b[0]) - r, x1: Math.max(a[0], b[0]) + r,
    y0: Math.min(a[1], b[1]) - r, y1: Math.max(a[1], b[1]) + r,
    z0: Math.min(a[2], b[2]) - r, z1: Math.max(a[2], b[2]) + r,
  };
}

function ellipsoid(group: number, k: number, c: Vec3, r: Vec3, turnZ = 0): Prim {
  const flat = turnZ === 0 ? r[0] : Math.max(r[0], r[1]);
  const tall = turnZ === 0 ? r[1] : Math.max(r[0], r[1]);
  return {
    kind: 1, group, k,
    ax: 0, ay: 0, az: 0, bax: 0, bay: 0, baz: 0, r1: 0, r2: 0, l2: 1, rr: 0, a2: 1, il2: 1,
    cx: c[0], cy: c[1], cz: c[2], ix: 1 / r[0], iy: 1 / r[1], iz: 1 / r[2],
    cs: Math.cos(turnZ), sn: Math.sin(turnZ), rmin: Math.min(r[0], r[1], r[2]),
    x0: c[0] - flat, x1: c[0] + flat, y0: c[1] - tall, y1: c[1] + tall, z0: c[2] - r[2], z1: c[2] + r[2],
  };
}

/** The same shape on the other side of the body. */
function mirrored(q: Prim, group: number): Prim {
  return {
    ...q,
    group,
    ax: -q.ax, bax: -q.bax, cx: -q.cx, sn: -q.sn,
    x0: -q.x1, x1: -q.x0,
  };
}

function primDistance(q: Prim, x: number, y: number, z: number): number {
  if (q.kind === 0) {
    const pax = x - q.ax;
    const pay = y - q.ay;
    const paz = z - q.az;
    const yy = pax * q.bax + pay * q.bay + paz * q.baz;
    const zz = yy - q.l2;
    const vx = pax * q.l2 - q.bax * yy;
    const vy = pay * q.l2 - q.bay * yy;
    const vz = paz * q.l2 - q.baz * yy;
    const x2 = vx * vx + vy * vy + vz * vz;
    const k = Math.sign(q.rr) * q.rr * q.rr * x2;
    if (Math.sign(zz) * q.a2 * zz * zz * q.l2 > k) return Math.sqrt(x2 + zz * zz * q.l2) * q.il2 - q.r2;
    if (Math.sign(yy) * q.a2 * yy * yy * q.l2 < k) return Math.sqrt(x2 + yy * yy * q.l2) * q.il2 - q.r1;
    return (Math.sqrt(x2 * q.a2 * q.il2) + yy * q.rr) * q.il2 - q.r1;
  }
  let lx = x - q.cx;
  let ly = y - q.cy;
  const lz = z - q.cz;
  if (q.sn !== 0) {
    const t = lx * q.cs + ly * q.sn;
    ly = -lx * q.sn + ly * q.cs;
    lx = t;
  }
  const ux = lx * q.ix;
  const uy = ly * q.iy;
  const uz = lz * q.iz;
  const k0 = Math.sqrt(ux * ux + uy * uy + uz * uz);
  const wx = ux * q.ix;
  const wy = uy * q.iy;
  const wz = uz * q.iz;
  const k1 = Math.sqrt(wx * wx + wy * wy + wz * wz);
  return k1 < 1e-9 ? -q.rmin : (k0 * (k0 - 1)) / k1;
}

/** Polynomial smooth minimum: a rounded join of radius about `k`. */
function smin(a: number, b: number, k: number): number {
  const h = k - Math.abs(a - b);
  const m = a < b ? a : b;
  return h > 0 ? m - (h * h * 0.25) / k : m;
}

function buildShellPrims(): Prim[] {
  const core: Prim[] = [
    ellipsoid(CORE, 0.07, [0, 1.275, 0], [0.158, 0.175, 0.105]), // rib cage
    ellipsoid(CORE, 0.07, [0, 1.075, 0], [0.131, 0.14, 0.092]), // waist
    ellipsoid(CORE, 0.07, [0, 0.94, -0.005], [0.152, 0.115, 0.1]), // pelvis
  ];
  const glute = ellipsoid(CORE, 0.04, [0.07, 0.905, -0.05], [0.08, 0.085, 0.075]);
  const yoke = cone(CORE, 0.045, [0, 1.482, -0.02], 0.05, [0.158, 1.43, -0.015], 0.045);
  const ear = ellipsoid(CORE, 0.012, [0.0765, 1.63, -0.008], [0.011, 0.029, 0.018]);
  core.push(glute, mirrored(glute, CORE), yoke, mirrored(yoke, CORE));
  core.push(
    cone(CORE, 0.035, [0, 1.44, -0.016], 0.053, [0, 1.565, -0.006], 0.048), // neck
    ellipsoid(CORE, 0.02, [0, 1.645, -0.005], [0.076, 0.105, 0.094]), // cranium
    ellipsoid(CORE, 0.035, [0, 1.588, 0.018], [0.06, 0.072, 0.068]), // jaw
    ear,
    mirrored(ear, CORE),
  );

  const handTurn = Math.atan2(FINGERTIP[0] - WRIST[0], WRIST[1] - FINGERTIP[1]);
  const palm = along(WRIST, FINGERTIP, 0.092);
  const arm: Prim[] = [
    ellipsoid(ARM_L, 0.03, [0.186, 1.408, -0.012], [0.057, 0.063, 0.057]), // deltoid
    cone(ARM_L, 0.03, SHOULDER, 0.049, ELBOW, 0.04),
    cone(ARM_L, 0.02, ELBOW, 0.042, WRIST, 0.028),
    ellipsoid(ARM_L, 0.02, palm, [0.02, 0.092, 0.044], handTurn),
    cone(ARM_L, 0.012, [WRIST[0] + 0.004, WRIST[1] - 0.04, WRIST[2] + 0.036], 0.0135, [WRIST[0] + 0.012, WRIST[1] - 0.105, WRIST[2] + 0.062], 0.0105), // thumb
  ];

  const leg: Prim[] = [
    cone(LEG_L, 0.03, HIP, 0.08, KNEE, 0.053),
    cone(LEG_L, 0.03, KNEE, 0.05, ANKLE, 0.034),
    ellipsoid(LEG_L, 0.03, [0.086, 0.37, -0.022], [0.048, 0.1, 0.052]), // calf
    cone(LEG_L, 0.02, ANKLE, 0.034, [0.08, 0.045, -0.03], 0.038), // heel
    ellipsoid(LEG_L, 0.03, [0.087, 0.03, 0.05], [0.044, 0.045, 0.115]), // foot
  ];

  return [
    ...core,
    ...arm,
    ...arm.map((q) => mirrored(q, ARM_R)),
    ...leg,
    ...leg.map((q) => mirrored(q, LEG_R)),
  ];
}

const shellPrims = buildShellPrims();

/** The body field over a list of shapes: negative inside. The floor cuts the soles flat. */
function fieldOver(list: readonly Prim[], x: number, y: number, z: number): number {
  let core = BIG;
  let armL = BIG;
  let armR = BIG;
  let legL = BIG;
  let legR = BIG;
  for (let i = 0; i < list.length; i++) {
    const q = list[i]!;
    const d = primDistance(q, x, y, z);
    switch (q.group) {
      case CORE: core = smin(core, d, q.k); break;
      case ARM_L: armL = smin(armL, d, q.k); break;
      case ARM_R: armR = smin(armR, d, q.k); break;
      case LEG_L: legL = smin(legL, d, q.k); break;
      default: legR = smin(legR, d, q.k);
    }
  }
  let d = smin(core, smin(legL, legR, K_LEGS), K_LEG_CORE);
  d = smin(d, armL, K_ARM_CORE);
  d = smin(d, armR, K_ARM_CORE);
  return d > -y ? d : -y;
}

/**
 * Signed distance (approximate, in metres) from a point to the body's surface; negative inside.
 * The right half is defined as the mirror image of the left, so the body is exactly symmetric.
 */
export function bodyField(x: number, y: number, z: number): number {
  return fieldOver(shellPrims, x < 0 ? -x : x, y, z);
}

// ───────────────────────────────────────────────────────────── surface nets

interface Grid {
  values: Float32Array; // NaN where the field was not needed
  nx: number;
  ny: number;
  nz: number;
  ox: number;
  oy: number;
  oz: number;
  h: number;
}

interface Block {
  i0: number; i1: number; j0: number; j1: number; k0: number; k1: number; // cell ranges, end exclusive
  tag: number;
}

interface NetResult {
  count: number;
  positions: Float32Array; // 3 per vertex; longer than needed
  indices: Uint32Array;
  /** For each vertex, the `tag` of the block that produced it. */
  tags: Int32Array;
}

/**
 * Surface nets: one vertex in every grid cell the surface passes through, placed at the mean
 * of the points where the surface crosses the cell's edges, and one quad for every grid edge
 * that crosses the surface. Only the cells of `blocks` are looked at.
 */
function surfaceNets(grid: Grid, blocks: readonly Block[]): NetResult {
  const { values, nx, ny, h } = grid;
  const sxy = nx * ny;
  const cellVertex = new Int32Array(values.length).fill(-1);
  let capacity = 4096;
  let positions = new Float32Array(capacity * 3);
  let tags = new Int32Array(capacity);
  let cells = new Int32Array(capacity);
  let count = 0;

  for (const b of blocks) {
    for (let k = b.k0; k < b.k1; k++) {
      for (let j = b.j0; j < b.j1; j++) {
        let p = b.i0 + j * nx + k * sxy;
        for (let i = b.i0; i < b.i1; i++, p++) {
          const v0 = values[p]!;
          const v1 = values[p + 1]!;
          const v2 = values[p + nx]!;
          const v3 = values[p + nx + 1]!;
          const v4 = values[p + sxy]!;
          const v5 = values[p + sxy + 1]!;
          const v6 = values[p + sxy + nx]!;
          const v7 = values[p + sxy + nx + 1]!;
          const inside = (v0 < 0 ? 1 : 0) + (v1 < 0 ? 1 : 0) + (v2 < 0 ? 1 : 0) + (v3 < 0 ? 1 : 0) + (v4 < 0 ? 1 : 0) + (v5 < 0 ? 1 : 0) + (v6 < 0 ? 1 : 0) + (v7 < 0 ? 1 : 0);
          if (inside === 0 || inside === 8) continue;
          let sx = 0;
          let sy = 0;
          let sz = 0;
          let n = 0;
          // The four edges along x, then y, then z.
          if (v0 < 0 !== v1 < 0) { sx += v0 / (v0 - v1); n++; }
          if (v2 < 0 !== v3 < 0) { sx += v2 / (v2 - v3); sy += 1; n++; }
          if (v4 < 0 !== v5 < 0) { sx += v4 / (v4 - v5); sz += 1; n++; }
          if (v6 < 0 !== v7 < 0) { sx += v6 / (v6 - v7); sy += 1; sz += 1; n++; }
          if (v0 < 0 !== v2 < 0) { sy += v0 / (v0 - v2); n++; }
          if (v1 < 0 !== v3 < 0) { sy += v1 / (v1 - v3); sx += 1; n++; }
          if (v4 < 0 !== v6 < 0) { sy += v4 / (v4 - v6); sz += 1; n++; }
          if (v5 < 0 !== v7 < 0) { sy += v5 / (v5 - v7); sx += 1; sz += 1; n++; }
          if (v0 < 0 !== v4 < 0) { sz += v0 / (v0 - v4); n++; }
          if (v1 < 0 !== v5 < 0) { sz += v1 / (v1 - v5); sx += 1; n++; }
          if (v2 < 0 !== v6 < 0) { sz += v2 / (v2 - v6); sy += 1; n++; }
          if (v3 < 0 !== v7 < 0) { sz += v3 / (v3 - v7); sx += 1; sy += 1; n++; }
          if (count === capacity) {
            capacity *= 2;
            const np = new Float32Array(capacity * 3);
            np.set(positions);
            positions = np;
            const nt = new Int32Array(capacity);
            nt.set(tags);
            tags = nt;
            const nc = new Int32Array(capacity);
            nc.set(cells);
            cells = nc;
          }
          cellVertex[p] = count;
          positions[count * 3] = grid.ox + (i + sx / n) * h;
          positions[count * 3 + 1] = grid.oy + (j + sy / n) * h;
          positions[count * 3 + 2] = grid.oz + (k + sz / n) * h;
          tags[count] = b.tag;
          cells[count] = p;
          count++;
        }
      }
    }
  }

  const indices = new Uint32Array(count * 6 + 64);
  let at = 0;
  // The quad a, b, c, d faces along the positive axis; `outward` says whether that is out of the body.
  const emit = (a: number, b: number, c: number, d: number, outward: boolean) => {
    if (b < 0 || c < 0 || d < 0 || at + 6 > indices.length) return;
    const short = dist2(positions, a, c) <= dist2(positions, b, d); // split along the shorter diagonal
    if (outward) {
      if (short) { indices[at++] = a; indices[at++] = b; indices[at++] = c; indices[at++] = a; indices[at++] = c; indices[at++] = d; }
      else { indices[at++] = a; indices[at++] = b; indices[at++] = d; indices[at++] = b; indices[at++] = c; indices[at++] = d; }
    } else if (short) { indices[at++] = a; indices[at++] = c; indices[at++] = b; indices[at++] = a; indices[at++] = d; indices[at++] = c; }
    else { indices[at++] = a; indices[at++] = d; indices[at++] = b; indices[at++] = b; indices[at++] = d; indices[at++] = c; }
  };
  for (let v = 0; v < count; v++) {
    const p = cells[v]!;
    const i = p % nx;
    const j = Math.floor(p / nx) % ny;
    const k = Math.floor(p / sxy);
    const inside = values[p]! < 0;
    if (values[p + 1]! < 0 !== inside && j > 0 && k > 0) emit(v, cellVertex[p - nx]!, cellVertex[p - nx - sxy]!, cellVertex[p - sxy]!, inside);
    if (values[p + nx]! < 0 !== inside && k > 0 && i > 0) emit(v, cellVertex[p - sxy]!, cellVertex[p - sxy - 1]!, cellVertex[p - 1]!, inside);
    if (values[p + sxy]! < 0 !== inside && i > 0 && j > 0) emit(v, cellVertex[p - 1]!, cellVertex[p - 1 - nx]!, cellVertex[p - nx]!, inside);
  }
  return { count, positions, indices: indices.slice(0, at), tags };
}

function dist2(p: Float32Array, a: number, b: number): number {
  const dx = p[a * 3]! - p[b * 3]!;
  const dy = p[a * 3 + 1]! - p[b * 3 + 1]!;
  const dz = p[a * 3 + 2]! - p[b * 3 + 2]!;
  return dx * dx + dy * dy + dz * dz;
}

/** A unit normal from the gradient of `field`: four samples on a tetrahedron of half-width `eps`. */
function gradientNormal(out: Float32Array, at: number, field: (x: number, y: number, z: number) => number, x: number, y: number, z: number, eps: number): void {
  const a = field(x + eps, y - eps, z - eps);
  const b = field(x - eps, y - eps, z + eps);
  const c = field(x - eps, y + eps, z - eps);
  const d = field(x + eps, y + eps, z + eps);
  let nx = a - b - c + d;
  let ny = -a - b + c + d;
  let nz = -a + b - c + d;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;
  out[at] = nx;
  out[at + 1] = ny;
  out[at + 2] = nz;
}

// ───────────────────────────────────────────────────────────── the shell

const CELL = 0.0085; // grid spacing in metres: about 32 thousand vertices
const BLOCK = 8; // cells per side of a culling block; each is looked at again in halves
const CULL_MARGIN = 0.07; // shapes further than this from a block cannot move its surface
const MIRRORED = 1 << 24; // added to a block's tag when the block is the mirror image of an evaluated one
const SLACK = 1.5; // the field is only roughly a distance, so "far from the surface" is judged generously

function buildShell(h: number): { mesh: Omit<ShellMesh, "region" | "region2" | "blend"> } {
  // Whole blocks either side of x = 0. Only the left half (+x) is evaluated; the right half
  // is its mirror image, which halves the work and makes the two sides identical.
  const halfCells = Math.ceil(0.43 / h / BLOCK) * BLOCK;
  const nx = halfCells * 2 + 1;
  const ox = -halfCells * h;
  const mid = halfCells;
  const oy = -2.5 * h;
  const ny = Math.ceil((1.79 - oy) / h) + 1;
  const oz = -0.2;
  const nz = Math.ceil(0.43 / h) + 1;
  const values = new Float32Array(nx * ny * nz).fill(NaN);
  const grid: Grid = { values, nx, ny, nz, ox, oy, oz, h };
  const sxy = nx * ny;

  // Two levels of culling. A block of 8 cells keeps only the shapes near it and is dropped
  // when its centre is further from the surface than its corners are from its centre; the
  // same test is then repeated for each half-size block inside it. Only what survives has
  // its grid points evaluated.
  const lists: Prim[][] = [];
  const blocks: Block[] = [];
  const HALF = BLOCK / 2;
  const diagonal = (Math.sqrt(3) / 2) * h * SLACK;
  for (let k0 = 0; k0 < nz - 1; k0 += BLOCK) {
    const k1 = Math.min(k0 + BLOCK, nz - 1);
    for (let j0 = 0; j0 < ny - 1; j0 += BLOCK) {
      const j1 = Math.min(j0 + BLOCK, ny - 1);
      for (let i0 = mid; i0 < nx - 1; i0 += BLOCK) {
        const i1 = Math.min(i0 + BLOCK, nx - 1);
        const bx0 = (i0 - mid) * h - CULL_MARGIN;
        const bx1 = (i1 - mid) * h + CULL_MARGIN;
        const by0 = oy + j0 * h - CULL_MARGIN;
        const by1 = oy + j1 * h + CULL_MARGIN;
        const bz0 = oz + k0 * h - CULL_MARGIN;
        const bz1 = oz + k1 * h + CULL_MARGIN;
        const list: Prim[] = [];
        for (const q of shellPrims) {
          if (q.x1 < bx0 || q.x0 > bx1 || q.y1 < by0 || q.y0 > by1 || q.z1 < bz0 || q.z0 > bz1) continue;
          list.push(q);
        }
        if (list.length === 0) continue;
        const centre = fieldOver(list, (i0 - mid + BLOCK / 2) * h, oy + (j0 + BLOCK / 2) * h, oz + (k0 + BLOCK / 2) * h);
        if (Math.abs(centre) > diagonal * BLOCK) continue;
        let used = false;
        for (let kk = k0; kk < k1; kk += HALF) {
          const kEnd = Math.min(kk + HALF, k1);
          for (let jj = j0; jj < j1; jj += HALF) {
            const jEnd = Math.min(jj + HALF, j1);
            for (let ii = i0; ii < i1; ii += HALF) {
              const iEnd = Math.min(ii + HALF, i1);
              const d = fieldOver(list, (ii - mid + HALF / 2) * h, oy + (jj + HALF / 2) * h, oz + (kk + HALF / 2) * h);
              if (Math.abs(d) > diagonal * HALF) continue;
              for (let k = kk; k <= kEnd; k++) {
                const z = oz + k * h;
                for (let j = jj; j <= jEnd; j++) {
                  const y = oy + j * h;
                  const row = j * nx + k * sxy;
                  for (let i = ii; i <= iEnd; i++) {
                    if (values[row + i] !== values[row + i]) {
                      const v = fieldOver(list, (i - mid) * h, y, z);
                      values[row + i] = v;
                      values[row + 2 * mid - i] = v;
                    }
                  }
                }
              }
              blocks.push({ i0: ii, i1: iEnd, j0: jj, j1: jEnd, k0: kk, k1: kEnd, tag: lists.length });
              blocks.push({ i0: 2 * mid - iEnd, i1: 2 * mid - ii, j0: jj, j1: jEnd, k0: kk, k1: kEnd, tag: lists.length + MIRRORED });
              used = true;
            }
          }
        }
        if (used) lists.push(list);
      }
    }
  }

  const net = surfaceNets(grid, blocks);
  const vertexCount = net.count;
  const positions = net.positions.slice(0, vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  let list: readonly Prim[] = shellPrims;
  const field = (x: number, y: number, z: number) => fieldOver(list, x, y, z);
  for (let v = 0; v < vertexCount; v++) {
    const tag = net.tags[v]!;
    const flip = tag >= MIRRORED;
    list = lists[flip ? tag - MIRRORED : tag]!;
    const x = positions[v * 3]!;
    gradientNormal(normals, v * 3, field, flip ? -x : x, positions[v * 3 + 1]!, positions[v * 3 + 2]!, h * 0.4);
    if (flip) normals[v * 3] = -normals[v * 3]!;
  }
  return {
    mesh: { positions, normals, indices: net.indices, vertexCount, triangleCount: net.indices.length / 3 },
  };
}

// ───────────────────────────────────────────────────────────── region painting

/**
 * A region label: a line segment with a radius. A point belongs to the label whose surface
 * is nearest. A label with a `back` region is split by the plane z = `split`: in front of it
 * the point is `front`, behind it `back` (chest and upper back, shin and calf).
 */
interface Label {
  front: number;
  back: number;
  ax: number; ay: number; az: number;
  bax: number; bay: number; baz: number;
  inv: number; // 1 / length squared, or 0 for a point
  r: number;
  split: number;
  yLo: number; yHi: number; // outside this band the label cannot matter
}

const BLEND_WIDTH = 0.018; // metres over which one region's colour gives way to the next
const LABEL_REACH = 0.12; // a label this far above or below a point is never its region

function buildLabels(): Label[] {
  const out: Label[] = [];
  const add = (front: RegionId, back: RegionId | null, a: Vec3, b: Vec3, r: number, split = 0) => {
    const bax = b[0] - a[0];
    const bay = b[1] - a[1];
    const baz = b[2] - a[2];
    const len2 = bax * bax + bay * bay + baz * baz;
    out.push({
      front: regionIndex[front], back: back ? regionIndex[back] : -1,
      ax: a[0], ay: a[1], az: a[2], bax, bay, baz, inv: len2 > 0 ? 1 / len2 : 0, r, split,
      yLo: Math.min(a[1], b[1]) - r - LABEL_REACH, yHi: Math.max(a[1], b[1]) + r + LABEL_REACH,
    });
  };
  const both = (part: string, back: string | null, a: Vec3, b: Vec3, r: number, split = 0) => {
    add(`left${part}` as RegionId, back ? (`left${back}` as RegionId) : null, a, b, r, split);
    add(`right${part}` as RegionId, back ? (`right${back}` as RegionId) : null, [-a[0], a[1], a[2]], [-b[0], b[1], b[2]], r, split);
  };

  add("head", null, [0, 1.625, 0], [0, 1.67, -0.005], 0.092);
  add("head", null, [0, 1.575, 0.025], [0, 1.6, 0.02], 0.075); // jaw and chin
  add("eyes", null, [-0.034, 1.648, 0.075], [0.034, 1.648, 0.075], 0.03);
  both("Ear", null, [0.078, 1.632, -0.007], [0.078, 1.632, -0.007], 0.036);
  add("neck", null, [0, 1.45, -0.018], [0, 1.515, -0.014], 0.055);

  add("chest", "upperBack", [-0.1, 1.31, 0], [0.1, 1.31, 0], 0.125, -0.012);
  add("chest", "upperBack", [-0.12, 1.4, -0.012], [0.12, 1.4, -0.012], 0.06, -0.016); // the yoke between neck and shoulders
  add("abdomen", "lowerBack", [-0.06, 1.07, 0], [0.06, 1.07, 0], 0.115, -0.01);
  add("abdomen", null, [0, 0.965, 0.045], [0, 0.965, 0.045], 0.075);
  add("lowerBack", null, [0, 0.995, -0.05], [0, 0.995, -0.05], 0.06);

  both("Shoulder", null, [0.186, 1.41, -0.012], [0.186, 1.41, -0.012], 0.068);
  both("UpperArm", null, along(SHOULDER, ELBOW, 0.11), ELBOW, 0.045);
  both("Forearm", null, along(ELBOW, WRIST, 0.05), along(WRIST, ELBOW, 0.05), 0.04);
  both("Wrist", null, WRIST, WRIST, 0.037);
  both("Hand", null, along(WRIST, FINGERTIP, 0.05), FINGERTIP, 0.036);

  both("Hip", null, [0.06, 0.915, -0.03], [0.13, 0.915, -0.01], 0.09);
  both("Thigh", null, [0.094, 0.8, 0], [0.088, 0.6, 0.004], 0.07);
  both("Knee", null, KNEE, KNEE, 0.066);
  both("Shin", "Calf", [0.085, 0.41, -0.004], [0.081, 0.16, -0.012], 0.05, -0.008);
  both("Ankle", null, [0.08, 0.09, -0.014], [0.08, 0.09, -0.014], 0.05);
  both("Foot", null, [0.083, 0.03, 0.005], [0.09, 0.03, 0.13], 0.042);
  return out;
}

const labels = buildLabels();

/** Nearest and second-nearest region of a point. Writes [region, region2, margin] into `out`. */
function labelPoint(out: Float64Array, x: number, y: number, z: number): void {
  let r1 = -1;
  let d1 = Infinity;
  let r2 = -1;
  let d2 = Infinity;
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i]!;
    if (y < l.yLo || y > l.yHi) continue;
    const pax = x - l.ax;
    const pay = y - l.ay;
    const paz = z - l.az;
    let t = (pax * l.bax + pay * l.bay + paz * l.baz) * l.inv;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = pax - l.bax * t;
    const dy = pay - l.bay * t;
    const dz = paz - l.baz * t;
    const d0 = Math.sqrt(dx * dx + dy * dy + dz * dz) - l.r;
    // A split label is two candidates; the one on the far side of the plane is pushed away by its depth.
    const halves = l.back >= 0 ? 2 : 1;
    const side = halves === 2 ? z - l.split : 0;
    for (let half = 0; half < halves; half++) {
      const r = half === 0 ? l.front : l.back;
      const d = half === 0 ? (side < 0 ? d0 - side : d0) : side > 0 ? d0 + side : d0;
      if (r === r1) {
        if (d < d1) d1 = d;
      } else if (d < d1) {
        r2 = r1;
        d2 = d1;
        r1 = r;
        d1 = d;
      } else if (d < d2) {
        r2 = r;
        d2 = d;
      }
    }
  }
  if (r1 < 0) r1 = 0;
  out[0] = r1;
  out[1] = r2 < 0 ? r1 : r2;
  out[2] = r2 < 0 ? 1 : d2 - d1;
}

const labelScratch = new Float64Array(3);

/** The surface region nearest to a point (the point is normally on or near the surface). */
export function regionAt(x: number, y: number, z: number): RegionId {
  labelPoint(labelScratch, x, y, z);
  return regions[labelScratch[0]!]!.id;
}

function paintRegions(positions: Float32Array, vertexCount: number): Pick<ShellMesh, "region" | "region2" | "blend"> {
  const region = new Uint8Array(vertexCount);
  const region2 = new Uint8Array(vertexCount);
  const blend = new Float32Array(vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    labelPoint(labelScratch, positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!);
    region[v] = labelScratch[0]!;
    region2[v] = labelScratch[1]!;
    const t = Math.min(1, Math.max(0, labelScratch[2]! / BLEND_WIDTH));
    blend[v] = 0.5 + 0.5 * t * t * (3 - 2 * t);
  }
  return { region, region2, blend };
}

// ───────────────────────────────────────────────────────────── the inside

const SYSTEM_CARDIO = 1;
const SYSTEM_RESPIRATORY = 2;
const SYSTEM_SKELETAL = 3;
const SYSTEM_SENSORY = 4;

class InternalBuilder {
  positions: number[] = [];
  normals: number[] = [];
  indices: number[] = [];
  system: number[] = [];
  region: number[] = [];
  glow: number[] = [];

  get count(): number {
    return this.system.length;
  }

  vertex(p: Vec3, n: Vec3, system: number, region: number, glow: number): number {
    this.positions.push(p[0], p[1], p[2]);
    this.normals.push(n[0], n[1], n[2]);
    this.system.push(system);
    this.region.push(region);
    this.glow.push(glow);
    return this.system.length - 1;
  }

  /** A closed shape from a field, sampled on its own small grid. */
  solid(field: (x: number, y: number, z: number) => number, min: Vec3, max: Vec3, h: number, system: number, region: number, glow: number): void {
    const nx = Math.ceil((max[0] - min[0]) / h) + 1;
    const ny = Math.ceil((max[1] - min[1]) / h) + 1;
    const nz = Math.ceil((max[2] - min[2]) / h) + 1;
    const values = new Float32Array(nx * ny * nz);
    let p = 0;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) values[p++] = field(min[0] + i * h, min[1] + j * h, min[2] + k * h);
    const net = surfaceNets({ values, nx, ny, nz, ox: min[0], oy: min[1], oz: min[2], h }, [
      { i0: 0, i1: nx - 1, j0: 0, j1: ny - 1, k0: 0, k1: nz - 1, tag: 0 },
    ]);
    const base = this.count;
    const n = new Float32Array(3);
    for (let v = 0; v < net.count; v++) {
      const x = net.positions[v * 3]!;
      const y = net.positions[v * 3 + 1]!;
      const z = net.positions[v * 3 + 2]!;
      gradientNormal(n, 0, field, x, y, z, h * 0.5);
      this.vertex([x, y, z], [n[0]!, n[1]!, n[2]!], system, region, glow);
    }
    for (const i of net.indices) this.indices.push(base + i);
  }

  /** A tube through `path` (smoothed), tapering from `r0` to `r1`. */
  tube(path: Vec3[], r0: number, r1: number, system: number, region: number, glow = 0, sides = 6): void {
    const pts = smoothPath(path, 4);
    const base = this.count;
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[Math.max(0, i - 1)]!;
      const next = pts[Math.min(pts.length - 1, i + 1)]!;
      const t = normalize([next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]]);
      const ref: Vec3 = Math.abs(t[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
      const u = normalize(cross(t, ref));
      const w = cross(t, u);
      const r = r0 + ((r1 - r0) * i) / (pts.length - 1);
      const c = pts[i]!;
      for (let s = 0; s < sides; s++) {
        const a = (s / sides) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const n: Vec3 = [u[0] * ca + w[0] * sa, u[1] * ca + w[1] * sa, u[2] * ca + w[2] * sa];
        this.vertex([c[0] + n[0] * r, c[1] + n[1] * r, c[2] + n[2] * r], n, system, region, glow);
      }
    }
    for (let i = 0; i < pts.length - 1; i++) {
      for (let s = 0; s < sides; s++) {
        const a = base + i * sides + s;
        const b = base + i * sides + ((s + 1) % sides);
        const c = a + sides;
        const d = b + sides;
        this.indices.push(a, b, c, b, d, c);
      }
    }
  }

  /** A small ellipsoid, for joints, eyes and ears. */
  blob(c: Vec3, r: Vec3, system: number, region: number, glow = 0): void {
    const rings = 7;
    const segs = 10;
    const base = this.count;
    for (let i = 0; i <= rings; i++) {
      const phi = (i / rings) * Math.PI;
      for (let s = 0; s < segs; s++) {
        const th = (s / segs) * Math.PI * 2;
        const d: Vec3 = [Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)];
        const n = normalize([d[0] / r[0], d[1] / r[1], d[2] / r[2]]);
        this.vertex([c[0] + d[0] * r[0], c[1] + d[1] * r[1], c[2] + d[2] * r[2]], n, system, region, glow);
      }
    }
    for (let i = 0; i < rings; i++) {
      for (let s = 0; s < segs; s++) {
        const a = base + i * segs + s;
        const b = base + i * segs + ((s + 1) % segs);
        this.indices.push(a, b, a + segs, b, b + segs, a + segs);
      }
    }
  }

  finish(): InternalMesh {
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      indices: new Uint32Array(this.indices),
      system: new Uint8Array(this.system),
      region: new Uint8Array(this.region),
      glow: new Float32Array(this.glow),
      vertexCount: this.count,
    };
  }
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** Catmull-Rom through the control points, `steps` pieces per span. */
function smoothPath(path: Vec3[], steps: number): Vec3[] {
  if (path.length < 3) {
    const out: Vec3[] = [];
    for (let s = 0; s <= steps; s++) out.push(lerp3(path[0]!, path[1]!, s / steps));
    return out;
  }
  const out: Vec3[] = [];
  for (let i = 0; i < path.length - 1; i++) {
    const p0 = path[Math.max(0, i - 1)]!;
    const p1 = path[i]!;
    const p2 = path[i + 1]!;
    const p3 = path[Math.min(path.length - 1, i + 2)]!;
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1]), f(p0[2], p1[2], p2[2], p3[2])]);
    }
  }
  out.push(path[path.length - 1]!);
  return out;
}

const mx = (p: Vec3): Vec3 => [-p[0], p[1], p[2]];

function buildInternals(): InternalMesh {
  const b = new InternalBuilder();
  const heartRegion = regionIndex.heart;
  const lungRegion = regionIndex.lungs;

  // Heart: a rounded body with its point down and to the person's left.
  const heartBody = ellipsoid(0, 0, [0.02, 1.306, 0.036], [0.04, 0.046, 0.034]);
  const heartApex = cone(0, 0, [0.02, 1.3, 0.036], 0.035, [0.05, 1.25, 0.046], 0.015);
  const heart = (x: number, y: number, z: number) => smin(primDistance(heartBody, x, y, z), primDistance(heartApex, x, y, z), 0.02);
  b.solid(heart, [-0.04, 1.215, -0.015], [0.085, 1.37, 0.09], 0.0062, SYSTEM_CARDIO, heartRegion, 1);

  // Main vessels: the aorta down to the pelvis, then one artery along each limb and up the neck.
  const root: Vec3 = [0.006, 1.352, 0.012];
  b.tube([root, [0.004, 1.392, -0.004], [-0.004, 1.37, -0.03], [0, 1.25, -0.036], [0, 1.1, -0.022], [0, 0.992, -0.012]], 0.0085, 0.0065, SYSTEM_CARDIO, NO_REGION);
  for (const side of [1, -1]) {
    const s = (p: Vec3): Vec3 => (side === 1 ? p : mx(p));
    b.tube([[0, 0.992, -0.012], s([0.058, 0.935, 0]), s([0.09, 0.86, 0.02]), s([0.089, 0.68, 0.022]), s([0.086, 0.5, -0.018]), s([0.083, 0.3, -0.02]), s([0.08, 0.1, -0.008])].map((p) => p as Vec3), 0.0062, 0.003, SYSTEM_CARDIO, NO_REGION);
    b.tube([[0.004, 1.392, -0.004], s([0.03, 1.455, -0.006]), s([0.036, 1.54, -0.004]), s([0.04, 1.61, 0.008])], 0.0048, 0.003, SYSTEM_CARDIO, NO_REGION);
    b.tube([[0.004, 1.392, -0.004], s([0.09, 1.418, -0.008]), s([SHOULDER[0] - 0.006, SHOULDER[1] - 0.03, SHOULDER[2]]), s(lerp3(SHOULDER, ELBOW, 0.55)), s(ELBOW), s(lerp3(ELBOW, WRIST, 0.55)), s(WRIST), s(along(WRIST, FINGERTIP, 0.07))], 0.005, 0.0026, SYSTEM_CARDIO, NO_REGION);
  }

  // Lungs: each a small top and a larger base, with room left for the heart.
  for (const side of [1, -1]) {
    const top = ellipsoid(0, 0, [0.066 * side, 1.376, -0.002], [0.036, 0.056, 0.045]);
    const lobe = ellipsoid(0, 0, [0.085 * side, 1.286, -0.002], [0.05, 0.096, 0.062]);
    const lung = (x: number, y: number, z: number) => {
      const d = smin(primDistance(top, x, y, z), primDistance(lobe, x, y, z), 0.045);
      const notch = 0.014 - heart(x, y, z);
      return d > notch ? d : notch;
    };
    const lo: Vec3 = side === 1 ? [0.0, 1.17, -0.08] : [-0.15, 1.17, -0.08];
    const hi: Vec3 = side === 1 ? [0.15, 1.45, 0.075] : [0.0, 1.45, 0.075];
    b.solid(lung, lo, hi, 0.0078, SYSTEM_RESPIRATORY, lungRegion, 0.3);
    b.tube([[0, 1.4, -0.006], [0.03 * side, 1.378, -0.006], [0.056 * side, 1.35, -0.004]], 0.006, 0.0045, SYSTEM_RESPIRATORY, NO_REGION);
  }
  b.tube([[0, 1.565, 0.004], [0, 1.47, -0.002], [0, 1.4, -0.006]], 0.0085, 0.0078, SYSTEM_RESPIRATORY, NO_REGION);

  // Spine, ribs and long bones as a line set, with a bead at each large joint.
  const bone = SYSTEM_SKELETAL;
  b.tube([[0, 1.57, -0.03], [0, 1.46, -0.046], [0, 1.31, -0.062], [0, 1.16, -0.046], [0, 1.03, -0.036], [0, 0.94, -0.052]], 0.0085, 0.0095, bone, NO_REGION);
  b.tube([[-0.118, 0.985, 0.0], [-0.074, 0.932, -0.022], [0, 0.915, -0.034], [0.074, 0.932, -0.022], [0.118, 0.985, 0.0]], 0.0065, 0.0065, bone, NO_REGION);
  for (let i = 0; i < 5; i++) {
    const y = 1.392 - i * 0.046;
    const wide = 0.098 + i * 0.008;
    for (const side of [1, -1]) {
      const rib: Vec3[] = [];
      for (let s = 0; s <= 5; s++) {
        const a = -Math.PI / 2 + (s / 5) * Math.PI * 0.94;
        rib.push([side * (0.012 + wide * Math.cos(a)), y - 0.045 * (s / 5), 0.068 * Math.sin(a) - 0.004]);
      }
      b.tube(rib, 0.0034, 0.003, bone, NO_REGION, 0, 5);
    }
  }
  for (const side of ["left", "right"] as const) {
    const s = (p: Vec3): Vec3 => (side === "left" ? p : mx(p));
    const r = (part: string) => regionIndex[`${side}${part}` as RegionId];
    const toe: Vec3 = [0.09, 0.03, 0.12];
    b.tube([s([0.018, 1.436, 0.03]), s(lerp3([0.018, 1.436, 0.03], SHOULDER, 0.5)), s(SHOULDER)], 0.0045, 0.0045, bone, r("Shoulder"));
    b.tube([s(SHOULDER), s(ELBOW)], 0.0068, 0.0058, bone, r("UpperArm"));
    b.tube([s(ELBOW), s(WRIST)], 0.0056, 0.0044, bone, r("Forearm"));
    b.tube([s(WRIST), s(along(WRIST, FINGERTIP, 0.14))], 0.004, 0.0026, bone, r("Hand"));
    b.tube([s(HIP), s(KNEE)], 0.0086, 0.0072, bone, r("Thigh"));
    b.tube([s(KNEE), s(ANKLE)], 0.007, 0.0054, bone, r("Shin"));
    b.tube([s(ANKLE), s([0.082, 0.04, 0.02]), s(toe)], 0.005, 0.003, bone, r("Foot"));
    const joints: [Vec3, number, string][] = [
      [SHOULDER, 0.014, "Shoulder"],
      [ELBOW, 0.011, "UpperArm"],
      [WRIST, 0.009, "Wrist"],
      [HIP, 0.016, "Hip"],
      [KNEE, 0.015, "Knee"],
      [ANKLE, 0.011, "Ankle"],
    ];
    for (const [at, size, part] of joints) b.blob(s(at), [size, size, size], bone, r(part));

    // Senses: eyes and ears, each with a thread to the middle of the head.
    const eye: Vec3 = s([0.031, 1.648, 0.066]);
    const earAt: Vec3 = s([0.066, 1.632, -0.006]);
    const middle: Vec3 = [0, 1.662, -0.012];
    b.blob(eye, [0.013, 0.0105, 0.012], SYSTEM_SENSORY, regionIndex.eyes, 0);
    b.blob(earAt, [0.0085, 0.017, 0.012], SYSTEM_SENSORY, r("Ear"), 0);
    b.tube([eye, s([0.016, 1.655, 0.02]), middle], 0.0028, 0.0022, SYSTEM_SENSORY, NO_REGION, 0, 5);
    b.tube([earAt, s([0.034, 1.645, -0.008]), middle], 0.0028, 0.0022, SYSTEM_SENSORY, NO_REGION, 0, 5);
  }
  b.blob([0, 1.662, -0.012], [0.03, 0.026, 0.034], SYSTEM_SENSORY, regionIndex.head, 0);
  return b.finish();
}

// ───────────────────────────────────────────────────────────── anchors and the model

function buildAnchors(shell: ShellMesh, internals: InternalMesh): Record<RegionId, RegionAnchor> {
  const n = regions.length;
  const sum = new Float64Array(n * 7); // x, y, z, nx, ny, nz, count
  const addVertex = (r: number, p: Float32Array, nrm: Float32Array, v: number) => {
    const o = r * 7;
    sum[o] += p[v * 3]!;
    sum[o + 1] += p[v * 3 + 1]!;
    sum[o + 2] += p[v * 3 + 2]!;
    sum[o + 3] += nrm[v * 3]!;
    sum[o + 4] += nrm[v * 3 + 1]!;
    sum[o + 5] += nrm[v * 3 + 2]!;
    sum[o + 6] += 1;
  };
  for (let v = 0; v < shell.vertexCount; v++) addVertex(shell.region[v]!, shell.positions, shell.normals, v);
  for (let v = 0; v < internals.vertexCount; v++) {
    const r = internals.region[v]!;
    if (r !== NO_REGION && regions[r]!.internal) addVertex(r, internals.positions, internals.normals, v);
  }
  const out = {} as Record<RegionId, RegionAnchor>;
  const radius = new Float64Array(n);
  const centers: Vec3[] = [];
  for (let r = 0; r < n; r++) {
    const c = sum[r * 7 + 6] || 1;
    centers.push([sum[r * 7]! / c, sum[r * 7 + 1]! / c, sum[r * 7 + 2]! / c]);
  }
  const reach = (r: number, p: Float32Array, v: number) => {
    const c = centers[r]!;
    const d = Math.hypot(p[v * 3]! - c[0], p[v * 3 + 1]! - c[1], p[v * 3 + 2]! - c[2]);
    if (d > radius[r]!) radius[r] = d;
  };
  for (let v = 0; v < shell.vertexCount; v++) reach(shell.region[v]!, shell.positions, v);
  for (let v = 0; v < internals.vertexCount; v++) {
    const r = internals.region[v]!;
    if (r !== NO_REGION && regions[r]!.internal) reach(r, internals.positions, v);
  }
  regions.forEach((info, r) => {
    const c = sum[r * 7 + 6] || 1;
    const normal: Vec3 = info.internal ? [0, 0, 1] : [sum[r * 7 + 3]! / c, sum[r * 7 + 4]! / c, sum[r * 7 + 5]! / c];
    out[info.id] = { center: centers[r]!, normal, radius: radius[r]! };
  });
  return out;
}

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** Builds the whole body. Prefer `getBody()`, which builds once and keeps the result. */
export function buildBody(cell: number = CELL): BodyModel {
  const t0 = now();
  const { mesh } = buildShell(cell);
  const shell: ShellMesh = { ...mesh, ...paintRegions(mesh.positions, mesh.vertexCount) };
  const internals = buildInternals();
  const anchors = buildAnchors(shell, internals);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < shell.vertexCount; v++) {
    for (let a = 0; a < 3; a++) {
      const c = shell.positions[v * 3 + a]!;
      if (c < min[a]!) min[a] = c;
      if (c > max[a]!) max[a] = c;
    }
  }
  return { shell, internals, anchors, bounds: { min, max }, height: max[1], buildMs: now() - t0 };
}

let cached: BodyModel | null = null;

/** The body, built on first use and shared by every Atlas on the page. */
export function getBody(): BodyModel {
  if (!cached) cached = buildBody();
  return cached;
}

/**
 * Finds where a ray meets the body's surface, by stepping along the field. Used for dropping
 * a soreness pin under the pointer. `dir` must be a unit vector.
 */
export function raycastBody(origin: Vec3, dir: Vec3, maxDistance = 20): { point: Vec3; region: RegionId } | null {
  // Skip ahead to the box that holds the body.
  const lo: Vec3 = [-0.45, -0.02, -0.22];
  const hi: Vec3 = [0.45, 1.8, 0.25];
  let t0 = 0;
  let t1 = maxDistance;
  for (let a = 0; a < 3; a++) {
    const d = dir[a]!;
    const o = origin[a]!;
    if (Math.abs(d) < 1e-9) {
      if (o < lo[a]! || o > hi[a]!) return null;
      continue;
    }
    const ta = (lo[a]! - o) / d;
    const tb = (hi[a]! - o) / d;
    t0 = Math.max(t0, Math.min(ta, tb));
    t1 = Math.min(t1, Math.max(ta, tb));
  }
  if (t0 > t1) return null;
  let t = t0;
  for (let step = 0; step < 160 && t <= t1; step++) {
    const x = origin[0] + dir[0] * t;
    const y = origin[1] + dir[1] * t;
    const z = origin[2] + dir[2] * t;
    const d = bodyField(x, y, z);
    if (d < 0.0006) return { point: [x, y, z], region: regionAt(x, y, z) };
    t += d * 0.8;
  }
  return null;
}
