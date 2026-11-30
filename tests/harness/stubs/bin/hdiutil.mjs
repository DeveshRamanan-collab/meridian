// Mock of macOS `hdiutil`: create, attach, detach and info for one kind of image. An image
// is a sparse file with a small header; its contents live in the mock's state folder and
// are copied into the mount folder on attach and back on detach. An encrypted image keeps
// a hash of its passphrase and refuses any other. The passphrase is read from standard
// input (`-stdinpass`) up to a NUL byte or the end of input, as the real tool reads it.
// `create -srcfolder <folder>` makes an image that holds a copy of the folder and needs no
// `-size`; an image attached with `-readonly` keeps its contents as they were on detach.
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, cpSync, existsSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync,
  readSync, rmSync, statSync, writeFileSync, writeSync,
} from "node:fs";
import path from "node:path";

const MAGIC = "ARTIFACT-MOCK-DMG 1\n";
const stateDir = process.env.ARTIFACT_MOCK_STATE ?? ".";
const mountsPath = path.join(stateDir, "hdiutil-mounts.json");
const args = process.argv.slice(2);
const verb = args.shift();

const fail = (message, code = 1) => {
  process.stderr.write(`hdiutil: ${verb ?? ""} failed - ${message}\n`);
  process.exit(code);
};
const loadMounts = () => (existsSync(mountsPath) ? JSON.parse(readFileSync(mountsPath, "utf8")) : []);
const saveMounts = (mounts) => {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(mountsPath, JSON.stringify(mounts, null, 1));
};
const hash = (text) => createHash("sha256").update(text).digest("hex");
const contentDir = (id) => path.join(stateDir, "images", id);

function readPassphrase() {
  const all = readFileSync(0);
  const end = all.indexOf(0);
  return (end === -1 ? all : all.subarray(0, end)).toString("utf8");
}

function parseSize(text) {
  const match = /^(\d+)([bkmgt]?)$/i.exec(text ?? "");
  if (!match) fail("Invalid argument");
  const unit = { "": 512, b: 512, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 }[match[2].toLowerCase()];
  return Number(match[1]) * unit;
}

function options(valued) {
  const out = { flags: new Set(), values: {}, rest: [] };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (valued.includes(arg)) out.values[arg] = args[++i];
    else if (arg.startsWith("-")) out.flags.add(arg);
    else out.rest.push(arg);
  }
  return out;
}

function readHeader(image) {
  let fd;
  try {
    fd = openSync(image, "r");
  } catch {
    fail("No such file or directory");
  }
  const buffer = Buffer.alloc(1024);
  const read = readSync(fd, buffer, 0, buffer.length, 0);
  closeSync(fd);
  const text = buffer.subarray(0, read).toString("utf8");
  if (!text.startsWith(MAGIC)) fail("image not recognized");
  return JSON.parse(text.slice(MAGIC.length, text.indexOf("\n", MAGIC.length)));
}

