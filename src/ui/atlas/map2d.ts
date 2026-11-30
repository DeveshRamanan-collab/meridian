/**
 * The flat body map: front and back outlines of every region, derived from the same body as
 * the 3D view so the two can never disagree.
 *
 * The shell of body.ts is drawn straight on from the front and from the back into a small
 * grid of region ids (a software depth buffer, 2.5 mm a cell). Each region's cells are then
 * traced into closed outlines with marching squares, thinned, and written as smooth SVG
 * paths. The heart and lungs are traced the same way from the inside meshes and laid over
 * the front view. Plain TypeScript, no DOM: it runs under Node for tests.
 *
 * Units of the result are millimetres in a box `MAP_WIDTH` by `MAP_HEIGHT`, y down.
 */
import { NO_REGION, raycastBody, type BodyModel, type Vec3 } from "./body";
import { regionIndex, regions, type RegionId } from "./regions";

export type MapView = "front" | "back";

export interface MapShape {
  region: RegionId;
  /** SVG path data: one or more closed outlines. */
  d: string;
  /** True for the heart and lungs, which are drawn over the chest. */
  organ: boolean;
}

export interface RegionMap {
  front: MapShape[];
  back: MapShape[];
  /** The outline of the whole figure in each view. */
  outline: Record<MapView, string>;
}

export const MAP_WIDTH = 800;
export const MAP_HEIGHT = 1800;
const CELL = 2.5; // millimetres
const TOP = 1768; // the y of the floor line in millimetres from the top of the box, plus the figure's height
const GW = MAP_WIDTH / CELL;
const GH = MAP_HEIGHT / CELL;

/** Body metres to map millimetres. In the back view the figure is seen from behind, so x flips. */
export function bodyToMap(view: MapView, x: number, y: number): [number, number] {
  return [MAP_WIDTH / 2 + (view === "front" ? x : -x) * 1000, TOP - y * 1000];
}

/** Map millimetres to a point on the body's surface (found by a ray straight through the figure), or null. */
export function mapToBody(view: MapView, mx: number, my: number): { point: Vec3; region: RegionId } | null {
  const x = ((mx - MAP_WIDTH / 2) / 1000) * (view === "front" ? 1 : -1);
  const y = (TOP - my) / 1000;
  return raycastBody([x, y, view === "front" ? 2 : -2], [0, 0, view === "front" ? -1 : 1]);
}

/** Which view a point of the body is best seen in. */
export function viewOf(position: readonly [number, number, number]): MapView {
  return position[2] >= -0.012 ? "front" : "back";
}

function rasterise(
  ids: Int16Array,
  positions: Float32Array,
  indices: Uint32Array,
  regionOf: (vertex: number) => number,
  view: MapView,
): void {
  const depth = new Float32Array(GW * GH).fill(-Infinity);
  const sign = view === "front" ? 1 : -1;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]!;
    const b = indices[t + 1]!;
    const c = indices[t + 2]!;
    const ra = regionOf(a);
    const rb = regionOf(b);
    const rc = regionOf(c);
    if (ra < 0 && rb < 0 && rc < 0) continue;
    const ax = (MAP_WIDTH / 2 + sign * positions[a * 3]! * 1000) / CELL;
    const ay = (TOP - positions[a * 3 + 1]! * 1000) / CELL;
    const bx = (MAP_WIDTH / 2 + sign * positions[b * 3]! * 1000) / CELL;
    const by = (TOP - positions[b * 3 + 1]! * 1000) / CELL;
    const cx = (MAP_WIDTH / 2 + sign * positions[c * 3]! * 1000) / CELL;
    const cy = (TOP - positions[c * 3 + 1]! * 1000) / CELL;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;
    const az = sign * positions[a * 3 + 2]!;
    const bz = sign * positions[b * 3 + 2]!;
    const cz = sign * positions[c * 3 + 2]!;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) - 0.5));
    const x1 = Math.min(GW - 1, Math.ceil(Math.max(ax, bx, cx) - 0.5));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy) - 0.5));
    const y1 = Math.min(GH - 1, Math.ceil(Math.max(ay, by, cy) - 0.5));
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const x = px + 0.5;
        const y = py + 0.5;
        const wa = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area;
        const wb = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area;
        const wc = 1 - wa - wb;
        if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue;
        const z = wa * az + wb * bz + wc * cz;
        const at = py * GW + px;
        if (z <= depth[at]!) continue;
        const r = wa >= wb && wa >= wc ? ra : wb >= wc ? rb : rc;
        if (r < 0) continue;
        depth[at] = z;
        ids[at] = r;
      }
    }
  }
}

