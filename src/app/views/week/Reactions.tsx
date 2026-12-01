/**
 * The reaction row under a briefing card. Quiet until used: five words, one of which can be
 * chosen. The latest choice stands, so choosing another replaces it (and ends a snooze).
 *
 *   Wrong         opens a one-line note, sent with the reaction
 *   Tell me more  also asks about the card in the Ask panel
 *   Snooze        leaves the card's metric out of briefings for four weeks
 */
import { useEffect, useState } from "preact/hooks";
import type { BriefingReaction, BriefingReactionKind } from "@/contracts";
import { formatDay } from "@/ui/format";
import { Button, Icon } from "@/ui/kit";
import { askAbout } from "../../ask/state";
import { core, invalidateResources } from "../../core";
import { buildReaction, reactionWords, reactionsFor, type ReactionTarget } from "./reaction-rules";

export function Reactions(props: { target: ReactionTarget; current: BriefingReaction | undefined; subject: string; metricName?: string; class?: string }) {
  const { target, current } = props;
  // What was just pressed shows at once; the saved reaction takes over when the core answers.
  const [pressed, setPressed] = useState<BriefingReactionKind | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState(current?.note ?? "");
  const [noteSaved, setNoteSaved] = useState(false);
  const chosen = pressed ?? current?.reaction ?? null;

  useEffect(() => {
    setPressed(null);
    setProblem(null);
    setNote(current?.note ?? "");
    setNoteSaved(false);
  }, [target.week, target.item, target.origin]);

  const send = async (kind: BriefingReactionKind, withNote?: string): Promise<boolean> => {
    const c = core.peek();
    const r = buildReaction(target, kind, withNote);
    if (!c || !r) return false;
    setPressed(kind);
    setProblem(null);
    try {
      await c.briefing.react(r);
      invalidateResources("reactions:");
      return true;
    } catch (e) {
      setPressed(null);
      setProblem(e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : "The reaction was not saved.");
      return false;
    }
  };

  const choose = (kind: BriefingReactionKind) => {
    if (kind === chosen && kind !== "tell_me_more") return;
    setNoteSaved(false);
    void send(kind, kind === "wrong" ? note : undefined);
    if (kind === "tell_me_more") askAbout(`Tell me more about this change: ${props.subject}`);
  };

  const until = chosen === "snooze" ? (current?.reaction === "snooze" ? current.snooze?.until : buildReaction(target, "snooze")?.snooze?.until) : undefined;
  const status =
    chosen === "useful" || chosen === "already_knew"
      ? "Noted. Later briefings rank changes with this in mind."
      : chosen === "tell_me_more"
        ? "Asked in the Ask panel."
        : chosen === "snooze" && until
          ? `${props.metricName ?? "This metric"} stays out of briefings until ${formatDay(until)}. Choose another reaction to bring it back.`
          : null;

  return (
    <div class={"react" + (props.class ? " " + props.class : "")}>
      <div class="react-row" role="group" aria-label={`Your reaction to: ${props.subject}`}>
        {reactionsFor(target).map((kind) => {
          const w = reactionWords[kind];
          const on = chosen === kind;
          return (
            <button key={kind} type="button" class={"react-btn" + (on ? " is-on" : "")} aria-pressed={on} data-tip={kind === "snooze" && props.metricName ? `Leave ${props.metricName} out of briefings for four weeks` : w.tip} data-reaction={kind} onClick={() => choose(kind)}>
              {on ? <Icon name="check" size={16} /> : null}
              {w.label}
            </button>
          );
        })}
      </div>
      {chosen === "wrong" ? (
        <form
          class="react-note"
          onSubmit={(e) => {
            e.preventDefault();
            void send("wrong", note).then((ok) => setNoteSaved(ok));
          }}
        >
          <label class="t-12 c-3" for={`react-note-${target.item}`}>
            Noted as wrong. What does not match? (optional)
          </label>
          <div class="react-note-row">
            <input
              id={`react-note-${target.item}`}
              class="react-input t-13"
              type="text"
              maxLength={500}
              value={note}
              placeholder="For example: I was travelling, the watch was off"
              onInput={(e) => {
                setNote((e.target as HTMLInputElement).value);
                setNoteSaved(false);
              }}
            />
            <Button size="sm" type="submit" disabled={!note.trim() || noteSaved}>
              {noteSaved ? "Saved" : "Save note"}
            </Button>
          </div>
        </form>
      ) : null}
      <p class="react-status t-12 c-3" role="status">
        {problem ? <span class="react-problem">{problem} Your reaction was not saved.</span> : status}
      </p>
    </div>
  );
}
