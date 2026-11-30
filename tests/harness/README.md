# Artifact runtime mock

`tests/harness/` loads a built artifact page in headless Chromium with a stand-in for
`window.claude`: `desktop`, `sample`, `tts`, `dictation`, `downloads` and the built-in
`permissions`, written member by member from `src/platform/contract/*.d.ts` (contract
0.2.99). Tests drive the page with Playwright and read back every call the page made.

## Use

```ts
import { openArtifact } from "../tests/harness";

const artifact = await openArtifact({
  pagePath: "dist/meridian.html",              // the published fragment
  files: { "probe.bin": "dist/probe.bin" },     // supporting files, served beside it
  capabilities: { desktop: {}, sample: {}, tts: {}, dictation: {}, downloads: true },
  home: fakeHome,                                // "~" for the page (default: a new folder)
  desktop: { permissions: { "full-access": "grant" }, fs: { readCapBytes: 200 << 20 } },
  sample: (call) => (call.prompt.includes("sleep") ? "7.2 h" : "ready"),
  viewport: { width: 1280, height: 900 },
  colorScheme: "dark",
});
await artifact.page.click("text=Import");
expect(artifact.callsTo("desktop.fs.readFile")).toHaveLength(1);
await artifact.clickMenu("File", "Import Export…");
await artifact.close();                          // also removes the sandbox folder
```

The options and the handle are typed in `types.ts`; the main ones:

- `openArtifact(options: OpenArtifactOptions): Promise<ArtifactHandle>`
- `launchBrowser(launchArgs?: string[]): Promise<Browser>`, to share one browser across a
  file's tests through `options.browser`.
- `wrapFragment(fragment)`, `assertFragment(fragment)`, `inspectFragment(fragment)`: the
  publishing skeleton, on its own.
