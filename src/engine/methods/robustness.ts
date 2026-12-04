/**
 * robustness (PLAN.md 19.8, A48): the multiverse. A claim is re-estimated under every
 * combination of reasonable analysis choices:
 *
 *   window       the requested window (default 180 days), the last 90 days, the last 365 days
 *   definition   short nights under 5 h 30, 6 h or 6 h 30 asleep; for alcohol, comparison
 *                nights after any alcohol-free evening, or only after two alcohol-free evenings
 *   nights       well-recorded nights only, or every night
 *   outliers     kept, or outcomes beyond 3 robust spreads of the window median left out
 *   comparison   difference of means, or the difference within weekdays and within weekend days
 *                averaged by exposed days (so a weekday imbalance cannot drive it)
 *
 * Each specification's interval is a week-block bootstrap. A specification agrees when its
 * interval excludes 0 in the claim's own direction (fixed by the claim, not by the data). The
 * verdict is "reversed" when most intervals sit on the other side, "robust" when at least 80%
 * agree, else "fragile".
 *
 * The specification curve is also read by choice (A48, NOTES.md N96): for each choice and each
 * of its options, how many specifications agree. The conclusion flips on a choice when under some
 * of its options at least 80% agree and under others at most 20% do; the choice with the widest
 * gap is named, so a fragile finding says which choice it turns on.
 */
import type { RobustnessResult } from "../../contracts/engine";
import { median } from "../../util/num";
import { createRng, hash32 } from "../../util/random";
import { checkParams, isWeekend, oneOf, rd, stableJson, type EngineData } from "../data";
import { duration, num } from "../format";
import { weekBlockBootstrap } from "../stats/bootstrap";
import { robustSummary } from "../stats/robust";
import type { MethodDef } from "./common";
import { claimDays, claimDef, CLAIMS, type ClaimDay } from "./exposure";

export const ROBUST_SHARE = 0.8;
/** Under an option where at most this share agrees, the claim fails. */
export const FAIL_SHARE = 0.2;
const B = 200;

type Spec = RobustnessResult["specifications"][number];

/** Agreement by choice and option, in the order the options first appear. */
export function byChoice(specs: Spec[]): RobustnessResult["byChoice"] {
  const out: RobustnessResult["byChoice"] = [];
  for (const s of specs) {
    for (const [choice, option] of Object.entries(s.choices)) {
      let c = out.find((x) => x.choice === choice);
      if (!c) out.push((c = { choice, options: [] }));
      let o = c.options.find((x) => x.option === option);
      if (!o) c.options.push((o = { option, agree: 0, of: 0 }));
      o.of++;
      if (s.agrees) o.agree++;
    }
  }
  return out.filter((c) => c.options.length > 1);
}

/** The choice the conclusion turns on: some options hold (≥ 80% agree), others fail (≤ 20%); the widest gap wins. */
export function flipOf(choices: RobustnessResult["byChoice"]): RobustnessResult["flip"] {
  let best: { flip: NonNullable<RobustnessResult["flip"]>; gap: number } | null = null;
  for (const c of choices) {
    const share = (o: { agree: number; of: number }) => (o.of ? o.agree / o.of : 0);
    const holds = c.options.filter((o) => share(o) >= ROBUST_SHARE);
    const fails = c.options.filter((o) => share(o) <= FAIL_SHARE);
    if (!holds.length || !fails.length) continue;
    const gap = Math.min(...holds.map(share)) - Math.max(...fails.map(share));
    if (!best || gap > best.gap) best = { flip: { choice: c.choice, holds: holds.map((o) => o.option), fails: fails.map((o) => o.option) }, gap };
  }
  return best?.flip ?? null;
}

/** The flip in one sentence: “kept” gives 36 of 36 specifications in agreement, “beyond 3 spreads left out” gives 0 of 36. */
export function flipWords(choices: RobustnessResult["byChoice"], flip: NonNullable<RobustnessResult["flip"]>): string {
  const c = choices.find((x) => x.choice === flip.choice)!;
  const parts = [...flip.holds, ...flip.fails].map((o, i) => {
    const x = c.options.find((y) => y.option === o)!;
    return `“${o}” gives ${x.agree} of ${x.of}${i === 0 ? " specifications in agreement" : ""}`;
  });
  return `It flips on one choice, ${flip.choice}: ${parts.join(", ")}.`;
}

function diffOfMeans(rows: ClaimDay[], items: number[]): number {
  let se = 0;
  let ne = 0;
  let su = 0;
  let nu = 0;
  for (const i of items) {
    const r = rows[i];
    if (r.exposed) {
      se += r.y;
      ne++;
    } else {
      su += r.y;
      nu++;
    }
  }
  return ne && nu ? se / ne - su / nu : NaN;
}

