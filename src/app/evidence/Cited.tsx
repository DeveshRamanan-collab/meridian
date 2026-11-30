/**
 * Text from a briefing or an answer, with its citations drawn as small chips.
 *
 * The text carries markers such as `[f:sleep.onset.week.median]` (a fact) and `[r:…]` (a
 * receipt or tool result) right after the number they support (PLAN.md 24.3). Each marker
 * becomes a button that opens the evidence drawer. Everything else is plain text nodes:
 * briefing text is never treated as HTML.
 */
import { MaturityGlyph } from "@/ui/kit";
import { openEvidence } from "../ui";
import { splitCitations, stripCitations, type FactMap } from "./text";

export { splitCitations, stripCitations, type FactMap };

export function Cite(props: { id: string; facts?: FactMap; claim?: string }) {
  const fact = props.id.startsWith("f:") ? props.facts?.get(props.id) : undefined;
  const label = fact ? `${fact.label}: ${fact.value}` : "Show the evidence";
  return (
    <button
      type="button"
      class="cite"
      aria-label={`Evidence. ${label}`}
      data-tip={label}
      onClick={(e) => {
        e.stopPropagation();
        openEvidence(props.id.startsWith("f:") ? { fact: props.id, receipt: fact?.receipt, claim: props.claim } : { receipt: props.id, claim: props.claim });
      }}
    >
      {fact ? <MaturityGlyph kind={fact.kind} size={12} /> : <span class="cite-dot" />}
    </button>
  );
}

export function Cited(props: { text: string; facts?: FactMap; class?: string }) {
  const parts = splitCitations(props.text);
  const claim = stripCitations(props.text);
  return (
    <p class={props.class}>
      {parts.map((p, i) => {
        if ("id" in p) return null; // drawn with the text before it, below
        const next = parts[i + 1];
        if (!next || !("id" in next)) return p.text;
        // Keep the mark on the same line as the last word it follows, and pull the
        // punctuation that comes after it in too, so a line never starts with a mark or a full stop.
        const cut = p.text.lastIndexOf(" ") + 1;
        const after = parts[i + 2];
        const tail = after && "text" in after ? (/^[.,;:!?)]+/.exec(after.text)?.[0] ?? "") : "";
        if (tail && after && "text" in after) after.text = after.text.slice(tail.length);
        return (
          <>
            {p.text.slice(0, cut)}
            <span class="cite-wrap">
              {p.text.slice(cut)}
              <Cite key={i} id={next.id} facts={props.facts} claim={claim} />
              {tail}
            </span>
          </>
        );
      })}
    </p>
  );
}