- On the handle: `page`, `calls` (live, ordered), `callsTo(api)`, `waitForCall(api, {from,
  timeoutMs})`, `prompts` (every dialog the platform would have shown and its answer),
  `mockErrors` (bugs in the mock or in a test's handler; expect it empty),
  `consoleMessages`, `pageErrors`, `failedRequests`, `clipboardText`, `home`, `tmpdir`,
  `downloadsDir`, `desktop.state()`, `desktop.setPermission(name, state)`,
  `desktop.newVersion()`, `clickMenu(...labels)`, `clickTray(...labels)`,
  `pressShortcut(accelerator)`, `clickPopup(...labels)`, `dismissPopup()`,
  `dictation.partial/final/end`, `tts.end`, `reload({online})`, `close()`.

Everything the page can touch lives in one sandbox folder under the system temporary
folder. Absolute paths outside it, and symbolic links that lead out of it, are refused.

The self-tests are in `tests/harness/*.e2e.ts`. `vitest.e2e.config.ts` does not include this
folder, so they run with their own config:

```
npx vitest run --config tests/harness/vitest.harness.config.ts
```

## Where the mock differs from the real runtime

Files and processes
- Paths outside the sandbox (home, the mock's temporary folder) reject `EACCES`. The real
  runtime with full access reads anywhere the person's account can.
- `fs.readFile` has no size cap unless a test sets `desktop.fs.readCapBytes`. The real cap
  is what F0 test 2 measures.
- Commands are this Linux machine's. macOS-only commands (`say`, `afconvert`, `hdiutil`,
  `fdesetup`, `security`, `osascript`, `ditto`, `mkfile`, `open`, `pbcopy`, `pbpaste`,
  `pmset`, `sw_vers`, `sysctl`) are small stubs in `stubs/bin` that do a believable minimum:
  `say -o` writes a short file; `hdiutil` makes a small placeholder image whose contents
  live in the sandbox (a copy of the folder given with `-srcfolder`, which needs no `-size`),
  reads the passphrase from stdin and refuses a wrong one, and leaves an image attached
  `-readonly` as it was; `security`
  keeps generic passwords in a JSON file in the sandbox (`ARTIFACT_MOCK_SECURITY=stall` or
  `deny` in `childProcess.env` imitates a Keychain question nobody answers, or a refusal). Output formats
  are close to macOS but not byte for byte. A tool spawned by its full path in a system folder
  (`/usr/bin/hdiutil`) runs the stand-in of the same name, as its bare name would.
- `sqlite3` falls back to `stubs/fallback/sqlite3.mjs` (built on `node:sqlite`) when the
  machine has none. It covers `--version`, `-json`, `-csv`, `-readonly`, `-safe`, SQL as an
  argument or on stdin, `.mode`, `.headers`, `.import`, `.tables`, `.shell` (refused under
  `-safe`) and `.quit`. `unzip`, `shasum`, `curl` and `split` have no stand-in: without the
  real tool, spawning them fails `ENOENT`.
- A child's environment is only `PATH` (stubs first), `HOME`, `TMPDIR`, `USER`, `LOGNAME`,
  `SHELL=/bin/sh`, `LANG=C.UTF-8` and the mock's own variables, plus `childProcess.env`.
- Output arrives in the pieces the operating system's pipe gives (up to 64 KiB) unless
  `childProcess.chunkBytes` re-cuts it. How the real runtime cuts output is unknown.
- Process streams travel over HTTP to eight extra local ports, because Chromium opens at
  most six connections per host and port. Throughput measured through the mock says
  nothing about the real runtime.
- `pty` is a plain process with pipes and `TERM=dumb`: no echo, no line editing, no job
  control, and `resize` only checks its arguments.

Network
- With `network: "blocked"` (the default) every request from the page to another host fails
  as if the name did not resolve, and children get `http(s)_proxy`, `HTTP(S)_PROXY` and
  `ALL_PROXY` pointing at a closed local port. A program that ignores proxy variables can
  still reach the network.

Permissions and gestures
- Permission dialogs are answered by the test's policy; `full-access` brings the other
  declared permissions with it unless `fullAccessImpliesOthers: false`.
- "Called straight from a click" is approximated as "in the same task as a trusted click":
  a call made after awaiting an already-settled promise still counts as inside the click,
  where the real platform may refuse it. `gestureRule: "transient"` relaxes this to five
  seconds after the click; `"off"` drops the checks.
- A permission answer lasts until `desktop.newVersion()`; `sample` and `dictation` consent
  refused in one page load is asked again on the next.

The window and the system
- There is no real window. `window.setOptions` with different options reloads the page
  20 ms after answering; new bounds resize the viewport. Menus, the menu bar item, the
  Dock and notifications draw nothing: the mock keeps what the page set
  (`desktop.state()`) and the test acts as the person.
- `os` answers from the options (defaults: `darwin`, `arm64`, release `25.1.0`, host
  `mock-mac.local`, user `tester`, 12 CPUs, 36 GiB), never from this machine.
- `shell.openPath` opens nothing; `trashItem` moves into `~/.Trash` of the fake home.

Claude, voice and downloads
- `sample` answers from the test's handler. Tool rounds default to 5 (`maxRounds`), the
  last of which must answer; the real limit is what F0 test 4 measures. Image limits
  (5 images, 20 MB, JPEG, PNG, GIF and WebP) are placeholders. Caching keys on the verb,
  input, tier, model and effort, for five minutes by default.
- `tts` plays no sound: each line takes `lineMs` (40 ms) after `startDelayMs`. Voices are the
  four the contract names; `languages()` answers `["en"]`.
- `dictation` delivers the test's scripted phrases, or what the test sends with
  `artifact.dictation.partial/final`. Finals are joined with a leading space as the
  contract describes.
- `downloads.save` shows no dialog: accepted files land in `downloadsDir`.
- `navigator.clipboard.writeText` never touches the system clipboard; the text is kept for
  `clipboardText`. `readText` is always refused.

The page
- The skeleton's reset is the artifact-design skill's description of it; the platform's
  exact text is not published.
- Service workers are blocked. Each `openArtifact` starts with empty browser storage; a
  `reload()` keeps it, as relaunching the installed app would.
- WebGL runs on SwiftShader, so frame times mean nothing.
- The page can see the mock's binding (`__artifactMockCall`) and its data channel
  (`/__artifact-mock__/<token>/…`).
