import { beforeAll, describe, expect, it } from "vitest";
import { BODY_HEIGHT, bodyField, buildBody, NO_REGION, raycastBody, regionAt, type BodyModel } from "@/ui/atlas/body";
import { buildRegionMap } from "@/ui/atlas/map2d";
import { mirrorRegion, regionIndex, regions } from "@/ui/atlas/regions";

let body: BodyModel;

beforeAll(() => {
  buildBody(); // warm the compiler so the timed build below is the steady state
  body = buildBody();
});

describe("the generated body", () => {
  it("builds within the budget and has twenty to forty thousand vertices", () => {
    expect(body.buildMs).toBeLessThan(250);
    expect(body.shell.vertexCount).toBeGreaterThanOrEqual(20_000);
    expect(body.shell.vertexCount).toBeLessThanOrEqual(40_000);
    expect(body.shell.positions.length).toBe(body.shell.vertexCount * 3);
    expect(body.shell.normals.length).toBe(body.shell.vertexCount * 3);
  });

  it("is one closed surface whose triangles face outwards", () => {
    const { positions: p, normals: n, indices, vertexCount, triangleCount } = body.shell;
    // A closed surface without handles has exactly 2V - 4 triangles.
    expect(triangleCount).toBe(2 * vertexCount - 4);
    let inward = 0;
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t]! * 3;
      const b = indices[t + 1]! * 3;
      const c = indices[t + 2]! * 3;
      const ux = p[b]! - p[a]!;
      const uy = p[b + 1]! - p[a + 1]!;
      const uz = p[b + 2]! - p[a + 2]!;
      const vx = p[c]! - p[a]!;
      const vy = p[c + 1]! - p[a + 1]!;
      const vz = p[c + 2]! - p[a + 2]!;
      const dot = (uy * vz - uz * vy) * n[a]! + (uz * vx - ux * vz) * n[a + 1]! + (ux * vy - uy * vx) * n[a + 2]!;
      if (dot <= 0) inward++;
    }
    expect(inward).toBe(0);
  });

  it("stands on the floor, is about 1.75 m tall and holds its arms clear of the torso", () => {
    const { min, max } = body.bounds;
    expect(min[1]).toBeGreaterThan(-0.005);
    expect(min[1]).toBeLessThan(0.01);
    expect(max[1]).toBeGreaterThan(BODY_HEIGHT - 0.03);
    expect(max[1]).toBeLessThan(BODY_HEIGHT + 0.03);
    expect(max[0]).toBeGreaterThan(0.3);
    expect(max[0]).toBeLessThan(0.45);
    expect(max[2] - min[2]).toBeLessThan(0.4);
    // Between the forearm and the hip there is air, so each arm can be picked on its own.
    expect(bodyField(0.23, 0.95, 0)).toBeGreaterThan(0.02);
    expect(bodyField(0, 1.2, 0)).toBeLessThan(0);
    expect(bodyField(0, 0.6, 0)).toBeGreaterThan(0); // and between the legs
  });

  it("gives every surface region vertices and paints the inside regions on the organs", () => {
    const counts = new Array<number>(regions.length).fill(0);
    for (let v = 0; v < body.shell.vertexCount; v++) counts[body.shell.region[v]!]!++;
    for (const r of regions) {
      if (r.internal) expect(counts[regionIndex[r.id]], r.id).toBe(0);
      else expect(counts[regionIndex[r.id]], r.id).toBeGreaterThan(20);
    }
    const inner = new Set(body.internals.region);
    expect(inner.has(regionIndex.heart)).toBe(true);
    expect(inner.has(regionIndex.lungs)).toBe(true);
    expect(inner.has(NO_REGION)).toBe(true);
    expect(new Set(body.internals.system)).toEqual(new Set([1, 2, 3, 4]));
    for (let v = 0; v < body.shell.vertexCount; v++) {
      expect(body.shell.blend[v]).toBeGreaterThanOrEqual(0.5);
      expect(body.shell.blend[v]).toBeLessThanOrEqual(1);
    }
  });

  it("mirrors left and right", () => {
    const { positions: p, region, vertexCount } = body.shell;
    const key = (x: number, y: number, z: number) => `${Math.round(x * 2000)},${Math.round(y * 2000)},${Math.round(z * 2000)}`;
    const cells = new Map<string, number[]>();
    for (let v = 0; v < vertexCount; v++) {
      const k = key(p[v * 3]!, p[v * 3 + 1]!, p[v * 3 + 2]!);
      const list = cells.get(k);
      if (list) list.push(v);
      else cells.set(k, [v]);
    }
    let unmatched = 0;
    let wrongRegion = 0;
    for (let v = 0; v < vertexCount; v += 3) {
      const x = -p[v * 3]!;
      const y = p[v * 3 + 1]!;
      const z = p[v * 3 + 2]!;
      let twin = -1;
      for (let dx = -1; dx <= 1 && twin < 0; dx++) {
        for (let dy = -1; dy <= 1 && twin < 0; dy++) {
          for (let dz = -1; dz <= 1 && twin < 0; dz++) {
            for (const c of cells.get(key(x + dx / 2000, y + dy / 2000, z + dz / 2000)) ?? []) {
              if (Math.hypot(p[c * 3]! - x, p[c * 3 + 1]! - y, p[c * 3 + 2]! - z) < 1e-4) twin = c;
            }
          }
        }
      }
      if (twin < 0) {
        unmatched++;
        continue;
      }
      // Vertices exactly on the midline may fall to either side.
      if (Math.abs(x) > 0.002 && regions[region[twin]!]!.id !== mirrorRegion(regions[region[v]!]!.id)) wrongRegion++;
    }
    expect(unmatched).toBe(0);
    expect(wrongRegion).toBe(0);
  });

  it("tells front from back and left from right", () => {
    expect(regionAt(0, 1.3, 0.11)).toBe("chest");
    expect(regionAt(0, 1.3, -0.11)).toBe("upperBack");
    expect(regionAt(0, 1.07, 0.1)).toBe("abdomen");
    expect(regionAt(0, 1.07, -0.1)).toBe("lowerBack");
    expect(regionAt(0.085, 0.3, 0.05)).toBe("leftShin");
    expect(regionAt(0.085, 0.3, -0.07)).toBe("leftCalf");
    expect(regionAt(-0.085, 0.3, -0.07)).toBe("rightCalf");
    expect(regionAt(0, 1.648, 0.09)).toBe("eyes");
    expect(regionAt(0.09, 1.632, -0.007)).toBe("leftEar");
    expect(regionAt(0, 1.74, 0)).toBe("head");
  });

  it("has an anchor for every region and finds the skin under a ray", () => {
    for (const r of regions) {
      const a = body.anchors[r.id];
      expect(a.radius, r.id).toBeGreaterThan(0.01);
      expect(a.center[1], r.id).toBeGreaterThan(0);
      expect(a.center[1], r.id).toBeLessThan(BODY_HEIGHT);
    }
    expect(body.anchors.leftKnee.center[0]).toBeGreaterThan(0);
    expect(body.anchors.rightKnee.center[0]).toBeCloseTo(-body.anchors.leftKnee.center[0], 3);
    const hit = raycastBody([0, 1.3, 2], [0, 0, -1]);
    expect(hit?.region).toBe("chest");
    expect(Math.abs(bodyField(...hit!.point))).toBeLessThan(0.002);
    expect(raycastBody([0.6, 1.3, 2], [0, 0, -1])).toBeNull();
  });

  it("draws every region on the flat map, front or back", () => {
    const map = buildRegionMap(body);
    const front = new Set(map.front.map((s) => s.region));
    const back = new Set(map.back.map((s) => s.region));
    for (const r of regions) expect(front.has(r.id) || back.has(r.id), r.id).toBe(true);
    expect(front.has("heart") && front.has("lungs") && front.has("chest") && front.has("leftShin")).toBe(true);
    expect(back.has("upperBack") && back.has("lowerBack") && back.has("leftCalf")).toBe(true);
    expect(front.has("upperBack") || back.has("chest") || back.has("eyes")).toBe(false);
    expect(map.outline.front.startsWith("M")).toBe(true);
    for (const s of [...map.front, ...map.back]) expect(s.d).toMatch(/^M[\d. ]+Q.*Z$/);
  });
});
