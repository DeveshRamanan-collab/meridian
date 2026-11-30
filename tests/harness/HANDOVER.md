# Desktop stand-in and F0 feasibility page: handover (30 Nov 2026)

Unfinished work in progress, handed to the core-code thread. Delete this file when both
are done.

**State.** A helper agent wrote the stand-in for the artifact runtime under
`tests/harness/` (a host process that implements `desktop`, `sample`, `tts`, `dictation`
and `downloads` against a sandbox directory, a page-side bridge, and stub macOS commands)
and was stopped before it wrote any test for it and before it started the F0 page itself:
`spike/f0/` is empty. Everything type-checks. Nothing has been run. No report was
produced, so treat every file as unreviewed.

**Not yet reflected in the code** (found after the brief was written):
- The real scanner exists (`src/ingest/scanner.ts`, `HealthScanner` with `push(chunk)` and
  `finish()`), so the F0 scan benchmark can import it instead of a placeholder.
- The zip reader exists (`src/ingest/zip.ts`) and needs random access, so the F0 page
  should measure `File.slice()` reads and whole-file `fs.readFile` of a 30 to 40 MB zip.

The F0 page runs with full access on the user's Mac. Review it line by line before it is
published. The brief the agent was given follows, unedited. It is the specification.

---

You are building one self-contained part of **Meridian**, a Mac app delivered as a Claude artifact (a single published HTML page that the user installs as a desktop app from the Claude desktop app). Your part has two pieces: (A) a reusable **Playwright mock of the artifact runtime's desktop API**, so the whole project can be tested in headless Chromium on Linux, and (B) the **F0 feasibility test page**, a throwaway artifact the user will install and run once on his Mac to measure fourteen unknowns. I (the lead) will review your code line by line and publish the page myself, because it runs with full access to his files. You do not publish anything.

## Where things are

- Repository `/home/user/meridian` (TypeScript strict, ES modules, Node 22, esbuild, Vitest). Read `CLAUDE.md` first.
- `src/platform/contract/*.d.ts`: the artifact runtime's own type definitions (contract 0.2.99). **Read `desktop.d.ts`, `claude.d.ts`, `permissions.d.ts`, `sample.d.ts`, `downloads.d.ts`, `tts.d.ts` and `dictation.d.ts` in full before writing code.** They are the authority for every call, every error code and every rule about when a call may be made. Do not edit them.
- `PLAN.md` section 3 (line 107): the table of fourteen unknowns the page must settle, with why each matters. `NOTES.md` P1 to P3: platform facts already established.
- `docs/apple-export-format.md`: the shape of an Apple Health `export.zip` (you need it to build a small synthetic one for tests).
- Load the `artifact-design` and `artifact-capabilities` skills with the Skill tool before writing the page: they hold the page contract (no `<!doctype>`, `<html>`, `<head>` or `<body>` in the published file; `<title>` and `<style>` first; theme tokens for light and dark; a 16 px side gutter written with `max(16px, env(safe-area-inset-left, 0px))`; no CDN use at all here, inline everything; `alert/confirm/prompt` do nothing).
- Playwright and Chromium are pre-installed globally: `const { chromium } = require("playwright")` works from any directory (in ES modules use `createRequire`). Never run `playwright install` or `npm install playwright`.

**Your paths:** `tests/harness/**` (the mock), `spike/f0/**` (the page, its build script and its tests). `npm run f0` is already mapped to `node spike/f0/build.mjs`, and `npm run e2e` runs `spike/**/*.e2e.ts` and `tests/e2e/**/*.e2e.ts` through `vitest.e2e.config.ts`.

**Hard rules**
- Never read `/home/user/health-export/`, `/home/user/calibration/` or `/mnt/project-files/`: they hold a real person's health data. The page and the repository contain no personal data.
- Do not edit `package.json`, `tsconfig.json`, the vitest configs, `.gitignore`, `src/**` or anything outside your paths; do not add dependencies (`fflate` 0.8.2, `esbuild`, `typescript`, `vitest` are installed). If you need a change elsewhere, say so in your report.
- No git commands that write. I commit.
- Another agent is working in `tools/generate/` and I am working in `src/`. Run only your own tests, and `npx tsc --noEmit` only to check your own files.

## Piece A: the desktop mock (`tests/harness/`)

A module tests import to load a built artifact page in Chromium with a faithful stand-in for `window.claude`:

