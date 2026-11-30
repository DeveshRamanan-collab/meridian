// Mock of macOS `osascript`: runs only `return` of a number, a text or one sum, which is
// enough to prove a page can start it. Every script is appended to a log a test can read.
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const lines = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "-e") lines.push(args[++i] ?? "");
  else if (args[i] === "-l" || args[i] === "-s") i += 1;
}
const script = lines.join("\n").trim();
const state = process.env.ARTIFACT_MOCK_STATE;
if (state) {
  mkdirSync(state, { recursive: true });
  appendFileSync(path.join(state, "osascript.log"), `${JSON.stringify(script)}\n`);
}

const number = "(-?\\d+(?:\\.\\d+)?)";
let match;
if ((match = new RegExp(`^return\\s+${number}\\s*([-+*/])\\s*${number}$`).exec(script))) {
  const a = Number(match[1]);
  const b = Number(match[3]);
  const value = match[2] === "+" ? a + b : match[2] === "-" ? a - b : match[2] === "*" ? a * b : a / b;
  process.stdout.write(`${match[2] === "/" && Number.isInteger(value) ? value.toFixed(1) : value}\n`);
} else if ((match = new RegExp(`^return\\s+${number}$`).exec(script))) {
  process.stdout.write(`${match[1]}\n`);
} else if ((match = /^return\s+"([^"\\]*)"$/.exec(script))) {
  process.stdout.write(`${match[1]}\n`);
} else {
  process.stderr.write("osascript: the mock runs only 'return' of a number, a text or one sum (-2741)\n");
  process.exit(1);
}
