/**
 * What a destination shows before its screen is built: its purpose and what will be there,
 * taken from PLAN.md 7. It is honest about being unfinished and never shows sample numbers
 * as if they were real.
 */
import { Button, Icon } from "@/ui/kit";
import { destinationById, go, type RouteId } from "../routes";

const contents: Record<RouteId, string[]> = {
  week: ["The weekly briefing in three columns", "The import receipt", "Last week's plan against what happened"],
  body: ["The 3D body with anatomical layers", "Soreness pins and history for each region", "A time scrubber for the whole body"],
  timeline: ["Every metric on one axis, from years down to single samples", "Day replay and event alignment", "Lenses for sleep, heart, movement, body and environment"],
  whatif: ["An editable future week", "Three answers for every edit: arithmetic, history and forecast", "Saved scenarios side by side"],
  experiments: ["A designer for personal experiments", "Balanced schedules and adherence tracking", "Locked outcomes with an audit trail"],
  lab: ["Matched days and look-alike weeks", "Lag explorer and change-point detective", "Pattern search and a relationship map"],
  canvas: ["Nights, workouts, claims and charts on one board", "Synchronised axes", "Notes that stay with the board"],
  evidence: ["What was imported and when", "A coverage map of every metric", "Sources, devices and how duplicates were resolved"],
  log: ["One-tap ratings and symptoms", "Meals, caffeine and notes", "Bouldering and strength sessions"],
  meds: ["Today's doses, logged with one press", "A history of what was taken, skipped or not logged", "Doses from Apple Health, each counted once"],
  prefs: ["Where the vault lives and how it is backed up", "Time zone, units and source priorities", "Appearance and accessibility"],
};

export function Soon(props: { route: RouteId }) {
  const d = destinationById.get(props.route)!;
  return (
    <div class="view-soon">
      <section class="view-soon-card surface-glass lit" aria-labelledby="soon-title">
        <Icon name={d.icon} size={24} />
        <div>
          <p class="eyebrow">Not built yet</p>
          <h2 id="soon-title" class="t-28">
            {d.label}
          </h2>
        </div>
        <p class="t-15 c-2 prose">{d.purpose}</p>
        <ul>
          {contents[props.route].map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        {props.route !== "week" ? (
          <Button icon="week" onClick={() => go("week")}>
            Back to Week
          </Button>
        ) : null}
      </section>
    </div>
  );
}
