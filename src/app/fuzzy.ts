/** Ranking for the command palette. Plain functions, no DOM. */

/**
 * Subsequence match with bonuses for word starts and runs. Returns a score, or -1 when the
 * characters of `query` do not all appear in order.
 */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase().trim();
  if (!q) return 0;
  const t = text.toLowerCase();
  const direct = t.indexOf(q);
  if (direct >= 0) return 1000 - direct * 2 - (t.length - q.length) * 0.1 + (direct === 0 || t[direct - 1] === " " ? 200 : 0);
  let score = 0;
  let ti = 0;
  let run = 0;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi]!;
    if (ch === " ") continue;
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    const wordStart = found === 0 || t[found - 1] === " " || t[found - 1] === ".";
    run = found === ti ? run + 1 : 0;
    score += 10 + (wordStart ? 30 : 0) + run * 8 - Math.min(20, found - ti);
    ti = found + 1;
  }
  return score;
}
