/**
 * The destinations of this version (src/app/routes.ts): which screens the rail, the tab bar,
 * search and the number keys offer, and what an address of a screen that comes later opens.
 */
import { describe, expect, it } from "vitest";
import { destinationById, destinations, go, laterDestinations, route } from "@/app/routes";
import { views } from "@/app/views";

describe("destinations", () => {
  it("offers only screens that are in this version", () => {
    expect(destinations.map((d) => d.id)).toEqual(["week", "body", "timeline", "whatif", "experiments", "evidence", "log", "meds", "prefs"]);
    expect(laterDestinations.map((d) => d.id)).toEqual(["lab", "canvas"]);
    for (const d of laterDestinations) {
      expect(destinationById.has(d.id), d.id).toBe(false);
      // A screen that comes later has no component to draw: nothing half-built can be reached.
      expect(views[d.id], d.id).toBeUndefined();
    }
  });

  it("keeps every key for one screen, with 6 and 7 held for the Lab and the Canvas", () => {
    const keys = [...destinations, ...laterDestinations].flatMap((d) => (d.key ? [d.key] : []));
    expect(new Set(keys).size).toBe(keys.length);
    expect(destinationById.get("evidence")?.key).toBe("8");
    expect(destinationById.get("log")?.key).toBe("9");
    expect(destinationById.get("meds")?.key).toBe("0");
    expect(laterDestinations.map((d) => d.key)).toEqual(["6", "7"]);
    expect(destinations.some((d) => d.key === "6" || d.key === "7")).toBe(false);
  });

  it("does not go to a screen that comes later", () => {
    go("timeline");
    expect(route.value).toBe("timeline");
    go("lab");
    expect(route.value).toBe("timeline");
    go("canvas");
    expect(route.value).toBe("timeline");
    go("week");
    expect(route.value).toBe("week");
  });
});
