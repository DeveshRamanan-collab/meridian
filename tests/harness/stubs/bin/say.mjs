// Mock of macOS `say`: never makes a sound. `-v ?` lists voices, `-o file` writes a valid
// AIFF file of silence whose length follows the length of the text.
import { readFileSync, writeFileSync } from "node:fs";

const VOICES = [
  ["Albert", "en_US", "I have a frog in my throat. No, I mean, a real frog!"],
  ["Alice", "it_IT", "Ciao! Mi chiamo Alice."],
  ["Amelie", "fr_CA", "Bonjour! Je m'appelle Amelie."],
  ["Anna", "de_DE", "Hallo! Ich heisse Anna."],
  ["Daniel", "en_GB", "Hello! My name is Daniel."],
  ["Fred", "en_US", "I sure like being inside this fancy computer."],
  ["Karen", "en_AU", "Hello! My name is Karen."],
  ["Kyoko", "ja_JP", "Konnichiwa."],
  ["Moira", "en_IE", "Hello! My name is Moira."],
  ["Paulina", "es_MX", "Hola! Me llamo Paulina."],
  ["Samantha", "en_US", "Hello! My name is Samantha."],
  ["Tessa", "en_ZA", "Hello! My name is Tessa."],
];

const args = process.argv.slice(2);
let out = null;
let voice = null;
let inputFile = null;
const words = [];
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === "-o" || arg === "--output-file") out = args[++i];
  else if (arg.startsWith("--output-file=")) out = arg.slice(14);
  else if (arg === "-v" || arg === "--voice") voice = args[++i];
  else if (arg.startsWith("--voice=")) voice = arg.slice(8);
  else if (arg === "-f" || arg === "--input-file") inputFile = args[++i];
  else if (arg === "-r" || arg === "--rate" || arg === "-a" || arg === "--audio-device" || arg === "-n") i += 1;
  else if (arg.startsWith("--")) continue; // --data-format=, --file-format=, --progress...
  else words.push(arg);
}

if (voice === "?") {
  for (const [name, locale, sample] of VOICES) {
    process.stdout.write(`${name.padEnd(20)}${locale}    # ${sample}\n`);
  }
  process.exit(0);
}
if (voice !== null && !VOICES.some(([name]) => name.toLowerCase() === voice.toLowerCase())) {
  process.stderr.write(`Voice \`${voice}' not found.\n`);
  process.exit(1);
}

let text = words.join(" ");
try {
  if (inputFile === "-") text = readFileSync(0, "utf8");
  else if (inputFile !== null) text = readFileSync(inputFile, "utf8");
  else if (text === "" && !process.stdin.isTTY) text = readFileSync(0, "utf8");
} catch (error) {
  process.stderr.write(`say: ${error.message}\n`);
  process.exit(1);
}

if (out !== null) {
  // 22,050 Hz, 16-bit, mono silence: about 60 ms for each character, at least 0.2 s.
  const frames = Math.max(4410, Math.min(text.length, 2000) * 1323);
  const data = Buffer.alloc(frames * 2);
  const comm = Buffer.alloc(26);
  comm.write("COMM", 0, "latin1");
  comm.writeUInt32BE(18, 4);
  comm.writeUInt16BE(1, 8);
  comm.writeUInt32BE(frames, 10);
  comm.writeUInt16BE(16, 14);
  Buffer.from([0x40, 0x0d, 0xac, 0x44, 0, 0, 0, 0, 0, 0]).copy(comm, 16); // 22050 as an 80-bit float
  const ssnd = Buffer.alloc(16);
  ssnd.write("SSND", 0, "latin1");
  ssnd.writeUInt32BE(data.length + 8, 4);
  const form = Buffer.alloc(12);
  form.write("FORM", 0, "latin1");
  form.writeUInt32BE(4 + comm.length + ssnd.length + data.length, 4);
  form.write("AIFF", 8, "latin1");
  try {
    writeFileSync(out, Buffer.concat([form, comm, ssnd, data]));
  } catch (error) {
    process.stderr.write(`say: Opening output file failed: ${error.code ?? error.message}\n`);
    process.exit(1);
  }
}
