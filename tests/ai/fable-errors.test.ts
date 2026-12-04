/**
 * Every error code the platform's `sample` can return is handled on purpose (PLAN.md 30, F2 test 6):
 * the list below is the platform's `SampleErrorCode` (src/platform/contract/sample.d.ts).
 */
import { describe, expect, it } from "vitest";
import { failure } from "@/ai/fable";

const CODES = [
  "invalid_request", "prompt_too_large", "images_unavailable", "tools_unavailable", "image_rejected", "cancelled", "not_granted",
  "session_expired", "sampling_disabled", "not_declared", "rate_limited", "refused", "empty_completion", "invalid_json",
  "upstream_error", "capability_disabled", "capability_removed", "transform_error", "queue_overflow",
] as const;
const UNAVAILABLE = new Set(["not_granted", "sampling_disabled", "not_declared", "capability_disabled", "capability_removed", "tools_unavailable"]);

describe("Claude's sampling errors", () => {
  it("covers the platform's nineteen codes", () => {
    expect(new Set(CODES).size).toBe(19);
  });

  for (const code of CODES) {
    it(`handles ${code}`, () => {
      const f = failure({ code, message: "platform text" });
      expect(f.code).toBe(code);
      if (code === "cancelled") {
        expect(f.error.code).toBe("cancelled");
      } else if (UNAVAILABLE.has(code)) {
        expect(f.error.code).toBe("permission_denied");
        expect(f.error.message).toContain("The version made without Claude is shown instead.");
      } else {
        expect(f.error.code).toBe("internal");
        expect(f.error.message).toMatch(/^Claude could not answer: .+\. The version made without Claude is shown instead\.$/);
        // The platform's own text is kept for the ledger, never shown as the reason.
        expect(f.error.message).not.toContain("platform text");
        expect((f.error.detail as { sample: string }).sample).toBe(code);
      }
    });
  }

  it("gives every code that is shown its own reason", () => {
    const shown = CODES.filter((c) => c !== "cancelled" && !UNAVAILABLE.has(c)).map((c) => failure({ code: c, message: "" }).error.message);
    expect(new Set(shown).size).toBe(shown.length);
  });

  it("reads an unknown code as a connection failure, as the platform asks", () => {
    expect(failure({ code: "something_new", message: "" }).error.message).toBe(failure({ code: "upstream_error", message: "" }).error.message);
  });
});
