/**
 * k-medoids clustering on a precomputed distance matrix (PLAN.md 19.11): PAM (Kaufman and
 * Rousseeuw 1990), its BUILD start followed by SWAP steps that each make the single best exchange
 * of a medoid for a non-medoid, until none lowers the total distance. Each SWAP step evaluates
 * every exchange in O(n²) rather than O(k·n²) by the FastPAM1 rearrangement (Schubert and
 * Rousseeuw 2019), which picks the same exchange as PAM. The silhouette (Rousseeuw 1987) scores a
 * partition: for each point, (b − a) / max(a, b), with a its mean distance to its own cluster and
 * b the smallest mean distance to another cluster.
 *
 * Distances are a full symmetric n × n matrix in a Float64Array (row-major), finite and ≥ 0.
 * Ties go to the lowest index, so the result never depends on anything but the matrix.
 */

export interface PamResult {
  /** Point index of each medoid. */
  medoids: number[];
  /** For each point, the position in `medoids` of its nearest medoid. */
  assign: Int32Array;
  /** Distance of each point to its nearest medoid. */
  dist: Float64Array;
  /** Sum of `dist`. */
  cost: number;
  /** SWAP steps taken. */
  swaps: number;
}

const EPS = 1e-10;

export function pam(D: ArrayLike<number>, n: number, k: number, maxSwaps = 200): PamResult {
  if (!(k >= 1 && k <= n)) throw new Error(`pam: k must be from 1 to n (${n}), got ${k}`);
  const medoids: number[] = [];
  const isMed = new Uint8Array(n);
  const dn = new Float64Array(n).fill(Infinity);
  const add = (m: number) => {
    medoids.push(m);
    isMed[m] = 1;
    const r = m * n;
    for (let i = 0; i < n; i++) if (D[r + i] < dn[i]) dn[i] = D[r + i];
  };
  // BUILD: the most central point, then each time the point that lowers the total most
  let first = 0;
  let firstSum = Infinity;
  for (let j = 0; j < n; j++) {
    let s = 0;
    const r = j * n;
    for (let i = 0; i < n; i++) s += D[r + i];
    if (s < firstSum - EPS) {
      firstSum = s;
      first = j;
    }
  }
  add(first);
  while (medoids.length < k) {
    let best = -1;
    let gain = -Infinity;
    for (let c = 0; c < n; c++) {
      if (isMed[c]) continue;
      let g = 0;
      const r = c * n;
      for (let i = 0; i < n; i++) {
        const v = dn[i] - D[r + i];
        if (v > 0) g += v;
      }
      if (g > gain + EPS) {
        gain = g;
        best = c;
      }
    }
    add(best);
  }

  const near = new Int32Array(n);
  const dNear = new Float64Array(n);
  const dSec = new Float64Array(n);
  const nearest = () => {
    for (let i = 0; i < n; i++) {
      let b = 0;
      let d1 = Infinity;
      let d2 = Infinity;
      for (let j = 0; j < medoids.length; j++) {
        const v = D[medoids[j] * n + i];
        if (v < d1) {
          d2 = d1;
          d1 = v;
          b = j;
        } else if (v < d2) d2 = v;
      }
      near[i] = b;
      dNear[i] = d1;
      dSec[i] = d2;
    }
  };
  nearest();

  // SWAP: removing medoid i and adding c changes point o's distance by
  //   min(d(o,c), second(o)) − nearest(o)   when o's nearest medoid is i, and
  //   min(0, d(o,c) − nearest(o))           otherwise;
  // the second term is shared by every i, so one pass over the points prices all k exchanges.
  const delta = new Float64Array(k);
  let swaps = 0;
  for (; swaps < maxSwaps; swaps++) {
    let bestDelta = -EPS;
    let bi = -1;
    let bc = -1;
    for (let c = 0; c < n; c++) {
      if (isMed[c]) continue;
      delta.fill(0);
      let shared = 0;
      const r = c * n;
      for (let o = 0; o < n; o++) {
        const doc = D[r + o];
        const d1 = dNear[o];
        const common = doc < d1 ? doc - d1 : 0;
        shared += common;
        delta[near[o]] += Math.min(doc, dSec[o]) - d1 - common;
      }
      for (let i = 0; i < k; i++) {
        const v = shared + delta[i];
        if (v < bestDelta) {
          bestDelta = v;
          bi = i;
          bc = c;
        }
      }
    }
    if (bi < 0) break;
    isMed[medoids[bi]] = 0;
    medoids[bi] = bc;
    isMed[bc] = 1;
    nearest();
  }
  let cost = 0;
  for (let i = 0; i < n; i++) cost += dNear[i];
  return { medoids, assign: near, dist: dNear, cost, swaps };
}

