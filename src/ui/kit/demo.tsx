/**
 * Component kit reference page. Preview name: "kit".
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { Maturity } from "@/contracts";
import { DemoSection, mountDemo } from "@/ui/demo/mount";
import {
  Button,
  Chip,
  Delta,
  Drawer,
  EmptyState,
  Field,
  Icon,
  IconButton,
  Keys,
  Mark,
  MaturityBadge,
  Panel,
  RollingNumber,
  Segmented,
  Skeleton,
  Switch,
  drawAppIcon,
  iconNames,
  installAura,
  installTooltips,
} from "./index";
import "./demo-kit.css";

const kinds: Maturity[] = ["recorded_event", "device_estimate", "exact_arithmetic", "calculated", "association", "experiment_result", "forecast"];

function AppIcon() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    const c = drawAppIcon(256);
    c.style.width = "96px";
    c.style.height = "96px";
    host.replaceChildren(c);
  }, []);
  return <div ref={ref} class="kit-appicon" />;
}

function Numbers() {
  const values = ["7 h 12 min", "6 h 48 min", "52", "1,146,952", "12:52 am", "+3 h 00 min"];
  const [i, setI] = useState(0);
  return (
    <div class="kit-row kit-numbers">
      <div>
        <p class="eyebrow">Hero</p>
        <p class="t-44 w-600">
          <RollingNumber value={values[i % values.length]!} />
        </p>
      </div>
      <div>
        <p class="eyebrow">Readout</p>
        <p class="t-20 w-600">
          <RollingNumber value={String(52 + ((i * 7) % 23))} /> <span class="c-3 t-13">bpm</span>
        </p>
      </div>
      <Button onClick={() => setI(i + 1)} id="kit-roll">
        Change the numbers
      </Button>
    </div>
  );
}

function Kit() {
  const [seg, setSeg] = useState<"clock" | "wake" | "workout">("clock");
  const [on, setOn] = useState(true);
  const [picked, setPicked] = useState<string[]>(["heart", "sleep"]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const a = installAura();
    const t = installTooltips();
    (window as unknown as { demo: unknown }).demo = { drawer: (v: boolean) => setOpen(v) };
    return () => {
      a();
      t();
    };
  }, []);
  const toggle = (k: string) => setPicked(picked.includes(k) ? picked.filter((x) => x !== k) : [...picked, k]);
  return (
    <>
      <DemoSection title="Buttons" note="One primary per screen: a bright fill that leans towards the pointer. Press scales to 0.97 and overshoots on release.">
        <div class="kit-row">
          <Button variant="primary" icon="import" keys="⌘I">
            Import export
          </Button>
          <Button icon="history">Time machine</Button>
          <Button variant="ghost" iconRight="chevronRight">
            Open in Timeline
          </Button>
          <Button variant="danger">Discard staged import</Button>
          <Button disabled>Disabled</Button>
        </div>
        <div class="kit-row">
          <Button size="lg" variant="primary">
            Publish snapshot
          </Button>
          <Button size="lg">Keep previous</Button>
          <Button size="sm">Compare</Button>
          <Button size="sm" variant="ghost" icon="table">
            View as table
          </Button>
          <IconButton icon="search" label="Search everything" keys="⌘ K" />
          <IconButton icon="ask" label="Ask" keys="/" variant="secondary" />
          <IconButton icon="pin" label="Pin to Canvas" size="sm" />
        </div>
      </DemoSection>

      <DemoSection title="Chips, keys and switches" note="A chip takes its family colour as a dot, never as its text.">
        <div class="kit-row">
          {(["heart", "sleep", "move", "recover", "body", "breath", "mind", "env"] as const).map((k) => (
            <Chip key={k} tone={k} selected={picked.includes(k)} onClick={() => toggle(k)}>
              {{ heart: "Heart", sleep: "Sleep", move: "Activity", recover: "Recovery", body: "Body", breath: "Breathing", mind: "Ratings", env: "Environment" }[k]}
            </Chip>
          ))}
        </div>
        <div class="kit-row">
          <Chip>Week 48</Chip>
          <Chip icon="filter" onRemove={() => {}}>
            Workout ended after 8 pm
          </Chip>
          <Chip tone="plan" icon="calendar">
            Planned
          </Chip>
          <Keys>⌘ K</Keys>
          <Keys>⇧ ←</Keys>
          <Keys>?</Keys>
          <Segmented
            label="Time axis"
            value={seg}
            onChange={setSeg}
            options={[
              { value: "clock", label: "Clock time" },
              { value: "wake", label: "Since waking" },
              { value: "workout", label: "Since workout" },
            ]}
          />
          <label class="kit-switch">
            <Switch checked={on} onChange={setOn} label="Full-data mode" tone="recover" />
            <span class="t-13">Full-data mode</span>
          </label>
        </div>
      </DemoSection>

      <DemoSection title="Evidence maturity" note="Seven kinds, each with its own glyph and words, so the difference survives colour blindness and print.">
        <div class="kit-row">
          {kinds.map((k) => (
            <MaturityBadge key={k} kind={k} />
          ))}
        </div>
        <div class="kit-row">
          <Delta direction="up" meaning="watch">
            38 min later
          </Delta>
          <Delta direction="down" meaning="good">
            2 bpm
          </Delta>
          <Delta direction="flat">no change</Delta>
        </div>
      </DemoSection>

      <DemoSection title="Rolling numbers" note="Only the digits that change move: 240 ms each, staggered 20 ms from the right. First reveal counts up from zero.">
        <Numbers />
      </DemoSection>

      <DemoSection title="Panels and the cursor aura" note="Move the pointer: a soft light follows it and lights the nearest panel edges." wide>
        <div class="kit-panels">
          <Panel eyebrow="Changed" title="Sleep onset moved later" actions={<IconButton icon="open" label="Open in Timeline" size="sm" />}>
            <p class="t-13 c-2 prose">Median lights-out was 12:52 am across 6 of 7 nights, 38 minutes later than your normal over the last 28 days.</p>
            <dl class="kit-fields">
              <Field label="Nights">6 of 7</Field>
              <Field label="Baseline">28 days, median</Field>
              <Field label="Snapshot" mono>
                s_2026-11-30_ab12
              </Field>
            </dl>
          </Panel>
          <Panel surface="flat" eyebrow="Held up" title="Resting heart rate">
            <p class="t-44 w-600">
              52 <span class="t-15 c-3">bpm</span>
            </p>
            <Delta direction="down" meaning="good">
              2 below your normal
            </Delta>
          </Panel>
          <Panel eyebrow="Measure next" title="Afternoon energy">
            <EmptyState compact title="Not enough ratings yet" action={<Button size="sm">Log a rating</Button>}>
              Rate your energy at 3 pm on 6 more afternoons to enable a forecast.
            </EmptyState>
          </Panel>
        </div>
      </DemoSection>

      <DemoSection title="Absence" note="Missing data is hatched and says what would fill it. It never looks like a calm, healthy value." wide>
        <div class="kit-panels">
          <EmptyState title="No sleep was recorded on 4 of 7 nights" icon="sleep" action={<Button size="sm">Open the coverage map</Button>}>
            Your watch was off the wrist overnight, so sleep comparisons this week are not reliable.
          </EmptyState>
          <EmptyState title="Ears: nothing measured yet" icon="info">
            Headphone audio exposure (iPhone), environmental sound (Apple Watch) or an audiogram would fill this region.
          </EmptyState>
        </div>
      </DemoSection>

      <DemoSection title="Skeletons" note="Shaped like the data that is coming, with a slow 1.6 s shimmer." wide>
        <div class="kit-panels">
          <Panel surface="flat" eyebrow="Loading a line">
            <Skeleton shape="chart" />
          </Panel>
          <Panel surface="flat" eyebrow="Loading a night">
            <Skeleton shape="hypnogram" />
          </Panel>
          <Panel surface="flat" eyebrow="Loading a week">
            <Skeleton shape="bars" />
          </Panel>
          <Panel surface="flat" eyebrow="Loading a briefing">
            <Skeleton shape="number" />
            <div style={{ height: "10px" }} />
            <Skeleton shape="text" lines={3} />
          </Panel>
        </div>
      </DemoSection>

      <DemoSection title="Icons" note="One 1.5 px stroke on a 20 px grid, drawn in-house." wide>
        <ul class="kit-icons">
          {iconNames.map((n) => (
            <li key={n}>
              <Icon name={n} />
              <span class="t-11 c-3">{n}</span>
            </li>
          ))}
        </ul>
      </DemoSection>

      <DemoSection title="Mark, app icon and drawer">
        <div class="kit-row">
          <Mark size={28} label="Meridian" />
          <Mark size={56} />
          <AppIcon />
          <Button onClick={() => setOpen(true)} id="kit-open-drawer">
            Open the evidence drawer
          </Button>
        </div>
      </DemoSection>

      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        label="Evidence"
        eyebrow="Evidence"
        title="Sleep onset moved 38 minutes later"
        footer={
          <>
            <Button size="sm" icon="timeline">
              Open in Timeline
            </Button>
            <Button size="sm" icon="pin">
              Pin to Canvas
            </Button>
            <Button size="sm" icon="ask">
              Ask about this
            </Button>
          </>
        }
      >
        <MaturityBadge kind="calculated" />
        <p class="t-13 c-2 prose" style={{ marginTop: "10px" }}>
          The median time you fell asleep this week, compared with the median over the previous 28 days.
        </p>
        <div style={{ margin: "16px 0" }}>
          <Skeleton shape="chart" height={120} />
        </div>
        <dl>
          <Field label="Formula">median(onset, this week) − median(onset, previous 28 days)</Field>
          <Field label="Sources">Apple Watch</Field>
          <Field label="Records">1,214</Field>
          <Field label="Nights">6 of 7</Field>
          <Field label="Coverage">86%</Field>
          <Field label="Exclusions">1 night with no sleep recorded</Field>
          <Field label="Snapshot" mono>
            s_2026-11-30T03:12:00Z_ab12
          </Field>
        </dl>
      </Drawer>
    </>
  );
}

mountDemo("Component kit", () => <Kit />);
