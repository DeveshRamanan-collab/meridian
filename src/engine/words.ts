/**
 * How each engine method works, in one plain paragraph: shown on an engine result's receipt
 * (PLAN.md 20.2) and given to Fable with the result. Keep in step with the methods and with
 * NOTES.md N1 to N19.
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
  recording_bias:
    "On the days a value was recorded, it is predicted from the day's other measures (sleep, steps, heart rate, exercise, weekday or weekend) and filled in for the days it was not; the recorded days' average is compared with the estimate for all days, with an interval from resampling whole weeks.",
  value_of_information:
    "Coming weeks are simulated by copying your own past weeks, under each way of recording (as now, or on set days chosen in advance); for each, the precision of the question's estimate is worked out exactly from the day-to-day noise, and the smallest input that would make the interval no wider than the difference that matters is recommended.",
};