export interface Silhouette {
  /** Each point's silhouette width, from −1 to 1 (0 for a point alone in its cluster). */
  widths: Float64Array;
  /** Mean width over all points. */
  mean: number;
  /** Mean width of each cluster's points (NaN for an empty cluster). */
  byCluster: Float64Array;
  /** For each point, the other cluster with the smallest mean distance (−1 when there is none). */
  neighbour: Int32Array;
}

export function silhouette(D: ArrayLike<number>, n: number, assign: ArrayLike<number>, k: number): Silhouette {
  const size = new Float64Array(k);
  for (let i = 0; i < n; i++) size[assign[i]]++;
  const sums = new Float64Array(n * k);
  for (let i = 0; i < n; i++) {
    const r = i * n;
    const s = i * k;
    for (let j = 0; j < n; j++) if (j !== i) sums[s + assign[j]] += D[r + j];
  }
  const widths = new Float64Array(n);
  const neighbour = new Int32Array(n).fill(-1);
  const byCluster = new Float64Array(k);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const own = assign[i];
    let b = Infinity;
    for (let c = 0; c < k; c++) {
      if (c === own || size[c] === 0) continue;
      const v = sums[i * k + c] / size[c];
      if (v < b) {
        b = v;
        neighbour[i] = c;
      }
    }
    let w = 0;
    if (size[own] > 1 && Number.isFinite(b)) {
      const a = sums[i * k + own] / (size[own] - 1);
      const m = Math.max(a, b);
      w = m > 0 ? (b - a) / m : 0;
    }
    widths[i] = w;
    byCluster[own] += w;
    total += w;
  }
  for (let c = 0; c < k; c++) byCluster[c] = size[c] > 0 ? byCluster[c] / size[c] : NaN;
  return { widths, mean: n ? total / n : NaN, byCluster, neighbour };
}

/** The point of `members` with the smallest total distance to the others (lowest index on a tie). */
export function medoidOf(D: ArrayLike<number>, n: number, members: number[]): number {
  let best = members[0] ?? -1;
  let bestSum = Infinity;
  for (const i of members) {
    let s = 0;
    const r = i * n;
    for (const j of members) s += D[r + j];
    if (s < bestSum - EPS) {
      bestSum = s;
      best = i;
    }
  }
  return best;
}

/** |A ∩ B| / |A ∪ B| of two sets of indices (0 when both are empty). */
export function jaccard(a: Set<number>, b: Set<number>): number {
  if (!a.size && !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Cliff's delta, P(X > Y) − P(X < Y), from the ranks of the two samples pooled (ties count half):
 * a unit-free effect size from −1 to 1. NaN when either sample is empty.
 */
export function cliffsDelta(xs: ArrayLike<number>, ys: ArrayLike<number>): number {
  const nx = xs.length;
  const ny = ys.length;
  if (!nx || !ny) return NaN;
  const all: { v: number; g: 0 | 1 }[] = [];
  for (let i = 0; i < nx; i++) all.push({ v: xs[i], g: 0 });
  for (let i = 0; i < ny; i++) all.push({ v: ys[i], g: 1 });
  all.sort((p, q) => p.v - q.v);
  let rankSumX = 0;
  let i = 0;
  while (i < all.length) {
    let j = i;
    while (j + 1 < all.length && all[j + 1].v === all[i].v) j++;
    const r = (i + j) / 2 + 1;
    for (let t = i; t <= j; t++) if (all[t].g === 0) rankSumX += r;
    i = j + 1;
  }
  const u = rankSumX - (nx * (nx + 1)) / 2; // pairs with x > y, ties counted half
  return (2 * u) / (nx * ny) - 1;
}