function stratified(rows: ClaimDay[], items: number[]): number {
  const acc = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]; // per stratum: sum exposed, n exposed, sum other, n other
  for (const i of items) {
    const r = rows[i];
    const s = acc[isWeekend(r.day) ? 1 : 0];
    if (r.exposed) {
      s[0] += r.y;
      s[1]++;
    } else {
      s[2] += r.y;
      s[3]++;
    }
  }
  let num = 0;
  let w = 0;
  for (const s of acc) {
    if (!s[1] || !s[3]) continue;
    num += s[1] * (s[0] / s[1] - s[2] / s[3]);
    w += s[1];
  }
  return w ? num / w : NaN;
}

export const robustness: MethodDef<RobustnessResult> = {
  version: "robustness-multiverse@2",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("robustness", raw, ["claim", "from", "to"]);
    step("Reading the day table");
    const claim = claimDef(oneOf(p, "claim", CLAIMS, "short_sleep_fog"));
    const [a0, b] = d.window(p);
    const windows: { label: string; a: number }[] = [];
    for (const w of [{ label: `${b - a0 + 1} days`, a: a0 }, { label: "90 days", a: Math.max(d.firstDay, b - 89) }, { label: "365 days", a: Math.max(d.firstDay, b - 364) }]) {
      if (!windows.some((x) => x.a === w.a)) windows.push(w);
    }
    const definitions: { label: string; shortMin?: number; washout?: boolean }[] =
      claim.exposure === "short_sleep"
        ? [330, 360, 390].map((m) => ({ label: `under ${duration(m)} asleep`, shortMin: m }))
        : [
            { label: "after any alcohol-free evening", washout: false },
            { label: "after two alcohol-free evenings", washout: true },
          ];
    const nightRules = [
      { label: "well-recorded nights only", well: true },
      { label: "every night", well: false },
    ];
    const outlierRules = [
      { label: "kept", trim: false },
      { label: "beyond 3 spreads left out", trim: true },
    ];
    const comparisons = [
      { label: "difference of means", f: diffOfMeans },
      { label: "within weekdays and weekend days", f: stratified },
    ];
    const rng = createRng(hash32(`robustness|${stableJson(p)}|${claim.name}|${a0}|${b}`));
    step("Re-running the claim under each specification");
    const specs: RobustnessResult["specifications"] = [];
    let reversedCount = 0;
    for (const w of windows) {
      for (const def of definitions) {
        for (const nr of nightRules) {
          const base = claimDays(d, claim, w.a, b, { shortMin: def.shortMin, washout: def.washout, wellRecorded: nr.well });
          for (const orule of outlierRules) {
            let rows = base;
            if (orule.trim) {
              const s = robustSummary(base.map((r) => r.y));
              rows = s.spread > 0 ? base.filter((r) => Math.abs(r.y - s.median) <= 3 * s.spread) : base;
            }
            const ne = rows.filter((r) => r.exposed).length;
            if (ne < 3 || rows.length - ne < 3) continue;
            for (const cmp of comparisons) {
              const choices: Record<string, string> = {
                window: w.label,
                [claim.exposure === "short_sleep" ? "short night" : "comparison nights"]: def.label,
                nights: nr.label,
                outliers: orule.label,
                comparison: cmp.label,
              };
              const boot = weekBlockBootstrap(
                rows.map((r) => r.day),
                (items) => cmp.f(rows, items),
                rng.fork(stableJson(choices)),
                { B },
              );
              if (!Number.isFinite(boot.estimate)) continue;
              const low = Number.isFinite(boot.low) ? boot.low : boot.estimate;
              const high = Number.isFinite(boot.high) ? boot.high : boot.estimate;
              const agrees = claim.direction > 0 ? low > 0 : high < 0;
              if (claim.direction > 0 ? high < 0 : low > 0) reversedCount++;
              specs.push({ choices, estimate: rd(boot.estimate, 3), low: rd(low, 3), high: rd(high, 3), agrees, n: rows.length });
            }
          }
        }
      }
    }
    step("Counting agreement");
    const agree = specs.filter((s) => s.agrees).length;
    const agreeShare = specs.length ? agree / specs.length : 0;
    const verdict: RobustnessResult["verdict"] = specs.length && reversedCount > specs.length / 2 ? "reversed" : specs.length && agreeShare >= ROBUST_SHARE ? "robust" : "fragile";
    const choices = byChoice(specs);
    const flip = verdict === "robust" ? null : flipOf(choices);
    const result: RobustnessResult = { claim: claim.name, specifications: specs, agreeShare: rd(agreeShare, 3), verdict, byChoice: choices, flip };
    const mid = specs.length ? median(specs.map((s) => s.estimate)) : NaN;
    let summary = specs.length
      ? `The claim that ${claim.words} held in ${agree} of ${specs.length} reasonable specifications (median difference ${num(mid, 2)}), so it is ${verdict}.`
      : `Too few qualifying days to test the claim that ${claim.words} under any specification, so it cannot be called robust.`;
    if (flip) summary += ` ${flipWords(choices, flip)}`;
    return { result, summary, days: specs.length ? Math.max(...specs.map((s) => s.n)) : 0 };
  },
};
