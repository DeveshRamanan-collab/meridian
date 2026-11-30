/**
 * The Meridian mark (PLAN.md 11.4): one luminous arc, the meridian, crossing a small pulse
 * wave. `Mark` is the inline SVG used in the rail and on empty screens; `drawAppIcon`
 * paints the same idea on a canvas for the Dock (`desktop.app.dock.setIcon`).
 *
 * The arc uses the two brand colours, which are never used for data.
 */
import { palettes } from "@/design/palette";

let gradientSerial = 0;

export function Mark(props: { size?: number; class?: string; label?: string }) {
  const size = props.size ?? 28;
  const id = `mark-g${++gradientSerial}`;
  return (
    <svg
      class={"mark" + (props.class ? " " + props.class : "")}
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      role={props.label ? "img" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : "true"}
    >
      <defs>
        <linearGradient id={id} x1="8" y1="3" x2="20" y2="25" gradientUnits="userSpaceOnUse">
          <stop offset="0" stop-color="var(--brand-a)" />
          <stop offset="1" stop-color="var(--brand-b)" />
        </linearGradient>
      </defs>
      <path d="M3 15.5h5.2l1.9-4.2 3.1 8.4 2.2-4.2H25" stroke="var(--text-2)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.7" />
      <path d="M11.5 2.5C19.5 7.5 19.5 20.5 11.5 25.5" stroke={`url(#${id})`} stroke-width="2.25" stroke-linecap="round" />
    </svg>
  );
}

/**
 * Draws the app icon on a square canvas (256 px by default) and returns it. The Dock icon
 * is always the Night version: a dark rounded square reads as an app icon in both system
 * themes.
 */
export function drawAppIcon(size = 256): HTMLCanvasElement {
  const p = palettes.night;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const s = size / 256;
  ctx.scale(s, s);

  // Rounded square with the macOS icon inset.
  const inset = 22;
  const side = 256 - inset * 2;
  const radius = 48;
  ctx.beginPath();
  ctx.roundRect(inset, inset, side, side, radius);
  const ground = ctx.createLinearGradient(0, inset, 0, 256 - inset);
  ground.addColorStop(0, p.bg3);
  ground.addColorStop(1, p.bg0);
  ctx.fillStyle = ground;
  ctx.fill();
  ctx.save();
  ctx.clip();

  // A soft glow where the arc will cross.
  const glow = ctx.createRadialGradient(150, 128, 4, 150, 128, 120);
  glow.addColorStop(0, "rgba(139, 123, 255, 0.34)");
  glow.addColorStop(1, "rgba(139, 123, 255, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 256, 256);

  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // The pulse wave.
  ctx.beginPath();
  ctx.moveTo(48, 140);
  ctx.lineTo(92, 140);
  ctx.lineTo(108, 104);
  ctx.lineTo(134, 176);
  ctx.lineTo(152, 140);
  ctx.lineTo(208, 140);
  ctx.strokeStyle = "rgba(238, 242, 255, 0.62)";
  ctx.lineWidth = 9;
  ctx.stroke();

  // The meridian: drawn twice, once blurred for the glow.
  const arc = () => {
    ctx.beginPath();
    ctx.moveTo(108, 44);
    ctx.bezierCurveTo(176, 86, 176, 170, 108, 212);
  };
  const stroke = ctx.createLinearGradient(100, 44, 160, 212);
  stroke.addColorStop(0, p.brandA);
  stroke.addColorStop(1, p.brandB);
  ctx.strokeStyle = stroke;
  ctx.save();
  ctx.filter = "blur(10px)";
  ctx.globalAlpha = 0.7;
  ctx.lineWidth = 18;
  arc();
  ctx.stroke();
  ctx.restore();
  ctx.lineWidth = 13;
  arc();
  ctx.stroke();
  ctx.restore();

  // A hairline rim so the icon keeps its edge on a dark Dock.
  ctx.beginPath();
  ctx.roundRect(inset + 0.75, inset + 0.75, side - 1.5, side - 1.5, radius - 0.75);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  return canvas;
}
