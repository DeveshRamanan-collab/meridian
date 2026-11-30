/**
 * Design-system reference page: every colour, type size, surface and motion preset, drawn
 * from the same tokens the app uses. Preview name: "design".
 */
import { useEffect, useRef } from "preact/hooks";
import { DemoSection, mountDemo } from "@/ui/demo/mount";
import { colors, springs, theme, withAlpha } from "@/design/tokens";
import { cssName, type Palette } from "@/design/palette";
import { typeScale } from "@/design/scales";
import { spring } from "@/ui/motion/spring";
import "./demo-design.css";

const groups: { title: string; note: string; keys: (keyof Palette)[] }[] = [
  {
    title: "Metric families",
    note: "Data only, never chrome. Each one clears 4.5 to 1 against the page in both themes, so it can label as well as draw.",
    keys: ["heart", "sleep", "move", "recover", "body", "breath", "mind", "env", "fuel"],
  },
  {
    title: "Meaning",
    note: "Direction always comes with an arrow or sign. Plans are dashed outlines; forecasts are soft fans.",
    keys: ["good", "watch", "worse", "neutral", "danger", "plan", "forecast", "focus"],
  },
  { title: "Text", note: "Primary, secondary and tertiary.", keys: ["text1", "text2", "text3"] },
  { title: "Surfaces", note: "Window, glass, flat panel, raised control.", keys: ["bg0", "bg1", "bg2", "bg3"] },
];

function Swatches(props: { keys: (keyof Palette)[] }) {
  const p = colors.value;
  return (
    <ul class="sw-grid">
      {props.keys.map((k) => (
        <li class="sw surface-flat" key={k}>
          <span class="sw-chip" style={{ background: p[k] }} />
          <span class="sw-name t-12 w-500">{cssName(k)}</span>
          <span class="sw-value mono t-11 c-3">{p[k]}</span>
        </li>
      ))}
    </ul>
  );
}

function GlowLine() {
  const ref = useRef<HTMLCanvasElement>(null);
  const p = colors.value;
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);
    const families: (keyof Palette)[] = ["sleep", "heart", "recover", "move"];
    families.forEach((key, row) => {
      const y0 = 26 + row * ((h - 30) / families.length);
      const path = new Path2D();
      for (let x = 0; x <= w; x += 4) {
        const t = x / w;
        const y = y0 + Math.sin(t * 9 + row * 1.7) * 9 + Math.sin(t * 23 + row) * 3;
        if (x === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
      }
      // Baseline band at 8 percent, glow as a second blurred stroke at 20 percent, then the 1.5 px line.
      ctx.fillStyle = withAlpha(p[key], 0.08);
      ctx.fillRect(0, y0 - 10, w, 20);
      ctx.save();
      ctx.filter = "blur(6px)";
      ctx.strokeStyle = withAlpha(p[key], theme.value === "night" ? 0.2 : 0.12);
      ctx.lineWidth = 6;
      ctx.stroke(path);
      ctx.restore();
      ctx.strokeStyle = p[key];
      ctx.lineWidth = 1.5;
      ctx.lineJoin = "round";
      ctx.stroke(path);
    });
  }, [p]);
  return <canvas ref={ref} class="glow-canvas surface-flat" aria-label="Sample lines in four family colours with baseline bands" />;
}

function SpringRow(props: { name: keyof typeof springs }) {
  const dot = useRef<HTMLSpanElement>(null);
  const side = useRef(0);
  const s = useRef<ReturnType<typeof spring>>();
  useEffect(() => {
    s.current = spring(0, springs[props.name], (v) => {
      if (dot.current) dot.current.style.transform = `translateX(${v}px)`;
    });
    return () => s.current?.dispose();
  }, [props.name]);
  const cfg = springs[props.name];
  return (
    <button
      type="button"
      class="spring-row surface-flat"
      onClick={(e) => {
        side.current = side.current ? 0 : 1;
        const track = (e.currentTarget as HTMLElement).querySelector<HTMLElement>(".spring-track");
        s.current?.set(side.current * ((track?.clientWidth ?? 200) - 14));
      }}
    >
      <span class="t-12 w-500">spring.{props.name}</span>
      <span class="mono t-11 c-3">
        {cfg.stiffness} / {cfg.damping}
        {cfg.mass !== 1 ? ` / mass ${cfg.mass}` : ""}
      </span>
      <span class="spring-track">
        <span class="spring-dot" ref={dot} />
      </span>
    </button>
  );
}

mountDemo("Design system", () => (
  <>
    {groups.map((g) => (
      <DemoSection title={g.title} note={g.note} key={g.title} wide>
        <Swatches keys={g.keys} />
      </DemoSection>
    ))}

    <DemoSection title="Type" note="System font, tabular numerals. Eight sizes: 11, 12, 13 (body), 15, 20, 28, 44 and 72 pixels." wide>
      <div class="type-list surface-flat">
        {[...typeScale].reverse().map((px) => (
          <div class="type-row" key={px}>
            <span class="mono t-11 c-3">{px}</span>
            <span class={`t-${px} truncate`}>{px >= 28 ? "7 h 12 min asleep" : "Sleep onset moved 38 minutes later than your normal"}</span>
          </div>
        ))}
        <div class="type-row">
          <span class="mono t-11 c-3">eyebrow</span>
          <span class="eyebrow">Changed this week</span>
        </div>
        <div class="type-row">
          <span class="mono t-11 c-3">mono</span>
          <span class="mono c-2">sha256 9f2c41d0 · 1,204,331 records · 0 malformed</span>
        </div>
      </div>
    </DemoSection>

    <DemoSection title="Surfaces" note="Flat panels sit on the page, glass blurs what is behind it, float lifts above everything." wide>
      <div class="surface-stage">
        <div class="surface-flat surface-card">
          <p class="eyebrow">Flat</p>
          <p class="c-2">Cards, lists and tables.</p>
        </div>
        <div class="surface-glass surface-card">
          <p class="eyebrow">Glass</p>
          <p class="c-2">The rail, the top bar and drawers. 20 px blur and a 1 px top highlight.</p>
        </div>
        <div class="surface-float surface-card">
          <p class="eyebrow">Float</p>
          <p class="c-2">Popovers, the command palette and tooltips.</p>
        </div>
      </div>
    </DemoSection>

    <DemoSection title="Absence and maturity" note="Missing data is hatched, never drawn as zero. A plan is a dashed outline; a forecast is a soft fan." wide>
      <div class="absence-row">
        <div class="absence-cell surface-flat">
          <div class="hatch absence-fill" />
          <p class="t-12 c-2">No data: the watch was off the wrist</p>
        </div>
        <div class="absence-cell surface-flat">
          <div class="plan-box" />
          <p class="t-12 c-2">Planned: dashed outline only</p>
        </div>
        <div class="absence-cell surface-flat">
          <div class="forecast-fan" />
          <p class="t-12 c-2">Forecast: a fan, 12 to 35 percent</p>
        </div>
      </div>
    </DemoSection>

    <DemoSection title="Lines" note="1.5 px strokes with a soft glow and a baseline band at 8 percent." wide>
      <GlowLine />
    </DemoSection>

    <DemoSection title="Motion" note="Click a row to throw the dot. One integrator drives every spring in the app." wide>
      <div class="spring-list">
        <SpringRow name="snappy" />
        <SpringRow name="soft" />
        <SpringRow name="heavy" />
      </div>
    </DemoSection>
  </>
));
