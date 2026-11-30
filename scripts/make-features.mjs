// Builds FEATURES.md from PLAN.md section 29, adding a State column (run once at kickoff; FEATURES.md is then edited by hand).
import { readFileSync, writeFileSync } from "node:fs";
const plan = readFileSync("PLAN.md", "utf8").split("\n");
const start = plan.findIndex((l) => l.startsWith("## 29. The feature ledger"));
const end = plan.findIndex((l, i) => i > start && l.startsWith("## 30."));
const out = [
  "# Meridian feature ledger",
  "",
  "Copied from PLAN.md section 29 at kickoff, with a **State** column. Update the State in the same commit as the code.",
  "",
  "States: `Planned`, `In progress`, `Built` (code and unit tests exist), `Verified` (its test passed in the real interface), `Limited` (works with a stated limit), `Deferred`.",
  "",
];
for (const line of plan.slice(start + 1, end)) {
  if (line.startsWith("| ID |")) out.push(line.replace("| ID |", "| ID | State |"));
  else if (/^\|---/.test(line)) out.push("|---" + line);
  else if (/^\| [ABXM]\d+ \|/.test(line)) out.push(line.replace(/^(\| [ABXM]\d+ \|)/, "$1 Planned |"));
  else if (line.trim() === "---") continue;
  else out.push(line);
}
writeFileSync("FEATURES.md", out.join("\n").replace(/\n{3,}/g, "\n\n") + "\n");
