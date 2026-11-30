/**
 * Numbers that roll like an odometer (PLAN.md 12.3 and 12.5).
 *
 *   <RollingNumber value="7 h 12 min" />
 *
 * Each digit is a strip of 0 to 9 moved by a transform, so only the digits that change move:
 * 240 ms each, staggered 20 ms from the right. On first reveal the digits roll up from zero
 * over 600 ms. Everything that is not a digit is drawn as it is. Numerals are tabular, so
 * nothing around the number shifts. Screen readers get the plain value once, not the strips.
 * With reduced motion on, base.css turns the transform into a cut.
 */
import { useEffect, useState } from "preact/hooks";
import { onFrame } from "@/ui/motion/frame";

const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

export function RollingNumber(props: { value: string; class?: string; countUp?: boolean }) {
  const [armed, setArmed] = useState(props.countUp === false);
  const [first, setFirst] = useState(true);
  useEffect(() => {
    if (armed) return;
    // Two frames: one to paint the zeros, one to start the roll.
    let frames = 0;
    const stop = onFrame(() => {
      if (++frames < 2) return;
      stop();
      setArmed(true);
    });
    return stop;
  }, [armed]);
  useEffect(() => {
    if (!armed || !first) return;
    const t = setTimeout(() => setFirst(false), 700);
    return () => clearTimeout(t);
  }, [armed, first]);

  const chars = Array.from(props.value);
  const n = chars.length;
  return (
    <span class={"roll" + (first ? " roll-first" : "") + (props.class ? " " + props.class : "")}>
      <span class="visually-hidden">{props.value}</span>
      <span class="roll-row" aria-hidden="true">
        {chars.map((ch, i) => {
          const fromRight = n - 1 - i;
          const d = ch >= "0" && ch <= "9" ? ch.charCodeAt(0) - 48 : -1;
          if (d < 0) {
            return (
              <span key={`c${fromRight}`} class="roll-char">
                {ch === " " ? " " : ch}
              </span>
            );
          }
          return (
            <span key={`d${fromRight}`} class="roll-digit" style={{ "--d": armed ? d : 0, "--i": fromRight }}>
              <span class="roll-strip">
                {DIGITS.map((x) => (
                  <span key={x}>{x}</span>
                ))}
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );
}
