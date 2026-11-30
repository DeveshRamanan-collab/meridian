/**
 * Claude's part of the Week screen (PLAN.md 8 step 5, A71): asking Claude to write the week,
 * what it is doing while it writes, choosing between its briefing and the computed one, and
 * the way to see exactly what it was given. Nothing is sent until the button is pressed.
 * When Claude cannot be reached from this window the controls are not shown at all.
 */
import type { Briefing } from "@/contracts";
import { formatWeek } from "@/ui/format";
import { Button, Segmented } from "@/ui/kit";
import { comboLabel, useHotkeys } from "../../hotkeys";
import { openLedger } from "../evidence/state";
import { type BriefingChoice, type BriefingPick, type ClaudeOffer, type FableDraft } from "./fable-rules";
import { briefingChoice, fableProblem, stopWriting, writeWithClaude } from "./fable-state";

const CHOICES: { value: BriefingChoice; label: string }[] = [
  { value: "claude", label: "Claude's" },
  { value: "computed", label: "Computed" },
];

export function ClaudeBar(props: { b: Briefing; pick: BriefingPick; offer: ClaudeOffer; draft: FableDraft | null }) {
  const { b, pick, offer, draft } = props;
  const week = b.week;
  const problem = fableProblem.value?.week === week ? fableProblem.value.text : null;
  const write = () => void writeWithClaude(week);

  useHotkeys(() => [{ combo: "mod+g", label: offer.writeLabel, group: "Tools", when: () => offer.canWrite, run: write }], [week, offer.canWrite, offer.writeLabel]);

  const writing = pick.from === "writing" && draft;
  if (!writing && !offer.canWrite && !offer.canChoose && !offer.busyElsewhere && !offer.note && !problem) return null;
  return (
    <div class="week-claude">
      {writing ? (
        <div class="week-claude-row" role="status">
          <span class="week-claude-pulse" aria-hidden="true" />
          <p class="t-13 c-2">{draft.status}</p>
          <Button size="sm" variant="ghost" icon="close" onClick={stopWriting}>
            Stop
          </Button>
        </div>
      ) : (
        <div class="week-claude-row">
          {offer.canChoose ? <Segmented<BriefingChoice> label="Which briefing to read" size="sm" value={pick.from === "claude" ? "claude" : "computed"} onChange={(v) => (briefingChoice.value = v)} options={CHOICES} /> : null}
          {offer.canWrite ? (
            <Button size="sm" variant={offer.canChoose ? "ghost" : "secondary"} icon="spark" keys={comboLabel("mod+g")} onClick={write}>
              {offer.writeLabel}
            </Button>
          ) : null}
          {pick.from === "claude" && pick.shown.ledgerId ? (
            <Button size="sm" variant="ghost" iconRight="arrowRight" onClick={() => openLedger(pick.shown.ledgerId!)}>
              What Claude was given
            </Button>
          ) : null}
          {offer.busyElsewhere ? (
            <>
              <p class="t-12 c-3" role="status">
                Claude is writing the briefing for {formatWeek(offer.busyElsewhere).toLowerCase()}.
              </p>
              <Button size="sm" variant="ghost" icon="close" onClick={stopWriting}>
                Stop
              </Button>
            </>
          ) : null}
        </div>
      )}
      {problem ? (
        <p class="week-claude-problem t-12" role="alert">
          {problem}
        </p>
      ) : null}
      {offer.note ? <p class="t-12 c-3 prose">{offer.note}</p> : null}
    </div>
  );
}
