// Mock of macOS `security`: generic passwords only, kept in a JSON file in the mock's state
// folder. Commands come as arguments or, with `-i`, one per line on standard input.
// ARTIFACT_MOCK_SECURITY=stall waits for ever, as the real tool does behind a Keychain
// question nobody answers; ARTIFACT_MOCK_SECURITY=deny refuses every item.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const stateDir = process.env.ARTIFACT_MOCK_STATE ?? ".";
const storePath = path.join(stateDir, "keychain.json");
const mode = process.env.ARTIFACT_MOCK_SECURITY ?? "";

const load = () => (existsSync(storePath) ? JSON.parse(readFileSync(storePath, "utf8")) : {});
const save = (items) => {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(storePath, JSON.stringify(items, null, 1));
};

/** Splits a line the way a shell would: spaces separate, quotes group, backslash escapes. */
function splitLine(line) {
  const out = [];
  let current = "";
  let quote = null;
  let started = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < line.length) current += line[++i];
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (ch === "\\" && i + 1 < line.length) {
      current += line[++i];
      started = true;
    } else if (ch === " " || ch === "\t") {
      if (started || current) out.push(current);
      current = "";
      started = false;
    } else {
      current += ch;
    }
  }
  if (started || current) out.push(current);
  return out;
}

function parse(argv) {
  const options = { account: "", service: "", password: null, update: false, printPassword: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-a") options.account = argv[++i] ?? "";
    else if (arg === "-s") options.service = argv[++i] ?? "";
    else if (arg === "-w") {
      // For add: the password follows. For find: print only the password.
      if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("-")) options.password = argv[++i];
      options.printPassword = true;
    } else if (arg === "-U") options.update = true;
    else if (arg === "-l" || arg === "-D" || arg === "-j" || arg === "-c" || arg === "-C" || arg === "-T") i += 1;
  }
  return options;
}

const describe = (item) =>
  `keychain: "/Users/tester/Library/Keychains/login.keychain-db"\nversion: 512\nclass: "genp"\nattributes:\n` +
  `    0x00000007 <blob>="${item.service}"\n    "acct"<blob>="${item.account}"\n    "svce"<blob>="${item.service}"\n`;

function run(argv) {
  const [verb, ...rest] = argv;
  const options = parse(rest);
  const key = `${options.service}\u0000${options.account}`;
  if (mode === "deny" && /-generic-password$/.test(verb ?? "")) {
    process.stderr.write("security: SecKeychainItemCopyContent: User interaction is not allowed.\n");
    return 36;
  }
  if (verb === "add-generic-password") {
    if (!options.service || options.password === null) {
      process.stderr.write("security: add-generic-password needs -s and -w\n");
      return 2;
    }
    const items = load();
    if (items[key] && !options.update) {
      process.stderr.write(
        "security: SecKeychainItemCreateFromContent (<default>): The specified item already exists in the keychain.\n",
      );
      return 45;
    }
    items[key] = { service: options.service, account: options.account, password: options.password };
    save(items);
    return 0;
  }
  if (verb === "find-generic-password" || verb === "delete-generic-password") {
    const items = load();
    const found = Object.values(items).find(
      (item) => (!options.service || item.service === options.service) && (!options.account || item.account === options.account),
    );
    if (!found) {
      process.stderr.write(
        "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n",
      );
      return 44;
    }
    if (verb === "delete-generic-password") {
      delete items[`${found.service}\u0000${found.account}`];
      save(items);
      process.stdout.write(describe(found));
      process.stderr.write("password has been deleted.\n");
      return 0;
    }
    process.stdout.write(options.printPassword ? `${found.password}\n` : describe(found));
    return 0;
  }
  if (verb === "help") {
    process.stdout.write("Usage: security [-i] [command] [command_options]\n");
    return 0;
  }
  process.stderr.write(`security: the mock does not know the command "${verb ?? ""}"\n`);
  return 2;
}

async function main() {
  if (mode === "stall") {
    await new Promise(() => setInterval(() => {}, 1 << 30));
  }
  const args = process.argv.slice(2);
  if (args[0] !== "-i") return run(args);
  let result = 0;
  let buffered = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    buffered += chunk;
    let newline;
    while ((newline = buffered.indexOf("\n")) !== -1) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      const argv = splitLine(line);
      if (argv.length === 0) continue;
      if (argv[0] === "quit" || argv[0] === "exit") return 0;
      result = run(argv);
      if (result !== 0) process.stderr.write(`${argv[0]}: returned ${result}\n`);
    }
  }
  const last = splitLine(buffered);
  if (last.length > 0) {
    result = run(last);
    if (result !== 0) process.stderr.write(`${last[0]}: returned ${result}\n`);
  }
  return result;
}

main().then((code) => process.exit(code));
