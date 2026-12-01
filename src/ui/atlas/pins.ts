/**
 * Where a soreness pin sits when it names a region but no exact point: a point on the skin
 * in the middle of the region, found the way a click finds one. Plain TypeScript, no DOM.
 */
import { getBody, raycastBody, type Vec3 } from "./body";
import type { RegionId } from "./regions";

/** A region is seen from where it faces when its surface has a clear outward side, and from the front otherwise. */
const FACES = 0.35;

const found = new Map<RegionId, Vec3>();

/** A point on the body's surface for a region as a whole. The same point every time. */
export function surfacePointOf(region: RegionId): Vec3 {
  const known = found.get(region);
  if (known) return known;
  const { center, normal } = getBody().anchors[region];
  const length = Math.hypot(normal[0], normal[1], normal[2]);
  // Limbs wrap around, so their average outward direction is near zero: look at them from the front.
  const out: Vec3 = length > FACES ? [normal[0] / length, normal[1] / length, normal[2] / length] : [0, 0, 1];
  const from: Vec3 = [center[0] + out[0], center[1] + out[1], center[2] + out[2]];
  const hit = raycastBody(from, [-out[0], -out[1], -out[2]], 3);
  const point = hit ? hit.point : center;
  found.set(region, point);
  return point;
}
