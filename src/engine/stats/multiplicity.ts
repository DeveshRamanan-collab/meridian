/**
 * False-discovery control (PLAN.md 19.8). Benjamini–Hochberg adjusted p-values ("q-values")
 * for one family of tests: q_(i) = min over j ≥ i of p_(j)·m / j, capped at 1. A test is a
 * discovery at level α when q ≤ α. NaN p-values are treated as 1 and still count toward m.
 */
export function benjaminiHochberg(ps: ArrayLike<number>): Float64Array {
  const m = ps.length;
  const q = new Float64Array(m);
  if (m === 0) return q;
  const p = Float64Array.from(ps, (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1));
  const order = Array.from({ length: m }, (_, i) => i).sort((a, b) => p[a] - p[b] || a - b);
  let running = 1;
  for (let k = m - 1; k >= 0; k--) {
    const i = order[k];
    running = Math.min(running, (p[i] * m) / (k + 1));
    q[i] = running;
  }
  return q;
}
