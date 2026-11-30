import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tokensCss } from "../../src/design/build-tokens";
import { contrast, cssName, moreContrast, palettes, parseColor, withAlpha, type Palette } from "../../src/design/palette";

const dataColors: (keyof Palette)[] = [
  "heart", "sleep", "move", "recover", "body", "breath", "mind", "env", "fuel",
  "good", "watch", "worse", "neutral", "danger", "plan", "forecast", "focus",
];

describe("palette contrast", () => {
  for (const [name, p] of Object.entries(palettes)) {
    describe(name, () => {
      it("keeps primary and secondary text at 7 to 1 or better on every surface", () => {
        for (const bg of ["bg0", "bg2", "bg3"] as const) {
          expect(contrast(p.text1, p[bg]), `text1 on ${bg}`).toBeGreaterThanOrEqual(7);
          expect(contrast(p.text2, p[bg]), `text2 on ${bg}`).toBeGreaterThanOrEqual(7);
        }
        expect(contrast(p.text2, p.bg1, p.bg0), "text2 on glass").toBeGreaterThanOrEqual(7);
      });

      it("keeps tertiary text at 4.5 to 1 or better on every surface, glass and float included", () => {
        for (const bg of ["bg0", "bg2", "bg3"] as const) {
          expect(contrast(p.text3, p[bg]), `text3 on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrast(p.text3, p.bg1, p.bg0), "text3 on glass").toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.text3, p.bgFloat, p.bg0), "text3 on float").toBeGreaterThanOrEqual(4.5);
      });

      it("lets every data colour label as well as draw: 4.5 to 1 on the page and on panels", () => {
        for (const key of dataColors) {
          expect(contrast(p[key], p.bg0), `${key} on bg0`).toBeGreaterThanOrEqual(4.5);
          expect(contrast(p[key], p.bg2), `${key} on bg2`).toBeGreaterThanOrEqual(4.5);
        }
      });

      it("keeps the primary button readable", () => {
        expect(contrast(p.textOnBright, p.text1)).toBeGreaterThanOrEqual(7);
      });

      it("raises text contrast, never lowers it, when the system asks for more contrast", () => {
        const more = { ...p, ...moreContrast[name as keyof typeof moreContrast] };
        expect(contrast(more.text3, more.bg0)).toBeGreaterThan(contrast(p.text3, p.bg0));
        expect(contrast(more.text2, more.bg0)).toBeGreaterThan(contrast(p.text2, p.bg0));
        expect(parseColor(more.bg1)[3]).toBe(1);
      });
    });
  }
});

describe("colour helpers", () => {
  it("parses hex and rgba", () => {
    expect(parseColor("#FF0000")).toEqual([1, 0, 0, 1]);
    expect(parseColor("#f00")).toEqual([1, 0, 0, 1]);
    expect(parseColor("rgba(255, 255, 255, 0.5)")).toEqual([1, 1, 1, 0.5]);
    expect(parseColor("not a colour")).toEqual([0, 0, 0, 0]);
  });

  it("scales opacity", () => {
    expect(withAlpha("#FF5A6E", 0.2)).toBe("rgba(255, 90, 110, 0.2)");
    expect(withAlpha("rgba(255, 255, 255, 0.5)", 0.5)).toBe("rgba(255, 255, 255, 0.25)");
  });

  it("names custom properties", () => {
    expect(cssName("bg0")).toBe("--bg-0");
    expect(cssName("bgFloat")).toBe("--bg-float");
    expect(cssName("lineStrong")).toBe("--line-strong");
    expect(cssName("textOnBright")).toBe("--text-on-bright");
  });
});

describe("tokens.css", () => {
  const css = readFileSync(fileURLToPath(new URL("../../src/design/tokens.css", import.meta.url)), "utf8");

  it("is up to date with palette.ts (run: npx tsx src/design/build-tokens.ts)", () => {
    expect(css).toBe(tokensCss());
  });

  it("defines every colour on bare :root and redefines every one for Daylight, twice", () => {
    const rootBlock = css.slice(css.indexOf(":root {"), css.indexOf("@media"));
    for (const key of Object.keys(palettes.night)) {
      const name = cssName(key);
      expect(rootBlock, `${name} on :root`).toContain(`${name}:`);
      expect(css.split(`${name}:`).length - 1, `${name} definitions`).toBeGreaterThanOrEqual(3);
    }
    expect(css).toContain(':root:not([data-theme="dark"])');
    expect(css).toContain(':root[data-theme="light"]');
  });
});
