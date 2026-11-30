/**
 * Ask (PLAN.md 10.8): the panel from the right where questions are typed in plain English.
 *
 * The contract for answering (`ai/ask` on MeridianCore) is not agreed yet, so this panel
 * says so plainly instead of pretending. What already works: opening and closing, the lane
 * choice, the example questions, and handing a question to the command palette's search so
 * a metric or destination can still be reached from here.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { Button, Chip, Icon, IconButton, Segmented } from "@/ui/kit";
import { askOpen, paletteOpen } from "../ui";

type Lane = "fable" | "deep" | "offline";

const examples = [
  "Why was I tired on Thursday?",
  "Do late workouts change my sleep?",
  "How does this week compare with my usual week?",
  "Which nights were thinly recorded?",
];

export function Ask() {
  const open = askOpen.value;
  const [lane, setLane] = useState<Lane>("fable");
  const [text, setText] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) {
      lastFocus.current?.focus?.();
      lastFocus.current = null;
      return;
    }
    lastFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const id = setTimeout(() => boxRef.current?.focus(), 30);
    return () => clearTimeout(id);
  }, [open]);

  const submit = (q: string) => {
    const question = q.trim();
    if (!question) return;
    setAsked(question);
    setText("");
  };

  return (
    <aside
      class="ask surface-float"
      data-open={open ? "1" : "0"}
      {...(open ? {} : { inert: true })}
      role="dialog"
      aria-label="Ask a question"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          askOpen.value = false;
        }
      }}
    >
      <header class="ask-head">
        <div>
          <p class="eyebrow">Ask</p>
          <h2 class="t-15 w-600">Questions in plain English</h2>
        </div>
        <IconButton icon="close" label="Close" keys="Esc" onClick={() => (askOpen.value = false)} />
      </header>
      <div class="ask-body">
        <Segmented<Lane>
          label="Who answers"
          size="sm"
          value={lane}
          onChange={setLane}
          options={[
            { value: "fable", label: "Fable", tip: "Claude Fable 5.2 with tools that read your data" },
            { value: "deep", label: "Fable Deep", tip: "Reads your whole history in one pass. Costs more." },
            { value: "offline", label: "Offline", tip: "Answers from the local engine only. Nothing leaves this Mac." },
          ]}
        />
        {asked ? (
          <div class="ask-examples" role="status">
            <p class="t-13 w-500">“{asked}”</p>
            <p class="t-13 c-2 prose">
              Answering questions is not connected in this build yet. Nothing was sent anywhere. You can still jump straight to a metric or a screen by searching for it.
            </p>
            <div>
              <Button
                size="sm"
                icon="search"
                onClick={() => {
                  askOpen.value = false;
                  paletteOpen.value = true;
                }}
              >
                Search instead
              </Button>
            </div>
          </div>
        ) : (
          <div class="ask-examples">
            <p class="t-12 c-3">Try one of these</p>
            {examples.map((q) => (
              <button key={q} type="button" class="ask-example" onClick={() => submit(q)}>
                <Icon name="spark" size={16} />
                <span>{q}</span>
              </button>
            ))}
          </div>
        )}
        <p class="t-12 c-3">
          <Chip icon="shield" dot={false}>
            {lane === "offline" ? "Stays on this Mac" : "Every number is checked by the engine"}
          </Chip>
        </p>
      </div>
      <form
        class="ask-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit(text);
        }}
      >
        <textarea
          ref={boxRef}
          rows={1}
          value={text}
          placeholder="Ask about your sleep, training or heart"
          aria-label="Your question"
          onInput={(e) => {
            const el = e.currentTarget as HTMLTextAreaElement;
            setText(el.value);
            el.style.height = "auto";
            el.style.height = `${Math.min(140, el.scrollHeight)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              submit(text);
            }
          }}
        />
        <Button variant="primary" size="sm" icon="arrowUp" type="submit" aria-label="Ask" data-tip="Ask" data-keys="↩" disabled={text.trim() === ""} />
      </form>
    </aside>
  );
}
