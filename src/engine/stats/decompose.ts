/**
 * Kitagawa (1955) decomposition of a change in an average across groups (PLAN.md 19.7, A72),
 * the symmetric form also used in Oaxaca–Blinder work. With group shares p and group means m in
 * two periods A (before) and B (after):
 *
 *   mean_B − mean_A = Σ_g (p_Bg − p_Ag)·(m_Ag + m_Bg)/2   (mix: a different share of groups)
 *                   + Σ_g (m_Bg − m_Ag)·(p_Ag + p_Bg)/2   (within: change inside each group)
 *
 * exactly, with no residual. A group present in one period only takes its mean from the period
 * it has, so its whole contribution is mix.
 */

export interface GroupStat {
  key: string;
  /** Days in the group. */
  n: number;
  /** Sum of the metric over those days. */
  sum: number;
}

export interface KitagawaPart {
  key: string;
  mix: number;
  within: number;
}

export interface Kitagawa {
  before: number;
  after: number;
  total: number;
  mix: number;
  within: number;
  parts: KitagawaPart[];
}

export function kitagawa(before: GroupStat[], after: GroupStat[]): Kitagawa {
  const keys = [...new Set([...before.map((g) => g.key), ...after.map((g) => g.key)])];
  const nA = before.reduce((s, g) => s + g.n, 0);
  const nB = after.reduce((s, g) => s + g.n, 0);
  const get = (list: GroupStat[], k: string) => list.find((g) => g.key === k);
  const parts: KitagawaPart[] = [];
  let mix = 0;
  let within = 0;
  for (const k of keys) {
    const a = get(before, k);
    const b = get(after, k);
    const pA = a && nA ? a.n / nA : 0;
    const pB = b && nB ? b.n / nB : 0;
    const mA0 = a && a.n ? a.sum / a.n : NaN;
    const mB0 = b && b.n ? b.sum / b.n : NaN;
    const mA = Number.isFinite(mA0) ? mA0 : mB0;
    const mB = Number.isFinite(mB0) ? mB0 : mA0;
    if (!Number.isFinite(mA) || !Number.isFinite(mB)) continue;
    const pm = (pB - pA) * ((mA + mB) / 2);
    const pw = (mB - mA) * ((pA + pB) / 2);
    parts.push({ key: k, mix: pm, within: pw });
    mix += pm;
    within += pw;
  }
  const meanA = nA ? before.reduce((s, g) => s + g.sum, 0) / nA : NaN;
  const meanB = nB ? after.reduce((s, g) => s + g.sum, 0) / nB : NaN;
  return { before: meanA, after: meanB, total: meanB - meanA, mix, within, parts };
}
