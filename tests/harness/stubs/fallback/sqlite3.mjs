// Stand-in for the sqlite3 command line shell, for machines without it, built on node:sqlite.
// Covers what Meridian and the F0 page use, with the real shell's output formats:
//   sqlite3 --version
//   sqlite3 [-json|-csv|-list] [-readonly] [-safe] [DB] [SQL]
// With no SQL argument the script comes from stdin: SQL statements ending in ";" and the dot
// commands .mode, .headers, .import FILE TABLE, .tables, .shell/.system (refused under -safe,
// as the real shell does) and .quit/.exit. Anything else is reported as unknown.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

// node:sqlite prints an "experimental" warning when loaded; the real shell prints nothing.
process.removeAllListeners("warning");
const { DatabaseSync } = await import("node:sqlite");

const argv = process.argv.slice(2);
let mode = "list";
let headers = false;
let readOnly = false;
let safe = false;
const rest = [];
for (const arg of argv) {
  if (arg === "--version" || arg === "-version") {
    const db = new DatabaseSync(":memory:");
    const { v } = db.prepare("select sqlite_version() as v").get();
    process.stdout.write(`${v} (node:sqlite stand-in)\n`);
    process.exit(0);
  } else if (arg === "-json") mode = "json";
  else if (arg === "-csv") mode = "csv";
  else if (arg === "-list") mode = "list";
  else if (arg === "-header" || arg === "-headers") headers = true;
  else if (arg === "-readonly") readOnly = true;
  else if (arg === "-safe") safe = true;
  else if (arg.startsWith("-") && rest.length === 0) {
    process.stderr.write(`sqlite3: Error: unknown option: ${arg}\n`);
    process.exit(1);
  } else rest.push(arg);
}

const file = rest[0] ?? ":memory:";
let db;
try {
  db = new DatabaseSync(file, { readOnly });
} catch (error) {
  process.stderr.write(`Error: unable to open database "${file}": ${error.message}\n`);
  process.exit(1);
}

let failed = false;
const fail = (message) => {
  failed = true;
  process.stderr.write(`${message}\n`);
};

function csvCell(value) {
  if (value === null) return "";
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function print(rows) {
  if (rows.length === 0) return;
  const columns = Object.keys(rows[0]);
  if (mode === "json") {
    process.stdout.write(`[${rows.map((row) => JSON.stringify(row)).join(",\n")}]\n`);
  } else if (mode === "csv") {
    if (headers) process.stdout.write(`${columns.map(csvCell).join(",")}\n`);
    for (const row of rows) process.stdout.write(`${columns.map((c) => csvCell(row[c])).join(",")}\n`);
  } else {
    if (headers) process.stdout.write(`${columns.join("|")}\n`);
    for (const row of rows) process.stdout.write(`${columns.map((c) => (row[c] === null ? "" : String(row[c]))).join("|")}\n`);
  }
}

function runSql(sql) {
  const text = sql.trim();
  if (text === "" || text === ";") return;
  try {
    print(db.prepare(text).all());
  } catch (error) {
    const message = String(error.message).replace(/^.*?: /, "");
    fail(/syntax|near/i.test(message) ? `Parse error: ${message}` : `Runtime error: ${message}`);
  }
}

/** One CSV file as rows of fields (quotes, doubled quotes and quoted newlines handled). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function importCsv(path, table) {
  if (readOnly) return fail("Error: attempt to write a readonly database");
  let rows;
  try {
    rows = parseCsv(readFileSync(path, "utf8"));
  } catch (error) {
    return fail(`Error: cannot open "${path}"`);
  }
  const quote = (name) => `"${String(name).replace(/"/g, '""')}"`;
  const exists = db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(table);
  if (!exists) {
    // As the real shell does: a new table takes its column names from the first row.
    const header = rows.shift() ?? [];
    db.exec(`create table ${quote(table)}(${header.map((name) => `${quote(name)} TEXT`).join(", ")})`);
  }
  const width = db.prepare(`select * from ${quote(table)} limit 0`).columns?.().length ?? rows[0]?.length ?? 0;
  const insert = db.prepare(`insert into ${quote(table)} values (${Array.from({ length: width }, () => "?").join(", ")})`);
  db.exec("begin");
  for (const row of rows) insert.run(...Array.from({ length: width }, (_, i) => row[i] ?? null));
  db.exec("commit");
}

function dotCommand(line, lineNo) {
  const [command, ...words] = line.trim().split(/\s+/);
  switch (command) {
    case ".mode":
      if (["json", "csv", "list"].includes(words[0])) mode = words[0];
      else fail(`line ${lineNo}: mode should be one of: csv json list`);
      return true;
    case ".headers":
    case ".header":
      headers = words[0] === "on";
      return true;
    case ".import":
      importCsv(words[0], words[1]);
      return true;
    case ".tables":
      print(db.prepare("select name from sqlite_master where type = 'table' order by name").all());
      return true;
    case ".shell":
    case ".system": {
      if (safe) {
        fail(`line ${lineNo}: cannot run ${command} in safe mode`);
        return true;
      }
      const result = spawnSync("/bin/sh", ["-c", line.trim().slice(command.length).trim()], { stdio: "inherit" });
      if (result.status !== 0) failed = true;
      return true;
    }
    case ".quit":
    case ".exit":
      return false;
    default:
      fail(`line ${lineNo}: unknown command or invalid arguments:  "${command.slice(1)}". Enter ".help" for help`);
      return true;
  }
}

if (rest.length > 1) {
  runSql(rest.slice(1).join(" "));
} else {
  const script = readFileSync(0, "utf8");
  let pending = "";
  let lineNo = 0;
  for (const line of script.split(/\r?\n/)) {
    lineNo += 1;
    if (pending === "" && line.trim().startsWith(".")) {
      if (!dotCommand(line, lineNo)) break;
      continue;
    }
    pending += `${line}\n`;
    if (line.trim().endsWith(";")) {
      runSql(pending);
      pending = "";
    }
  }
  runSql(pending);
}
db.close();
process.exit(failed ? 1 : 0);