```ts
const artifact = await openArtifact({
  pagePath: "dist/meridian.html",          // the published fragment
  files: { "probe.bin": "dist/probe.bin" }, // supporting files served beside it
  home: tmpDir,                             // becomes "~" for the page
  desktop: { permissions: { "full-access": "grant" /* | "deny" | "unavailable" */, ... }, platform: "darwin" },
  sample: async (call) => ...,              // scripted Claude
  viewport, colorScheme,
});
artifact.page            // the Playwright Page
artifact.calls           // ordered log of every runtime call the page made
await artifact.clickMenu("File", "Import Export…");  // run a menu item's click handler
await artifact.clickTray("Import now"); await artifact.pressShortcut("Alt+Shift+M");
await artifact.close();
```

Requirements:
1. **Publishing skeleton.** Wrap the fragment exactly as the platform does (`<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"><style>…the small reset the artifact-design skill describes…</style></head><body>` + fragment + `</body></html>`) and serve it and the supporting files from a local HTTP server on a random port, so relative `fetch()` works. Refuse a fragment that contains its own doctype, html, head or body tags.
2. **`window.claude.use(name)`** defined before any page script (init script), resolving asynchronously (never during the script's first synchronous run), memoized, `null` for undeclared or unknown names. The set of declared capabilities comes from an option that mirrors the `capabilities` object given at publish time.
3. **`desktop`**, implemented from `desktop.d.ts` member by member: `install`, `permissions` (states per permission; a manifest tag in the page lists what is declared, anything undeclared is `EPERM`/`"unavailable"`; a call that needs a permission still at `"prompt"` asks, and the test's policy answers grant or deny), `fs` (every method; `~/` and relative paths resolve to the fake home; absolute paths are confined under a sandbox root so a test can never touch the real machine; Node error codes surface as `"CODE: detail"` messages; an optional configurable read cap that rejects `EFBIG`), `childProcess.exec` and `spawn` (real processes on this Linux machine with the fake home as `HOME` and cwd; stdout and stderr delivered as **string** chunks; `stdin`, `kill`, `exit`/`close`/`error` events, `timeout`, `input`, `truncated`; a `bin/` directory of stub scripts placed first on `PATH` for macOS-only commands such as `say`, `afconvert`, `hdiutil`, `fdesetup`, `security`, `osascript`, `ditto`, `mkfile`, `open`, `pbcopy`, each doing a minimal believable thing; use the real `unzip`, `sqlite3`, `shasum`, `curl`, `split` when present and stub them when not), `pty` (minimal), `shell` (record calls; `trashItem` moves into a `.Trash` under the fake home), `os`, `window` (record `setOptions`, emulate "options that differ reload the page", `getOptions`, `place`, `show`, `hide`, `getBounds`, `setBounds`, `print`), `Menu` (store the template, callable from the test), `app.dock`, `globalShortcut`, `notification`, `tray`, `screen`. Enforce the documented argument rules where cheap (accelerator needs Cmd or Ctrl in menus; notification body up to 300 characters; 32 shared slots → `EAGAIN`).
4. **`sample`**: a function with `.json` and `.limits`, driven by the test's handler. Support `onText` streaming (several updates, each with whole `text` and `delta`), `signal` (rejects `{code:"cancelled"}`), `tools` (the handler can ask for tool calls; the mock runs the page's `execute` and feeds results back, for a configurable maximum number of rounds), `model`/`effort`/`modelTier` echoed into `modelApplied`/`modelTierApplied` as configured, consent (first call asks; policy grant or deny → `not_granted`), the 256 KiB input cap (`prompt_too_large`), and a way for the handler to reject with any documented error code. Errors are plain objects `{code, message, text?}`.
5. **`tts`**, **`dictation`**, **`downloads`**, and the built-in **`permissions`**: enough to record calls and script outcomes (downloads writes accepted files into a folder the test can read; dictation can emit scripted partial and final phrases; tts resolves after a short delay and reports state changes).
6. Self-tests in `tests/harness/*.e2e.ts` that load a tiny fixture page and prove each area behaves as the `.d.ts` says, including the error paths. A short `tests/harness/README.md` explaining how to use it and listing every place where the mock is known to differ from the real runtime.

Keep the page-side shim and the Node side cleanly separated, typed, and free of anything specific to the F0 page: the main app's tests will use this for months.

## Piece B: the F0 page (`spike/f0/`)

A single page titled `<title>Meridian Lab</title>` (the installed app takes that name). `node spike/f0/build.mjs` writes `spike/f0/dist/meridian-lab.html` (the fragment) and `spike/f0/dist/f0-probe.bin` (1 MiB of deterministic bytes with a known checksum, published as a supporting file). Everything is inlined; workers start from Blob URLs holding bundled worker code.

It will be published with capabilities `{desktop: {}, sample: {}, tts: {}, dictation: {}, downloads: true}` and must carry this tag: `<script type="application/json" id="claude-artifacts-manifest">{"permissions": ["full-access","notifications","menu-bar","shortcuts"]}</script>`.

**How the user meets it.** He opens the link in the Claude desktop app, where the page shows one line of explanation and an "Install as app" button if `desktop.install.state()` is `"available"` (otherwise a sentence saying to use the artifact's menu). In the installed window it shows the list of tests, a path field prefilled with `~/Downloads/export.zip`, and three buttons: **Run all tests** (one click; the full-access prompt and the Claude consent prompt appear when first needed), **Test dictation** (its own button because `dictation.start()` must be called straight from a click with nothing awaited before it; listens about five seconds), and **Copy report**. Each test row shows waiting, running, passed, failed or skipped with its measured numbers in plain words. Nothing runs on load except harmless reads allowed without a prompt.

**Rules for the page**
- Every permission-needing call happens after a click, or after `desktop.permissions.state()` shows `"granted"`. Never bare on load.
- Each test is isolated: a failure or timeout (give every test a timeout) is recorded with its error code and message and the run continues. Nothing is fatal. A test that cannot run says why.
- After every test, rewrite the whole report to `~/Downloads/Meridian/f0-report.json` (create the folder), so a crash loses nothing. If file access was refused, the report still exists in the page for **Copy report**, and offer `downloads.save` as a second fallback.
- The report must not contain personal data: no file names from his folders, no host name, user name or home path, no values from his health export. Counts, sizes, timings, versions, booleans and error codes only. Element counts by XML element name and the number of distinct record types are fine; type names and source names are not.
- The page creates temporary files only inside one folder under `os.tmpdir()` and removes that folder at the end. In iCloud Drive it creates only `Meridian/f0-probe.txt` and removes that file. It never deletes or overwrites anything else. Commands are fixed strings or `spawn` with argument arrays; a path the user typed is only ever passed as an argument, never spliced into a shell string.
- On every load, if `full-access` already reads `"granted"`, append one line to `~/Downloads/Meridian/f0-launches.jsonl` with the time, `navigator.onLine` and the page's build id. This is how the offline-launch test (14) is observed: the page tells the user in one sentence to quit the app, turn Wi-Fi off, open it again, then turn Wi-Fi back on.
- Use `textContent` for everything that came from outside the page.

**The tests** (numbering follows PLAN.md section 3; record everything measured):
0. Environment: `os.platform/arch`, and from `os.info()` only `release`, `cpus`, `totalmem`; user agent, `hardwareConcurrency`, `deviceMemory`, device pixel ratio, screen size, measured display refresh rate (requestAnimationFrame over one second), `crossOriginIsolated`, presence of `SharedArrayBuffer`, `scheduler.yield`, `DecompressionStream`, `OffscreenCanvas`, `navigator.storage.estimate()`, every `desktop.permissions.state()`, `sample.limits()`, which capabilities resolved non-null, `window.getOptions()` and `getBounds()`.
1. Blob-URL Web Worker: starts, echoes, receives and returns a 64 MiB transferable buffer (time it), and reports from inside the worker whether `DecompressionStream`, `OffscreenCanvas`, `crypto.subtle` and nested workers exist.
2. `fs.readFile` size cap: in the temp folder create sparse files with `mkfile -n` (fall back to `dd`) of 1, 8, 32, 64, 128, 256, 512 and 1024 MiB; read each as bytes, timing it and recording MiB/s, and stop at the first failure (record its code) or the first read slower than 20 seconds. Also time `fs.readFile` of the user's export zip itself and `fs.stat` it. Also time writing a 64 MiB `Uint8Array` with `fs.writeFile` and appending 1,000 small lines with `appendFile`.
3. `childProcess.spawn` throughput: `unzip -p <zip> apple_health_export/export.xml` streamed to the page; record chunk count, average chunk size, total characters, MB/s, the count of U+FFFD characters, and whether re-encoding all chunks as UTF-8 gives exactly the uncompressed size the zip's central directory declares (this decides whether string chunks can carry the XML safely). Also `unzip -Z1` entry count and total uncompressed size, and a `cat` of a 64 MiB file of random bytes to see how binary data survives (compare a checksum).
3b. Scanner benchmark: read the zip with `fs.readFile`, hand the bytes to a Blob worker that inflates `export.xml` with fflate's streaming `Unzip` and feeds the chunks to `createScanBench()` from `spike/f0/scan-bench.ts`. Write that module yourself as a simple byte-level counter (elements by name; distinct `type=` values of `<Record>`; bytes; time). I will replace it with the real scanner, so keep its interface small: `push(chunk: Uint8Array): void` and `finish(): { bytes: number; elements: Record<string, number>; recordTypes: number; ms: number }`. Report inflate-only time and inflate-plus-scan time, in MB/s of XML. If test 2 showed the zip is over the read cap, split it with `split -b 8m` into the temp folder and read the parts instead, and say so.
4. Claude through `sample`: (a) a one-word prompt with `{model: "claude-fable-5-2", effort: "high", cache: false}`: record `modelApplied`, `modelTierApplied`, seconds to first text and total; (b) the same with `{modelTier: "complex"}`; (c) tool rounds: one tool `next_step` whose result says to call it again until it has been called 12 times, to count how many rounds the platform allows before it forces an answer; (d) a 150 KB prompt of generated filler lines (no real data) with a question whose answer can be checked (for example how many lines carry a marker), streamed, recording time to first text, total time, correctness and `truncated`; (e) `sample.json` returning a small object. Record every error code.
5. Storage persistence: write a marker with the launch count to OPFS, IndexedDB and localStorage; report what was found from earlier launches, and `navigator.storage.persisted()`/`persist()`.
6. Supporting file: `fetch("f0-probe.bin")`, check length and checksum, time it.
7. `sqlite3`: version; `-json` output; create a database in the temp folder, then query it with `-readonly -safe -json`; confirm `-safe` blocks `.shell` and that `-readonly` blocks a write; time importing a 200,000-row CSV with `.import`.
8. Mac commands, each with exit code, duration and a short sanitized result: `say -o <tmp>.aiff` (render to a file, do not speak aloud), the count of voices from `say -v ?`, `afconvert` to AAC, `hdiutil create` of a 4 MB encrypted APFS image with the passphrase given on stdin and never in arguments, then `hdiutil attach`/`detach` it, `fdesetup status`, the Keychain round trip through `security -i` with the commands on stdin (add a generic password for service `meridian-f0-probe`, read it back, delete it) recording whether any call stalled, `shasum -a 256`, `ditto -c -k` of the temp folder, `osascript -e 'return 1 + 1'`, `sw_vers`, `sysctl -n machdep.cpu.brand_string`, `pmset -g batt` (power source only).
9. `tts.speak` of one short sentence (after the click that started the run), `tts.voices()`; whether `dictation` resolved. The **Test dictation** button records state changes, partial and final phrase counts (not the words), and errors.
10. WebGL2: draw 200,000 triangles with per-vertex lighting for three seconds and record median and 1%-low frame times; then the same with an ID-buffer picking pass and one `readPixels` per frame; renderer string from `WEBGL_debug_renderer_info`; maximum texture size. Raw WebGL2, no library.
11. iCloud Drive: whether `~/Library/Mobile Documents/com~apple~CloudDocs` exists, the count (only) of its entries, write, read back and remove the probe file, timing each and recording any error code.
12. Not run on the Mac: show the row as "answered from the export" with a note that I fill in.
13. Network from a child process: `curl` to `https://api.anthropic.com/v1/models` with no key (record only the HTTP status and time; 401 means reachable), and `http://localhost:11434/api/tags` with a 2 second limit (record reachable or not).
14. Offline launch: explained above; the row shows how many launches are logged and how many were offline.
Extras in the same run: `Menu.setApplicationMenu` with a small menu that keeps `{role: "editMenu"}`, `tray.set` with a title, `notification.show`, `globalShortcut.register("Alt+Shift+M")` then unregister, `app.dock.setIcon` with a drawn 256 px icon and `setBadge`; record each outcome. Do **not** call `window.setOptions`.

**Design.** A calm, legible single column: this is a lab bench, not a product. Dark-first with a proper light theme, system font stack, one accent colour, a monospace face for measured values. It must read well at 400 px wide and at 1280 px. No emoji.

**Tests for the page** (`spike/f0/*.e2e.ts`, using your mock): build the page; load it; run all tests against a fake home containing a small synthetic `Downloads/export.zip` that you build in the test from the format doc (a few hundred records, with multi-byte characters in source names); assert that the report file is written, parses, contains a result for every test, contains none of the fake home's path, user name or file names, and that the temp folder is gone afterwards. Run it with the read cap set low to exercise the `split` path, with `full-access` denied to exercise the fallbacks, and with `sample` consent denied. Take a screenshot of the finished page in both themes at 1280×900 and at 400×800 into `spike/f0/screenshots/` and look at them yourself before reporting.

## Report back (this is all I will see)

What you built, file by file in one line each; the mock's API as signatures and its known differences from the real runtime; the test output quoted; anything in the `.d.ts` files you found ambiguous and how you resolved it; anything not finished; any change you need outside your paths. State plainly what you verified and what you did not.