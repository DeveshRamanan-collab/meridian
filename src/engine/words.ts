/**
 * How each engine method works, in one plain paragraph: shown on an engine result's receipt
 * (PLAN.md 20.2) and given to Fable with the result. Keep in step with the methods and with
 * NOTES.md N1 to N14 and N27 to N33.
 */
import type { EngineMethod } from "../contracts/clients";

export const METHOD_WORDS: Record<EngineMethod, string> = {
  matched_days:
    "Each exposed day is paired with up to three unexposed days of the same kind (weekday or weekend) that were most alike the day before and close in date; the effect is the mean paired difference, with an interval from resampling whole weeks.",
  analogues: "Past days are compared with the chosen day on scaled features; the closest days at least two days earlier are listed with what followed them.",
  lag_scan:
    "Spearman's rank correlation of the driver on one day with the outcome a number of days later, for each lag; p-values allow for day-to-day autocorrelation and are corrected across lags with Benjamini–Hochberg.",
  changepoints:
    "A Bayesian model of the daily values as runs of steady levels: each day gets a probability that a new level starts there, and a change is reported with its most likely start and a 95% interval for it.",
  decompose_change:
    "The change between two windows is split into named parts that add up exactly: for time asleep, falling asleep, waking and time awake in the night; otherwise, the changed mix of day types and the change within each type.",
  within_between: "Slopes of the outcome on the driver within weeks (each day against its week's mean) and between weeks (week means), with intervals from resampling whole weeks.",
  robustness: "The claim is estimated again under every combination of reasonable choices (window, definition, which nights count, outliers, comparison); the verdict counts how many agree in the claim's direction.",
  counterexamples: "Qualifying days whose outcome went against the claim, best-recorded first, and the week whose removal moves the claim most.",
  response_curve: "The driver is cut into bins with equal numbers of days; each point is the bin's mean outcome with an interval, and the curve's shape is chosen by tests.",
  pattern_search: "Every stretch of the same length is compared with the chosen stretch after scaling, allowing small shifts in time; the closest stretches that do not overlap are listed.",
  cohort_count: "Days in the window that pass every filter, counted by weekday.",
  backtest:
    "Each week the forecast is refitted on the days before it and every held-out day is forecast and compared with the weekday median alone; intervals come from the forecast's own earlier errors.",
  baseline: "The median of the daily values in the window and their spread (1.4826 times the median absolute deviation).",
  trend: "The Theil–Sen slope of the daily values, with a Mann–Kendall test that allows for day-to-day autocorrelation.",
  lookalikes: "Nights, days or workouts compared on scaled features; similarity is one minus the distance.",
  relationship_map:
    "The chosen measure is compared with each other measure at lags of 0 to 7 days by a rank correlation that allows for the weekday and for day-to-day carry-over; a link is drawn only when it clears the false-discovery threshold across all the map's comparisons and matched days (high against low, same weekday) show a clear difference in the same direction. A link stays exploratory until the same comparison goes the same way again on the weeks after it was first found.",
  subgroups:
    "The outcome after the exposure is compared with other days within each subgroup of days (for example weekdays and weekend days); the interaction is how much that difference changes between the two subgroups. Subgroups with fewer than 5 days on either side or 3 weeks are marked thin and not compared, intervals come from resampling whole weeks, and tests are corrected for the number of subgroups and splits with Benjamini–Hochberg.",
  overlap:
    "Each day is placed in exactly one combination of the chosen conditions (the ones it met, or none); a day where a condition cannot be judged because a value is missing is listed apart. Each combination shows its days and the outcome's mean, with an interval from resampling whole weeks, and median.",
  competing_explanations:
    "Each candidate's effect on the metric is estimated within weeks (each day against its own week's mean, with the candidates fitted together and weekday or weekend held fixed); its share of the change is that effect times how much the candidate changed between the two windows. The parts, a part for the changed share of weekend days and the unexplained rest add up to the change exactly. Intervals come from resampling whole weeks; each exposure is also checked with matched days.",
  compare_days:
    "The measure is read a set number of days after each day of a group (the night after a day is one day later) and each group is summed up by its mean, median or share above a cut. Intervals and the difference's p-value come from resampling whole weeks (bootstrap-t); a group under 5 days or 3 weeks is thin and not compared. Matched days pair each day of the first group with up to three days of the second on the same weekday, close in date and in the measure the day before.",
  relate:
    "The two measures are compared at lags of 0 to 7 days in both orders by a rank correlation that allows for the weekday and for day-to-day carry-over, all the comparisons corrected together with Benjamini–Hochberg. A comparison is a link when it clears the false-discovery threshold and matched days (high against low, same weekday) differ clearly in the same direction; it stays exploratory until it goes the same way again on the weeks after it was first found.",
};