/** Traces the cells where `inside` holds into closed loops of points (in cells). */
function trace(inside: (x: number, y: number) => boolean, x0: number, y0: number, x1: number, y1: number): number[][] {
  const W = GW + 2;
  const next = new Map<number, number>();
  const h = (cx: number, cy: number) => 2 * ((cy + 1) * W + cx + 1); // the edge between cell centres (cx, cy) and (cx + 1, cy)
  const v = (cx: number, cy: number) => 2 * ((cy + 1) * W + cx + 1) + 1; // between (cx, cy) and (cx, cy + 1)
  for (let cy = y0 - 1; cy <= y1; cy++) {
    for (let cx = x0 - 1; cx <= x1; cx++) {
      const kind = (inside(cx, cy) ? 8 : 0) | (inside(cx + 1, cy) ? 4 : 0) | (inside(cx + 1, cy + 1) ? 2 : 0) | (inside(cx, cy + 1) ? 1 : 0);
      if (kind === 0 || kind === 15) continue;
      const T = h(cx, cy);
      const B = h(cx, cy + 1);
      const L = v(cx, cy);
      const R = v(cx + 1, cy);
      switch (kind) {
        case 1: next.set(L, B); break;
        case 2: next.set(B, R); break;
        case 3: next.set(L, R); break;
        case 4: next.set(R, T); break;
        case 5: next.set(L, B); next.set(R, T); break;
        case 6: next.set(B, T); break;
        case 7: next.set(L, T); break;
        case 8: next.set(T, L); break;
        case 9: next.set(T, B); break;
        case 10: next.set(T, L); next.set(B, R); break;
        case 11: next.set(T, R); break;
        case 12: next.set(R, L); break;
        case 13: next.set(R, B); break;
        default: next.set(B, L);
      }
    }
  }
  const loops: number[][] = [];
  const point = (key: number, out: number[]) => {
    const cell = key >> 1;
    const cx = (cell % W) - 1;
    const cy = Math.floor(cell / W) - 1;
    if (key & 1) out.push(cx + 0.5, cy + 1);
    else out.push(cx + 1, cy + 0.5);
  };
  for (const start of next.keys()) {
    if (!next.has(start)) continue;
    const loop: number[] = [];
    let at = start;
    for (let guard = 0; guard < 200000; guard++) {
      const to = next.get(at);
      if (to === undefined) break;
      next.delete(at);
      point(at, loop);
      at = to;
      if (at === start) break;
    }
    if (loop.length >= 8) loops.push(loop);
  }
  return loops;
}

/** Drops points that lie within `eps` cells of the line between their neighbours (Ramer-Douglas-Peucker on a closed loop). */
function thin(loop: number[], eps: number): number[] {
  const n = loop.length / 2;
  if (n < 6) return loop;
  let far = 0;
  let best = -1;
  for (let i = 1; i < n; i++) {
    const d = (loop[i * 2]! - loop[0]!) ** 2 + (loop[i * 2 + 1]! - loop[1]!) ** 2;
    if (d > best) {
      best = d;
      far = i;
    }
  }
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[far] = 1;
  const stack: [number, number][] = [
    [0, far],
    [far, n],
  ];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const bx = loop[(b % n) * 2]!;
    const by = loop[(b % n) * 2 + 1]!;
    const ax = loop[a * 2]!;
    const ay = loop[a * 2 + 1]!;
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let worst = eps;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((loop[i * 2]! - ax) * (by - ay) - (loop[i * 2 + 1]! - ay) * (bx - ax)) / len;
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at >= 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(loop[i * 2]!, loop[i * 2 + 1]!);
  return out;
}

/** A closed, rounded path through the midpoints of a loop's sides (a quadratic B-spline). */
function pathOf(loop: number[]): string {
  const n = loop.length / 2;
  if (n < 3) return "";
  const f = (v: number) => (v * CELL).toFixed(1);
  const mid = (i: number) => {
    const j = (i + 1) % n;
    return `${f((loop[i * 2]! + loop[j * 2]!) / 2)} ${f((loop[i * 2 + 1]! + loop[j * 2 + 1]!) / 2)}`;
  };
  let d = `M${mid(n - 1)}`;
  for (let i = 0; i < n; i++) d += `Q${f(loop[i * 2]!)} ${f(loop[i * 2 + 1]!)} ${mid(i)}`;
  return d + "Z";
}

