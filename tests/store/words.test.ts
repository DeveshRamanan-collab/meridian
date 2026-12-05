/** Apple's type names as a person reads them, in receipts and the Evidence inventory. */
import { describe, expect, it } from "vitest";
import { typeLabel } from "@/store/words";

describe("type labels", () => {
  it("drops Apple's prefixes, including the bare HKDataType one", () => {
    expect(typeLabel("HKQuantityTypeIdentifierRestingHeartRate")).toBe("resting heart rate");
    expect(typeLabel("HKDataTypeSleepDurationGoal")).toBe("sleep duration goal");
    expect(typeLabel("HKCategoryTypeIdentifierSleepAnalysis")).toBe("sleep");
    expect(typeLabel("HKWorkoutActivityTypeRunning")).toBe("running workout");
  });
});
