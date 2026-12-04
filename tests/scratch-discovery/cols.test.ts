import { it } from "vitest";
import { presetFrame } from "../engine/preset-frame";

it("cols", async () => {
  const { frame, truth } = await presetFrame("null");
  const rows: string[] = [];
  for (const [id, c] of Object.entries(frame.columns)) {
    let n = 0, s = 0;
    for (const v of c) if (Number.isFinite(v)) { n++; s += v; }
    rows.push(`${id}\t${n}\t${(s / n).toFixed(2)}\t${frame.info[id]?.label}\t${frame.info[id]?.unit}`);
  }
  console.log(rows.join("\n"));
  const keys = new Map<string, number>();
  for (const l of truth.logs) keys.set(`${l.kind}:${l.name}`, (keys.get(`${l.kind}:${l.name}`) ?? 0) + 1);
  console.log([...keys].join("\n"));
  console.log(JSON.stringify(truth.logs.slice(0, 5)));
}, 300_000);