function loopArea(loop: number[]): number {
  let a = 0;
  const n = loop.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += loop[i * 2]! * loop[j * 2 + 1]! - loop[j * 2]! * loop[i * 2 + 1]!;
  }
  return Math.abs(a) / 2;
}

/**
 * Smooths the ragged edges the triangles leave between regions: a cell takes the region
 * that five or more of the nine cells around it share. Cells outside the figure stay outside.
 */
function settle(ids: Int16Array, passes: number): void {
  const votes = new Uint8Array(regions.length);
  for (let pass = 0; pass < passes; pass++) {
    const from = ids.slice();
    for (let y = 1; y < GH - 1; y++) {
      for (let x = 1; x < GW - 1; x++) {
        const at = y * GW + x;
        const own = from[at]!;
        if (own < 0) continue;
        votes.fill(0);
        let best = own;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const r = from[at + dy * GW + dx]!;
            if (r >= 0 && ++votes[r] >= 5) best = r;
          }
        }
        ids[at] = best;
      }
    }
  }
}

function shapesOf(ids: Int16Array, organ: boolean): MapShape[] {
  const n = regions.length;
  const box = new Int32Array(n * 4);
  for (let r = 0; r < n; r++) {
    box[r * 4] = GW;
    box[r * 4 + 1] = GH;
    box[r * 4 + 2] = -1;
    box[r * 4 + 3] = -1;
  }
  for (let y = 0; y < GH; y++) {
    for (let x = 0; x < GW; x++) {
      const r = ids[y * GW + x]!;
      if (r < 0) continue;
      if (x < box[r * 4]!) box[r * 4] = x;
      if (y < box[r * 4 + 1]!) box[r * 4 + 1] = y;
      if (x > box[r * 4 + 2]!) box[r * 4 + 2] = x;
      if (y > box[r * 4 + 3]!) box[r * 4 + 3] = y;
    }
  }
  const out: MapShape[] = [];
  for (let r = 0; r < n; r++) {
    if (box[r * 4 + 2]! < 0) continue;
    const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < GW && y < GH && ids[y * GW + x] === r;
    const loops = trace(inside, box[r * 4]!, box[r * 4 + 1]!, box[r * 4 + 2]!, box[r * 4 + 3]!).filter((l) => loopArea(l) >= 10);
    const d = loops.map((l) => pathOf(thin(l, 0.4))).join("");
    if (d) out.push({ region: regions[r]!.id, d, organ });
  }
  return out;
}

function outlineOf(ids: Int16Array): string {
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < GW && y < GH && ids[y * GW + x]! >= 0;
  return trace(inside, 0, 0, GW - 1, GH - 1)
    .filter((l) => loopArea(l) >= 10)
    .map((l) => pathOf(thin(l, 0.4)))
    .join("");
}

/** In each view the regions that only exist on the far side give way to the ones on the near side. */
function nearSide(view: MapView): Int16Array {
  const map = Int16Array.from(regions, (_, i) => i);
  const swap = (from: RegionId, to: RegionId) => {
    map[regionIndex[view === "front" ? from : to]] = regionIndex[view === "front" ? to : from];
  };
  swap("upperBack", "chest");
  swap("lowerBack", "abdomen");
  swap("leftCalf", "leftShin");
  swap("rightCalf", "rightShin");
  if (view === "back") map[regionIndex.eyes] = regionIndex.head;
  return map;
}

export function buildRegionMap(body: BodyModel): RegionMap {
  const { shell, internals } = body;
  const result: RegionMap = { front: [], back: [], outline: { front: "", back: "" } };
  for (const view of ["front", "back"] as const) {
    const remap = nearSide(view);
    const ids = new Int16Array(GW * GH).fill(-1);
    rasterise(ids, shell.positions, shell.indices, (v) => remap[shell.region[v]!]!, view);
    settle(ids, 3);
    result[view] = shapesOf(ids, false);
    result.outline[view] = outlineOf(ids);
  }
  const organs = new Int16Array(GW * GH).fill(-1);
  rasterise(
    organs,
    internals.positions,
    internals.indices,
    (v) => {
      const r = internals.region[v]!;
      return r !== NO_REGION && internals.glow[v]! > 0 && regions[r]!.internal ? r : -1;
    },
    "front",
  );
  result.front.push(...shapesOf(organs, true));
  return result;
}

let cached: RegionMap | null = null;

/** The map of `body`, built once and kept (there is one body per page). */
export function getRegionMap(body: BodyModel): RegionMap {
  if (!cached) cached = buildRegionMap(body);
  return cached;
}