if (verb === "create") {
  const o = options(["-size", "-fs", "-encryption", "-volname", "-type", "-layout", "-format", "-srcfolder"]);
  let image = o.rest[0];
  if (!image) fail("Invalid argument");
  if (path.extname(image) === "") image += o.values["-type"] === "SPARSE" ? ".sparseimage" : ".dmg";
  const source = o.values["-srcfolder"];
  if (source !== undefined && !(existsSync(source) && statSync(source).isDirectory())) fail("No such file or directory");
  const size = source !== undefined && o.values["-size"] === undefined ? 0 : parseSize(o.values["-size"]);
  const encrypted = "-encryption" in o.values || o.flags.has("-encryption");
  let passphrase = null;
  if (encrypted) {
    if (!o.flags.has("-stdinpass")) fail("Authentication error"); // the real tool would ask in a window
    passphrase = readPassphrase();
    if (passphrase === "") fail("Authentication error");
  }
  if (existsSync(image) && !o.flags.has("-ov")) fail("File exists");
  const header = {
    id: randomUUID(),
    size,
    fs: o.values["-fs"] ?? "APFS",
    volname: o.values["-volname"] ?? "untitled",
    encryption: encrypted ? (o.values["-encryption"] ?? "AES-128") : null,
    passphraseHash: passphrase === null ? null : hash(passphrase),
  };
  let fd;
  try {
    fd = openSync(image, "w");
  } catch (error) {
    fail(error.code === "ENOENT" ? "No such file or directory" : "Permission denied");
  }
  writeSync(fd, MAGIC + JSON.stringify(header) + "\n");
  ftruncateSync(fd, Math.max(size, 1024));
  closeSync(fd);
  mkdirSync(contentDir(header.id), { recursive: true });
  if (source !== undefined) cpSync(source, contentDir(header.id), { recursive: true });
  if (!o.flags.has("-quiet")) process.stdout.write(`created: ${path.resolve(image)}\n`);
} else if (verb === "attach" || verb === "mount") {
  const o = options(["-mountpoint", "-mountroot", "-owners", "-shadow"]);
  const image = o.rest[0];
  if (!image) fail("Invalid argument");
  const header = readHeader(image);
  if (header.passphraseHash !== null) {
    if (!o.flags.has("-stdinpass")) fail("Authentication error");
    if (hash(readPassphrase()) !== header.passphraseHash) fail("Authentication error");
  }
  const mounts = loadMounts();
  if (mounts.some((mount) => mount.id === header.id)) fail("Resource busy");
  const mountpoint = path.resolve(o.values["-mountpoint"] ?? path.join(stateDir, "Volumes", header.volname));
  if (existsSync(mountpoint) && readdirSync(mountpoint).length > 0) fail("Resource busy");
  mkdirSync(mountpoint, { recursive: true });
  cpSync(contentDir(header.id), mountpoint, { recursive: true });
  const device = `/dev/disk${9 + mounts.length}`;
  mounts.push({ id: header.id, image: path.resolve(image), mountpoint, device, readonly: o.flags.has("-readonly") });
  saveMounts(mounts);
  if (!o.flags.has("-quiet")) {
    process.stdout.write(`${device}          \tGUID_partition_scheme          \t\n`);
    process.stdout.write(`${device}s1        \t41504653-0000-11AA-AA11-0030654\t${mountpoint}\n`);
  }
} else if (verb === "detach" || verb === "eject" || verb === "unmount") {
  const o = options([]);
  const target = o.rest[0];
  if (!target) fail("Invalid argument");
  const mounts = loadMounts();
  const index = mounts.findIndex(
    (mount) => mount.mountpoint === path.resolve(target) || mount.device === target || `${mount.device}s1` === target,
  );
  if (index === -1) fail("No such file or directory");
  const mount = mounts[index];
  if (!mount.readonly) {
    rmSync(contentDir(mount.id), { recursive: true, force: true });
    cpSync(mount.mountpoint, contentDir(mount.id), { recursive: true });
  }
  for (const entry of readdirSync(mount.mountpoint)) {
    rmSync(path.join(mount.mountpoint, entry), { recursive: true, force: true });
  }
  mounts.splice(index, 1);
  saveMounts(mounts);
  if (!o.flags.has("-quiet")) process.stdout.write(`"${path.basename(mount.device)}" ejected.\n`);
} else if (verb === "info") {
  process.stdout.write("framework       : 671.140.2\ndriver          : 671.140.2\n");
  for (const mount of loadMounts()) {
    process.stdout.write(`================================================\nimage-path      : ${mount.image}\n`);
    process.stdout.write(`${mount.device}s1\t${mount.mountpoint}\n`);
  }
} else {
  process.stderr.write("Usage: hdiutil <verb> <options>\nThe mock knows: create, attach, detach, info\n");
  process.exit(1);
}
