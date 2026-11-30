/**
 * Telling a unit change on an element (a workout, an activity summary) from a revision
 * (NOTES.md S28): only unit attributes and the numbers measured in them may change, and each
 * number must be the old one converted.
 */
import { describe, expect, it } from "vitest";
import { convertBetween } from "@/derive/units";
import type { XmlNode } from "@/ingest/model";
import { elementUnitChange, elementUnitIndex } from "@/store/reconcile";

const node = (tag: string, attrs: Record<string, string>, kids: XmlNode[] = []): XmlNode => [tag, Object.entries(attrs), kids];

const ring = (unit: string, energy: string, goal: string, exercise = "30") =>
  node("ActivitySummary", { dateComponents: "2026-01-12", activeEnergyBurned: energy, activeEnergyBurnedGoal: goal, activeEnergyBurnedUnit: unit, appleExerciseTime: exercise });

const workout = (unit: string, sum: string, duration = "30", start = "2026-01-05 18:00:00 +1000") =>
  node("Workout", { workoutActivityType: "HKWorkoutActivityTypeRunning", duration, durationUnit: "min", startDate: start }, [
    node("WorkoutStatistics", { type: "HKQuantityTypeIdentifierActiveEnergyBurned", sum, unit }),
    node("WorkoutStatistics", { type: "HKQuantityTypeIdentifierDistanceWalkingRunning", sum: "5.2", unit: "km" }),
  ]);

describe("element unit changes", () => {
  it("converts between units of one quantity, and not between different quantities", () => {
    expect(convertBetween(4184, "kJ", "kcal")).toBeCloseTo(1000, 9);
    expect(convertBetween(1, "mi", "km")).toBeCloseTo(1.609344, 9);
    expect(convertBetween(212, "degF", "degC")).toBeCloseTo(100, 9);
    expect(convertBetween(1, "kJ", "km")).toBeNaN();
  });

  it("finds a unit change in an activity summary, allowing a goal rounded to a whole number", () => {
    expect(elementUnitChange(ring("kJ", "2191.16", "2092"), ring("kcal", "523.7", "500"))).toEqual([{ from: "kJ", to: "kcal" }]);
  });

  it("calls it a revision when anything else changed too", () => {
    // exercise minutes grew
    expect(elementUnitChange(ring("kJ", "2191.16", "2092"), ring("kcal", "523.7", "500", "45"))).toBeNull();
    // the energy is not the old energy converted
    expect(elementUnitChange(ring("kJ", "2191.16", "2092"), ring("kcal", "540.6", "500"))).toBeNull();
    // a workout's duration changed along with its energy unit
    expect(elementUnitChange(workout("kJ", "1493.99"), workout("kcal", "357.072", "31"))).toBeNull();
  });

  it("finds a unit change inside a workout's statistics, with dates compared by instant", () => {
    expect(elementUnitChange(workout("kJ", "1493.99"), workout("kcal", "357.072", "30", "2026-01-05 19:00:00 +1100"))).toEqual([{ from: "kJ", to: "kcal" }]);
  });

  it("is no unit change when no unit changed, or the units are not of one quantity", () => {
    expect(elementUnitChange(workout("kJ", "1493.99"), workout("kJ", "1500"))).toBeNull();
    expect(elementUnitChange(workout("kJ", "1493.99"), workout("count", "1493.99"))).toBeNull();
  });

  it("indexes every unit an element carries under its type", () => {
    const index = elementUnitIndex([{ node: workout("kcal", "357"), subtype: "HKWorkoutActivityTypeRunning", tag: "Workout" }, { node: ring("kJ", "1", "2"), subtype: "", tag: "ActivitySummary" }]);
    expect([...index].sort()).toEqual(["ActivitySummary\u0000kJ", "HKWorkoutActivityTypeRunning\u0000kcal", "HKWorkoutActivityTypeRunning\u0000km", "HKWorkoutActivityTypeRunning\u0000min"]);
  });
});
