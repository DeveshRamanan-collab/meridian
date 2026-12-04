/**
 * The eleven numbers of a rating, 0 to 10, with the scale's own words at the two ends
 * (PLAN.md 23.1: fixed end words, the same wherever the scale appears). A radio group: the
 * arrow keys move and choose, Home and End jump to the ends, and a number key picks that
 * number, so a digit typed on the row is never read as one of the app's "go to" keys.
 * `large` gives 44 px targets for the quick log (PLAN.md 10.9).
 */
import { RATING_MAX, RATING_STEPS, type Scale } from "./log-rules";

export function RatingRow(props: { scale: Pick<Scale, "label" | "low" | "high">; value: number | null; onChange(value: number): void; large?: boolean; disabled?: boolean }) {
  const { value } = props;
  const onKey = (e: KeyboardEvent) => {
    const at = value ?? -1;
    // The quick log uses Up and Down to change what is rated, so its row answers to Left and Right only.
    const up = e.key === "ArrowRight" || (e.key === "ArrowUp" && !props.large);
    const down = e.key === "ArrowLeft" || (e.key === "ArrowDown" && !props.large);
    const digit = /^[0-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey ? Number(e.key) : null;
    const next = digit !== null ? digit : up ? Math.min(RATING_MAX, at + 1) : down ? Math.max(0, at < 0 ? 0 : at - 1) : e.key === "Home" ? 0 : e.key === "End" ? RATING_MAX : null;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    props.onChange(next);
    const row = e.currentTarget as HTMLElement;
    queueMicrotask(() => row.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
  };
  return (
    <div class={"lg-rating" + (props.large ? " lg-rating-large" : "")}>
      <div class="lg-rating-row" role="radiogroup" aria-label={`${props.scale.label}: 0 is ${props.scale.low}, ${RATING_MAX} is ${props.scale.high}`} onKeyDown={onKey}>
        {RATING_STEPS.map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            class="lg-rating-step num"
            aria-checked={n === value}
            data-below={value !== null && n < value ? "1" : undefined}
            tabIndex={n === value || (value === null && n === 0) ? 0 : -1}
            disabled={props.disabled}
            onClick={() => props.onChange(n)}
          >
            {n}
          </button>
        ))}
      </div>
      <p class="lg-rating-ends t-12 c-3" aria-hidden="true">
        <span>0 · {props.scale.low}</span>
        <span>
          {RATING_MAX} · {props.scale.high}
        </span>
      </p>
    </div>
  );
}
