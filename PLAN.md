# Meridian: final build plan

**A Mac-installed Claude artifact for weekly Apple Health exports, built with Claude Fable 5.2.**

Working name: **Meridian**. The body destination inside it is the **Atlas**, which carries over the name of your "Personal Health Atlas" brief. Status: plan only, nothing built. Written 30 November 2026 (Sydney). This version replaces the first plan (`meridian-build-plan.md`). It merges that plan with every feature in the Personal Health Atlas brief, adds a full-data mode for Claude, and gives Fable 5.2 a feature ledger, milestones and acceptance tests to build against.

---

## 0. How to use this document

**For Devesh.** Sections 1 and 2 are the decisions. Section 7 to 14 describe what you will see and touch. Section 29 is the feature ledger: every feature, what it needs, how it is built and how it is tested. Section 30 is the build order.

**For Fable 5.2.** This document is the specification. The acceptance tests in section 30 are the definition of done. The feature ledger in section 29 is the source of truth for scope: copy it into `FEATURES.md` in the repository on day one and keep its "State" column current. Where this document and the code disagree, the document wins unless `NOTES.md` records a decision to change it, with the reason. Section 31 has the `CLAUDE.md` content and the kickoff prompts.

**Numbering used throughout.**

| Prefix | Meaning | Count |
|---|---|---|
| `B1`–`B15` | Baseline feature groups from the brief (Import, Inventory, Reliable history and so on) | 15 |
| `A1`–`A100` | The brief's 100 advanced features, keeping the brief's numbers | 100 |
| `X1`–`X15` | The brief's 15 extensions | 15 |
| `M1`–`M18` | Features from the first Meridian plan that the brief does not cover, plus features new in this version | 18 |
| `F0`–`F9` | Build milestones (F0 is the feasibility spike; F9, a native companion, is optional) | 10 |

---

## 1. The short version

**What it is.** Meridian is a Claude artifact that you install as a Mac app from the Claude desktop app. Once a week you export your Apple Health data on your iPhone and AirDrop the `export.zip` to your Mac. Meridian notices it, imports it as a new snapshot of your whole history, shows you a receipt of exactly what changed (new records, revised old periods, possible removals, new data types), and opens on a weekly briefing. Nothing else is needed for a normal week: one AirDrop, one click, no new Claude conversation.

**Five destinations**, from the brief: **Week**, **Body** (the Atlas), **Timeline**, **What if?** and **Experiments**. Around them sit **Lab** (pattern tools), **Canvas** (a persistent comparison board), **Evidence** (data quality, sources, snapshots), **Log** (quick check-ins and notes), **Ask** (an overlay for questions) and **Settings**. One shared selection model connects all of them: brush Tuesday evening on a heart chart, click the left forearm on the body, or pick a cohort of days, and every panel in every destination focuses on the same evidence.

**The weekly briefing answers three questions**: what changed enough to investigate, what held up from earlier weeks, and what would be worth measuring next. Every sentence opens an evidence drawer with the chart, the denominator, the dates, the comparison, the sources and the method version. If the week has thin coverage or no meaningful change, the briefing says so plainly.

**Four rules shape every decision.**

1. **Local first, Claude fully informed.** Your health database lives on your Mac, in a vault you own, and works offline. You have said you are comfortable with Claude reading all of your data, so Claude gets everything that helps: the full week at fine resolution, months of daily features, raw records through read-only tools and SQL, and in the optional Pro lane your entire history in Fable 5.2's 1M-token context. A Transparency Ledger records every call and what it contained.
2. **The engine computes, Fable interprets.** Every number on screen comes from deterministic local code, or from a Claude-run computation that Meridian re-checks locally. Fable writes the story and must cite the engine's fact IDs or tool-result IDs. A sentence with a number that matches nothing it cites is removed before you see it.
3. **Evidence before prediction.** Exact arithmetic, recorded events, device estimates, calculated quantities, retrospective associations, experiment results and forecasts each have their own visual label (section 11.5). Forecasts appear only after rolling backtests beat a simple weekday baseline. An empty or thinly recorded region never looks healthy by default.
4. **The interface feels physical and instant.** Canvas and WebGL rendering, springs for motion, one time needle that scrubs every chart, a 3D body you can rotate and click, a week you can drag, and a keyboard shortcut for everything.

**Fable 5.2 does two jobs.** It is the *builder*: long agentic sessions in Claude Code with a 1M-token context, 128K-token outputs and screenshot-based self-review. It is also the *in-app analyst*: the artifact asks Claude on your Claude account through the artifact's `sample` capability (naming `claude-fable-5-2`), with page tools that reach every record; and, if you add an API key, a Pro lane reaches the full Claude API (1M context, code execution, programmatic tool calling, batch at half price).

**Build order.** F0 is a feasibility spike that settles fourteen unknowns on your Mac. F1 proves the weekly loop and the evidence system underneath everything. F2 builds one polished investigation (linked heart and sleep, event alignment, the body atlas, the fog journal) and Fable's briefing. F3 ships the What if? planner. F4 earns predictive features. F5 adds the pattern and experiment tools. F6 expands every data domain. F7 adds the workspace and integrations. F8 hardens, benchmarks and packages. An optional F9 adds a native iPhone and Watch companion. The brief's priority list (A71, A41, A53, A51, A5, A36, A8, A1, with A81, A83 and A87 underneath) is fully covered by F1 to F3.

### 1.1 What changed from the first plan

| Area | First plan | This plan | Why |
|---|---|---|---|
| Navigation | Pulse, River, Sleep, Heart, Training, Body, Lab | Week, Body (Atlas), Timeline, What if?, Experiments, plus Lab, Canvas, Evidence, Log, Ask | The brief's five destinations organise the app around questions, not data types. Sleep, Heart, Training and Body become lenses inside Timeline and Body. |
| Import | Watermark plus a 48-hour margin, skipping old records | Full snapshot reconciliation with per-bucket multiset digests, a receipt, review of ambiguous changes, atomic publish and rollback | Skipping old records cannot detect revised or removed history. The brief's snapshot semantics can, and the digest design keeps weekly imports fast. |
| Storage | Mutable monthly chunks | Content-addressed immutable chunks plus snapshot manifests | Makes the snapshot time machine (A84), reproducible bookmarks (A90) and rollback nearly free. |
| What Claude sees | A 20–60 KB summary dossier; raw data never sent | Full-data mode: the dossier plus the full week, 6 months of daily features, raw records via tools and SQL, and (Pro lane) the whole history | You said you are comfortable with Claude reading all of your data. More context gives better explanations. Validation stays, because accuracy still matters. |
| Briefing | Fable writes the debrief | A deterministic briefing renders first, offline, from checked values; Fable's richer version streams on top | Keeps the app useful offline and gives Fable's text a verified baseline to agree with. |
| Readiness score | Headline number on the home screen | Optional, labelled as a calculated quantity, off the headline | The brief puts evidence ahead of composite scores, and wearable validation research supports caution. |
| Forecasts | Two-week projections after 28 days | Only after rolling backtests beat a weekday median baseline, with a calibration report and an uncertainty fan that stops where skill ends | The brief's analysis gates. |
| New capabilities | | 3D body atlas, What if? planner with a constraint solver, personal experiments with locked outcomes, matched days and historical analogues, pattern search, coverage and duplicate inspectors, snapshot time machine, comparison canvas, check-in lanes, labs, routes, audio briefing, data dictionary | The brief. |

---

## 2. Decisions and their reasons

### 2.1 Platform: an installed Claude artifact, with a portable core

The brief recommends Tauri with a Rust importer and DuckDB, mainly because claude.ai's artifact storage has limits (100 MB or 25,000 saved documents, and 20 MB per uploaded file). Those limits apply to the artifact's **server-side** stores (`db` and `assets`). Meridian never uses them. The installed artifact's `desktop` capability, with the `full-access` permission, reads and writes files anywhere under your home folder and runs local commands, so the vault can be as large as your disk. That removes the brief's main objection, and keeps your original ask: an artifact you download onto your Mac.

What each option gives:

| Need from the brief | Installed artifact | Tauri app |
|---|---|---|
| Large-file access | `File.stream()` for dropped files; `desktop.fs` and `unzip`/`ditto` child processes for files on disk | Native |
| Durable history and backups | Vault under `~/Library/Application Support/Meridian`; encrypted backup images with `hdiutil` | Native |
| Fast streaming parser | Byte-level scanner in a Web Worker (targets 150–400 MB/s on Apple Silicon) | Rust (faster, but the gap is small next to unzip time) |
| SQL over everything | macOS's built-in `sqlite3` as a read-only "analyst mirror" | DuckDB |
| Calling Claude | Built in (`sample`), on your Claude plan, no API key | Needs an API key and its own billing |
| Voice, menus, tray, notifications, global hotkeys | Built in | Must be built |
| Offline launch | **Unknown** (F0 test 14) | Yes |
| Updates | Republish the artifact | Build, sign and notarise |
| Packaging | One HTML file plus supporting files, installed from the Claude desktop app | Xcode toolchain, signing identity |

**Decision.** Build Meridian as an installed artifact. Keep everything except the shell portable: `ingest/`, `store/`, `engine/`, `evidence/`, `planner/` and most of `ui/` talk to the outside world only through a `Platform` interface (files, processes, menus, notifications, Claude). If F0 shows that the installed artifact cannot launch offline, or cannot reach the throughput budgets, the same core is wrapped in a Tauri shell with a second `Platform` implementation, and the `sample` lane is replaced by the Pro lane. That decision is a gate at the end of F0, not a rewrite.

### 2.2 Full-data mode is the default

You wrote that you are not concerned about Claude reading all your data, and that Meridian should give Claude everything if it produces a better result. So Meridian ships with **full-data mode on** (section 24). In practice:

- The weekly briefing call carries the engine's checked facts plus the week's records at 5-minute resolution, every sleep interval, workout and log entry, and about six months of daily features, up to the `sample` input limit of 256 KiB.
- Ask and the briefing get read-only tools that reach any raw record, run any engine method and run read-only SQL across the whole vault.
- With an API key (the optional Pro lane), a **Deep Read** sends your entire history at daily resolution plus recent weeks at fine resolution in one 1M-token request; **Analyst sessions** let Fable run Python over uploaded tables, or call your local SQL from code with programmatic tool calling; and a **Read-through** processes every week of your history as a half-price batch, building a per-week journal Claude can consult forever.
- What still does not go: nothing is blocked by default. Two settings remain because they protect other people or the shareability of outputs, not your privacy from Claude: precise GPS coordinates are summarised to route shapes unless you turn on "Send precise routes", and exported or shared reports apply redaction.

Accuracy rules do not relax. Claude can read everything, but numbers you see are still checked.

### 2.3 Other decisions

| Decision | Choice | Reason |
|---|---|---|
| Time zone and week | Display in Australia/Sydney by default; weeks start on Monday; raw offsets always kept | Your brief. Travel and daylight saving are handled per record (section 18). |
| Overnight sleep | A sleep session belongs to the date you woke up; naps are separate episodes; the rule is a visible, changeable setting (A16) | Matches how people think about "last night". |
| Real data during the build | Synthetic fixtures in the repository. Your real export stays outside the repository, but Claude may read it locally for a calibration step (section 31.7) | Real exports have quirks no fixture predicts. You have consented to Claude reading the data; git history and the published page must still never contain it. |
| UI stack | TypeScript, Preact with signals, in-house Canvas2D chart kit, WebGL2 and Three.js for the Atlas and dense layers, Vite single-file build | Fine-grained updates for 60–120 fps scrubbing; no CDN dependency, so it runs offline. |
| Statistics | Deterministic, versioned, in a worker; every result stamped with snapshot, method and importer versions | Reproducibility (A87, A90). |
| Clinical safety | Wellness tool, not a medical device. No diagnoses, no dose suggestions, no calorie-driven weight forecasts, no organ-function inference from indirect measurements; medication timelines display only what you logged | The brief and the 2026 Apple Watch validation review. |

---

## 3. What is verified and what F0 must test

**Verified from documentation (30 Nov 2026):** Claude Fable 5.2's specifications, API features, behaviors and prices (Anthropic's "What's new in Claude Fable 5.2", "Prompting Claude Fable 5.2", the features overview and the vision page); the artifact runtime contract 0.2.99 type definitions (`desktop`, `sample`, `tts`, `dictation`, `downloads`, `mcp` and the rest); the Files API's 500 MB per-file limit; code execution `code_execution_20260521` and programmatic tool calling (which needs `code_execution_20260120` or later); the Apple Health export layout.

**Claims from the brief that this plan relies on but did not independently re-check:** the Fable 5.2 release date (9 November 2026) and its vendor-reported benchmark scores; the 2026 Apple Watch validation review's findings (82 studies, 14 metrics). The plan's design rules (personal ranges, no calorie-driven weight forecasts) are sensible even if those details differ.

**Found while checking the brief:** an Apple Community thread reports that the Health export does not include State of Mind (logged emotions and moods). Meridian therefore cannot rely on State of Mind for check-ins; F0 test 12 confirms this on your export, and section 23 gives other check-in lanes.

**Unknowns F0 settles on your Mac**, each with the fallback if the answer is bad:

| # | Unknown | Why it matters | Fallback |
|---|---|---|---|
| 1 | Web Workers created from Blob URLs run in the installed window | All parsing and statistics run off the main thread | Time-sliced main-thread parsing with `scheduler.yield()` |
| 2 | `desktop.fs.readFile` size cap (`EFBIG` exists; the number is undocumented) | Reading `export.zip` from Downloads without a drop | Stream through `unzip -p` (test 3), or ask you to drop the file |
| 3 | `childProcess.spawn` stdout throughput (chunks arrive as strings) | Native unzip lane for auto-import | In-page lane only |
| 4 | `sample` with `model: "claude-fable-5-2"`: does `modelApplied` confirm Fable on your plan; how many tool rounds "a handful" means in practice; how much usage a full-data briefing costs | The intelligence layer targets Fable 5.2 | `modelTier: "complex"`; smaller payloads; the Pro lane |
| 5 | OPFS and IndexedDB persistence in the installed window | Storage fallback without `full-access` | Memory only, with re-import |
| 6 | Fetching a published supporting file (a `.glb` mesh) from the page | 3D Atlas tier 2 meshes | Inline a compressed mesh as base64 within the 16 MB page limit |
| 7 | `/usr/bin/sqlite3` version, `-json`, `-readonly` and `-safe` flags | The analyst mirror and Claude's `run_sql` tool | Meridian's own query language only (section 17.6) |
| 8 | `say`, `afconvert`, `hdiutil`, `fdesetup status`, `security`, `shasum`, `ditto`, `osascript` all run from the artifact without prompts that block | Offline voice, encrypted volumes and backups, FileVault check, Keychain, digests, Apple Calendar | Feature hidden, with a plain explanation |
| 9 | `tts` and `dictation` inside the installed window (dictation is documented for the desktop app's main window) | Listening and voice questions | `say` for speech; typing for questions |
| 10 | Three.js and WebGL2 performance in the installed window: a 200k-triangle body at 120 fps with picking | The Atlas | Lower tier mesh; 2.5D fallback |
| 11 | Reading `~/Library/Mobile Documents/com~apple~CloudDocs/` (iCloud Drive) with `desktop.fs` (macOS may prompt or block) | Check-in inbox and auto-import from iCloud Drive | Downloads folder only |
| 12 | Whether symptoms logged with the Shortcuts "Log Health Sample" action (for example Fatigue or Headache, with severity) appear in `export.xml`, and whether that shortcut runs on Apple Watch; confirm State of Mind is absent | Watch check-ins with no extra app | iPhone shortcut that appends to an iCloud Drive file; in-app logging on the Mac; the Swift companion (X2) |
| 13 | `curl` from a child process reaches `api.anthropic.com` (Pro lane) and `localhost:11434` (optional local model) | Pro lane and offline assistant | Pro lane unavailable; offline grammar only |
| 14 | Whether the installed artifact launches with no network | The brief wants offline use after the first import | Tauri shell around the same core (section 2.1 gate) |

---

## 4. Claude Fable 5.2: every capability, and how Meridian uses it

Fable 5.2 reaches Meridian through three different doors, and each door exposes a different subset of the model. The tables mark each capability with where it applies:

- **B (build time):** you and Fable 5.2 building the app, usually in Claude Code.
- **R (runtime, `sample`):** the installed artifact asking Claude through the artifact runtime, on your Claude plan. This is the default intelligence path. It needs no API key, but it only exposes a narrow surface: a prompt in, text or JSON out, page tools, images, and effort `low`/`medium`/`high`.
- **P (runtime, Pro lane):** an optional mode, switched on by adding your own API key, where the installed app calls the Claude API directly through a `curl` child process. This unlocks the full API surface (1M-token requests, code execution, programmatic tool calling, batch, the memory tool) at API prices, billed to the API rather than your Claude plan.

### 4.1 Model fundamentals

| Capability | What it is | How Meridian uses it | Where |
|---|---|---|---|
| Model and positioning | `claude-fable-5-2`. Anthropic's most capable widely released model, built for demanding reasoning and long-horizon agentic work. Succeeds Fable 5.1 at a lower price. | The builder for hard parts (parser, engine, interaction kit) and the reasoning model for weekly briefings and open questions. | B, R, P |
| 1M-token context window | The default and the maximum. | B: the whole spec, the codebase, test output and screenshots fit in one session. P: the Deep Read sends your whole history at daily resolution (about 3,650 rows by 80 columns for ten years, roughly half a million tokens) plus recent weeks at 5-minute resolution in one request (section 24.5). R is capped far lower by `sample` (256 KiB of text per call), so R reaches the rest through tools. | B, P (R capped) |
| 128K output tokens per request | Large single responses. Needs streaming at that size on the API. | B: Fable can write a complete module, or a full synthetic data generator, in one pass. P: long-form annual reviews. | B, P |
| Adaptive thinking, always on | Fable decides how much to think. `thinking: {type: "disabled"}` and `budget_tokens` both return a 400 error. | Plan for thinking latency on every Fable call. Use the quick tier (not Fable) for snappy micro-copy. | B, R, P |
| Effort: `low`, `medium`, `high` (default), `xhigh`, `max` | The main dial for depth, latency and token spend. Most capability gain is already present at `high`. In Anthropic's testing, Fable 5.2 at `low` scored close to Fable 5.1 at higher levels. | B: `high` by default, `xhigh` only for the parser and engine where a gain is measured. R: `sample` accepts `low`/`medium`/`high` only. Briefing at `high`, Ask at `medium`, chart explain at `low`. | B, R (3 levels), P (all 5) |
| Per-message effort (beta) | A `role: "system"` message with `output_config: {effort}` changes effort for later turns without breaking the prompt cache. | P: the Ask conversation raises effort for "think harder" turns and lowers it for quick follow-ups. | P |
| Thinking display: `omitted` (default), `summarized`, `updates` (beta) | The raw chain of thought is never returned. `summarized` gives a readable summary; `updates` returns short progress notes between tool calls. | P: a collapsible "how Meridian got here" ribbon under each answer, built from summarized thinking. R has no thinking output, so the app shows its own real progress from tool calls instead. | P |
| Progress updates between tool calls | Short notes the model writes before each tool call, returned as thinking blocks. | P: live status line during agentic deep dives. | B, P |
| Preserved thinking and the prefix check | Each thinking block is bound to the system prompt, tools and history that came before it. On Fable 5.2 the check is enforced for every account: editing an earlier turn returns a 400 error. | P: the long-running Ask conversation keeps `system` and `tools` frozen and only appends. New data is announced with mid-conversation system messages, never by editing history. | P |
| Model-bound and account-bound thinking | No earlier model reads Fable 5.2's thinking blocks. Blocks only work in the account that made them. | P: if a refusal falls back to Opus, the next turns run without Fable's reasoning, which costs more. Keep one model per conversation. | P |
| Tokenizer | The tokenizer introduced with Opus 4.7. | Use token counting on the API to size dossiers. | P |
| Knowledge cutoff | June 2026. | Fable knows general physiology and the research on HRV, sleep and training load up to that date. It must not be treated as a current literature source without web search. | R, P |
| High-resolution vision | Up to 2,576 px on the long edge and about 4,784 visual tokens per image, automatic on this model. Trained to crop, zoom and verify on dense images. | B: Fable reviews full-resolution screenshots of every view to check alignment, contrast and motion frames. R: the app sends rendered chart images for "explain this chart" (the `sample` capability downsizes them to about 1.2 megapixels). | B, R, P |
| Multilingual | Strong performance across many languages. | Localized briefings later, without separate prompts per language. | R, P |
| Pricing | $8 / $40 per million input / output tokens. Cache writes $10 (5-minute) or $16 (1-hour); cache reads $0.20. Batch $4 / $20. Fast mode $16 / $80. | Only relevant to the Pro lane and to Claude Code usage. In R, calls draw on your Claude plan's usage. Cost estimates for each Pro lane job are in section 24.9. | B, P |
| Rate limits | Fable 5.2 has its own rate-limit pool. | Pro lane: back off on 429 and show it. | P |
| Data retention | A Covered Model: requires 30-day data retention and is not available under legacy zero data retention. | In full-data mode your records do reach Claude, so this retention applies to them. Stated once in onboarding and in the Transparency Ledger; you have accepted it. | R, P |
| Safety classifiers and refusals | A declined request returns HTTP 200 with `stop_reason: "refusal"` and a category (`cyber`, `bio`, `frontier_llm`, `reasoning_extraction`, `general_harms`). Server-side fallback (beta) can retry on Opus 4.8 or Opus 5. | Personal wellness analytics should rarely trigger these, but every call handles `refused` without crashing. Prompts never ask Fable to "show its reasoning" in the answer text, which invites `reasoning_extraction` declines. P: enable `fallbacks: "default"`. | R, P |
| No prefill, no sampling parameters, no forced tool choice | Assistant prefill, `temperature`/`top_p`/`top_k`, and `tool_choice` of `any` or `tool` all return 400 errors. | Output shape comes from structured outputs (P) or `sample.json` plus local validation (R). Tool use is steered by the prompt with `tool_choice: auto`. | P |
| Fast mode | Up to 2.5 times more output tokens per second on Messages API requests, at premium prices. | P: optional for interactive chat. R: `sample` has `fast: "auto"`, which the platform applies when it costs you nothing extra. | R (auto), P |

### 4.2 API features

| Feature | What it is | How Meridian uses it | Where |
|---|---|---|---|
| Custom tools | Tools you define with a name, description and JSON Schema; your code runs them. | R: Ask and the briefing give Fable read-only page functions that reach every record (`get_records`, `run_sql`, `run_method`, `get_night`, `render_chart` and others in section 24.4). The engine runs them locally and returns results under 32 KB. | R, P |
| Parallel tool use | Several tool calls in one turn. | R: `sample` runs concurrent tool calls in one round, so "compare sleep, HRV and resting HR" is one round, not three. | R, P |
| Strict tool use and JSON structured outputs | Guaranteed schema-valid tool inputs or response JSON. | P: briefing cards come back schema-valid. R: `sample.json` parses tolerantly, so the app validates every field itself. | P |
| Streaming and fine-grained tool streaming | Incremental text and tool input. | R: `onText` streams the answer into the UI as it is written. P: stream briefing cards one by one. | R, P |
| Prompt caching | 5-minute and 1-hour caches, automatic caching, 512-token minimum, cache diagnostics. | P: the stable instructions and your long-term baseline profile stay cached across a session. R: `sample` has its own answer cache (up to 24 hours), used for the weekly briefing. | R (answer cache), P |
| Mid-conversation system messages | Add an instruction partway through a conversation without editing the cached prefix. Turn-scoped messages (`clear_at: "next_user_message"`, beta) apply for one turn only. | P: "A new week of data arrived on 30 Nov" goes in as a system message, so the months-long Ask conversation keeps its cache and its thinking. | P |
| Mid-conversation tool changes (beta) | Add or remove tools in a system message instead of editing `tools`. | P: when a new data type appears (for example a new sleep metric after a watchOS update), add a tool for it without breaking the prefix check. | P |
| Compaction | Threshold compaction (beta), and on-demand compaction (beta `compact-2026-09-04`) with keep-tail and background modes. | P: the Ask conversation can run for a year; older weeks compact into a summary while the last few weeks stay word for word. | P |
| Context editing | Clears old tool results or thinking blocks. | P: drop bulky old tool results from deep-dive sessions. | P |
| Message threads (beta) | The API keeps the conversation briefly so each request sends only new messages. Faster time to first token. Not compatible with compaction. Not eligible for zero data retention. | P: optional for fast interactive chat sessions. | P |
| Task budgets (beta) | Tells the model how many tokens it has for a whole agentic loop so it paces itself. Minimum 20,000. | P: cap the cost of a "deep dive into my last 90 days" run. | P |
| Memory tool | Claude reads and writes memory files; your code supplies the storage. | P: the memory backend writes to the local vault on your disk, so Fable keeps notes about your goals and past findings without any cloud storage. | P |
| Code execution tool (`code_execution_20260521`) | Python and Bash in an Anthropic-hosted sandbox. | P: Analyst sessions (section 24.6). Fable runs Python over the uploaded daily table, events, logs and 5-minute pyramids, and over raw records for the periods it asks for. Results are re-checked locally before they are shown as verified. | P |
| Programmatic tool calling | Claude calls your tools from code inside code execution; intermediate results go to the running code, not into the context. Needs `code_execution_20260120` or later. | P: Fable's Python can call Meridian's local `run_sql` and engine tools in a loop (40 metrics, 200 lags) without uploading raw tables, and only the filtered result enters its context. | P |
| Files API | Upload once, reference by `file_id`. 500 MB per file. | P: upload the week's analyst tables once and reuse them across an Analyst session; large tables split by year. | P |
| Citations and search result blocks | Claude cites the exact passages that support each claim. | P: each engine fact and each tool result is sent as a search result block, so citations map back to fact and result IDs natively. R: the same idea is emulated with `[f:...]` and `[r:...]` tokens and a local validator (section 20.4). | R (emulated), P |
| PDF support | Reads text, charts and tables in PDFs. | Lab reports become entries in the Lab trend notebook (X10) after you confirm each value. P sends the PDF; R renders pages to images with pdf.js and sends those. | R (as images), P |
| Web search and web fetch (`_20260209`, dynamic filtering) | Current information with citations, with domain allow lists. | P, opt-in: "What does research say about this?" limited to domains such as `nih.gov` and `pubmed.ncbi.nlm.nih.gov`. The artifact page itself cannot reach the network. | P |
| Advisor tool (beta) | A faster executor model consults a more capable advisor mid-generation. A Fable 5.2 executor needs a Fable 5.2 advisor; every executor model accepts Fable 5.2 as advisor. Advice comes back encrypted. | P: a cheaper, faster executor (for example Sonnet 5.5) runs the chat and consults Fable 5.2 only for hard planning. | P |
| Batch processing | Asynchronous requests at half price; results kept for retrieval later; up to 300K output tokens per request with the `output-300k-2026-03-24` beta. | P: the Read-through (one request per historical week, section 24.7) and the weekly Deep Read run as batches at $4 / $20. Results are collected the next time Meridian is open, so nothing depends on the app staying awake. | P |
| Token counting and Models API | Count tokens before sending; discover each model's limits and capabilities. | P: size dossiers before sending; check that the model is available. | P |
| Agent Skills | Reusable instruction packages, including Anthropic's pre-built PowerPoint, Excel, Word and PDF skills. | B: a "Meridian design system" skill and an "Apple Health schema" skill keep Fable consistent across sessions. P: generate a doctor-visit PDF or a spreadsheet export server-side. | B, P |
| MCP connector | Remote MCP servers from the API. | Not needed. The artifact's own `mcp` capability reaches your claude.ai connectors directly (section 5). | (none) |
| Computer use toolset (`computer_toolset_20260801`) and browser use | Screenshot, mouse and keyboard control. The older `computer_20251124` tool returns a 400 error on Fable 5.2 outside Amazon Bedrock. | B: automated QA of the installed Mac app (open, import a synthetic export, walk every view, screenshot). | B |
| Managed Agents | Anthropic-hosted agent loop and sandbox, with scheduled deployments. | Not needed. Every import passes through your Mac, and batch covers long unattended jobs. | (none) |
| Data residency (`inference_geo`) | Choose where inference runs. | P: optional setting in the Pro lane. | P |
| Apple Foundation Models Swift package | Makes Claude available as a model inside Apple's Foundation Models framework. | Not used by the artifact. Relevant only if Meridian ever becomes a native Swift app. | (future) |

### 4.3 Fable 5.2 behaviors to design around

These come from Anthropic's "Prompting Claude Fable 5.2" guide. They matter twice: in how you prompt Fable while building, and in how Meridian prompts Fable at runtime.

| Behavior | What Anthropic observed | What Meridian does |
|---|---|---|
| Lines asking for less thinking are ignored at `medium` and above | At `high` and above it thinks before almost every reply, even a greeting. | Never write "answer quickly" in prompts. Route quick work to the quick tier or `low` effort instead. |
| Turns can end before the work is done | On long tasks it may stop with a list of what remains or an offer to continue, more often at `low`/`medium`. A "Finishing work" prompt block roughly halved such endings, at about 30% more output tokens. | Build sessions include the Finishing-work block. Runtime calls are short and single-purpose, so this matters less there. |
| Code ownership changes how it edits | Without an ownership statement it adds to existing structure and reports nearby problems instead of fixing them. With "You are the owner and long-term maintainer of this codebase, and its design is up to you," it restructures more, at about 1.7 to 1.8 times the output tokens, and sometimes changes behavior nobody asked for. | Put the ownership sentence in the repo's `CLAUDE.md`, and review diffs, not only summaries. |
| Long tool-call runs can be quiet | It may make many tool calls with little user-facing text. | B: ask for an opening line, brief updates and a closing recap. R: the app shows its own progress from inside each tool's `execute`. |
| Delegation depends on the harness | Where prompts invite subagents it delegates readily; at `xhigh`/`max` it uses subagents to review its own work. Subagents can be a large share of cost. | Use subagents deliberately for parallel workstreams and fresh-context review, with cost stated in the instruction. |
| Caution piles up | Accumulated "never" rules in notes and memory make it ask for approvals it doesn't need. | Keep the build notes short; write exceptions into rules; prune old cautions. |
| Style rules are followed closely | A hard rule like "20 words per sentence" makes prose choppy. | The briefing prompt describes the reader, not word limits. |
| Readable reports need a reader model | A "Communicating clearly" block (write for an intelligent, low-context reader) made reports less dense. | The briefing prompt includes a version of that block. |
| Give the reason, not just the request | It connects the task to relevant information better when it knows why. | Every runtime prompt starts with who you are, what you are trying to achieve, and what the output is for. |
| Ground progress claims | Requiring claims to be checked against tool results nearly eliminated fabricated status reports (Fable 5.1 guidance). | B: phase reports must quote test output. R: the fact-ID validator does the same for insights. |
| Self-verification works best with fresh eyes | Separate fresh-context verifier subagents outperform self-critique. | Each build phase ends with a verifier subagent checking against this plan. |
| Prescriptive old-style prompts reduce quality | State the goal and constraints, not every step. | This plan gives goals, constraints and acceptance criteria. It does not script keystrokes. |
| It uses a memory surface well | A plain notes file, with one lesson per entry, improved later sessions. | A `NOTES.md` decision log in the repo, which Fable updates as it learns. |
| Whole-file rewrites | It may rewrite a whole file where a targeted edit would do (Fable 5.1 guidance). | `CLAUDE.md` asks for targeted edits for small and medium changes. |

### 4.4 Fable inside the artifact: exactly what `sample` allows

This is the default intelligence path, so its limits shape the AI design.

- **Model choice.** `model: "claude-fable-5-2"` answers if you could pick it in Claude's chat; otherwise the call silently runs on `modelTier` instead. `result.modelApplied` says whether Fable answered. Tiers are `quick` (fastest, no thinking first), `default` and `complex` (most capable).
- **Effort.** `low`, `medium` or `high` only.
- **Input.** A prompt string or a short list of user/assistant turns, at most 256 KiB of text. There is no page-controlled system prompt: instructions go in a leading user turn. Each call is memoryless.
- **Output.** `sample()` returns text; `sample.json()` parses the reply tolerantly into one JSON value, without schema validation. `truncated: true` means it hit a length or time limit.
- **Streaming.** `onText({text, delta})` delivers the whole answer so far, a few times a second.
- **Cancel.** A new `AbortController` per call; Stop rejects with `cancelled` and stops billing for the rest.
- **Tools.** Page functions with name, description (1 KB max) and input schema (4 KB max). Each result is at most 32 KB. The platform allows "a handful" of rounds. Each round re-reads everything so far and is a separate paid request. Each `execute` aborts after 150 seconds. Calls with tools are never cached.
- **Images.** Declared with `capabilities: {sample: {images: true}}`. JPEG, PNG, WebP or GIF blobs, downsized to about 1.2 megapixels.
- **Timing.** First text on `default`/`complex` usually takes 5 to 60 seconds; a three-round tool call commonly takes 30 to 90 seconds; each round is capped around five minutes.
- **Caching.** On by default for 5 minutes, configurable up to 24 hours, with a `refresh` option. Pass `cache: false` for chat turns and "Regenerate".
- **Consent and cost.** The first call in a view asks you to allow it. Calls spend your own Claude usage. A flood returns `rate_limited`. Never call from a loop or timer.
- **Errors.** One rejected object `{code, message, text?}`. Codes to handle: `not_granted`, `sampling_disabled`, `rate_limited`, `refused`, `invalid_json`, `prompt_too_large`, `upstream_error`, `cancelled`, `tools_unavailable`, `images_unavailable`, and the rest in the type definition.
- **No network.** The page cannot fetch URLs. Claude in `sample` cannot browse either.

---

## 5. Claude artifact and macOS capabilities: everything relevant

An artifact declares runtime capabilities when it is published. Meridian declares the smallest set that delivers the experience, and deliberately avoids every capability that would put health data on a server.

### 5.1 Capabilities Meridian declares

| Capability | What it gives | How Meridian uses it |
|---|---|---|
| `desktop` → `install` | "Install as app" from the Claude desktop app. Outside the installed window, only `install.state()` and `install.request()` exist. | In the browser or the artifact panel, Meridian shows an "Install Meridian for Mac" button when `install.state()` reads `"available"`. |
| `desktop` → `window` | Electron-style window options: hidden inset title bar, traffic-light position, drag strip height, vibrancy (macOS translucent materials), size limits, background color. `place()` moves or resizes without reload. `print()` opens the system print dialog. Frameless, transparent and always-on-top need the `overlay` permission. Changing options rebuilds the window and reloads the page, so the page must always pass the same options. | A translucent, title-bar-less window with `vibrancy: "under-window"`; the top 44 px drags the window. `print()` produces PDF reports. |
| `desktop` → `Menu` | The macOS menu bar (after a first menu Claude builds itself) with accelerators that must include Command or Control, and context menus at the pointer. Keep `{role: "editMenu"}` so copy and paste work. | Full menu bar with `⌘` shortcuts (section 13). Right-click on any chart opens a native context menu (Compare, Tag, Ask, Export). |
| `desktop` → `app.dock` | Set the Dock icon from a canvas-drawn PNG (16 to 1024 px, under 256 KB). Badge text up to 24 characters while running from the Dock. Progress and Dock menus are accepted but not shown yet. | A canvas-drawn Meridian glyph. The badge reads "NEW" when an unread briefing is waiting. |
| `desktop` → `fs` (needs `full-access`) | Read, write, append, list, stat, mkdir, rename and copy files under your home folder. `readFile` returns bytes or text and has an undocumented size cap. `writeFile` and `rename` replace without warning. | The vault under `~/Library/Application Support/Meridian/`. Polling `~/Downloads` and an iCloud Drive inbox for exports and check-ins. Backups. |
| `desktop` → `childProcess`, `pty` (need `full-access`) | `exec` (buffered, with `timeout`, `input` and a `truncated` flag) and `spawn` (streaming string chunks, `stdin.write` of strings). Each running process takes one of 32 shared slots. | The built-in macOS tools in section 5.2. Fixed commands with argument arrays only. |
| `desktop` → `shell` (needs `full-access`) | Open a document in its app, reveal in Finder, move to Trash. | "Reveal vault in Finder", and moving old processed exports to the Trash (never `rm`). |
| `desktop` → `os` | Platform and architecture without permission; host info with `full-access`. | Picks Apple Silicon performance defaults. |
| `desktop` → `globalShortcut` (needs `shortcuts`) | System-wide hotkeys: two or more modifiers plus a key. | `⌥⇧M` brings Meridian forward with the command palette open, from any app. |
| `desktop` → `notification` (needs `notifications`) | Plain-text notifications up to 300 characters. No click handler. | "New Health export found in Downloads", "Your week is ready", the Sunday export reminder. |
| `desktop` → `tray` (needs `menu-bar`) | An item at the right of the macOS menu bar: template icon, title up to 30 characters, tooltip, and a menu. Removed when the page reloads, so set it on every load. | Title like `HRV 64↑ · Sleep 7.4h`. Menu: this week's headline numbers, Open, Import latest export, Quick log, Listen to briefing. |
| `desktop` → `screen` and overlay window options (need `overlay`) | Cursor position across the screen, display list, click-through windows, visible on all Spaces. | Optional Widget mode (F7): a small translucent orb that floats above other windows, and the quick-log overlay (section 23.2). |
| `desktop` → `permissions` | `state()`, `request()` and `manage()` for the five desktop permissions. A "Don't allow" is permanent for every version. | Each permission is asked for only when you first use its feature, from a click. A Permissions button opens `manage()` when something reads `"denied"`. |
| `sample` (with `images: true`) | Ask Claude from the page (section 4.4). | The default intelligence lane (section 24). |
| `tts` | Speaks plain text in a Claude voice (`buttery`, `airy`, `glassy`, `rounded`), up to 2,000 characters per `speak()` call, rate 0.7 to 1.5, multi-line readings with `onLine` and `onPosition` events, pause and resume. Not in Safari or the mobile apps; check it in the installed window in F0. | The private weekly audio briefing (X13): each finding is a line, and `onLine` opens its chart as it is spoken. `say` is the offline fallback. |
| `dictation` | Speech to text with live partial results. Start must be called directly from a click or key press. Offered in a Chromium browser tab and in the Claude desktop app's main window, so it may be unavailable in the installed app's own window: check in F0 and hide the mic when it is. | Ask by voice; dictated notes in Log. |
| `downloads` | Offer a generated file to save, with a confirmation the viewer may decline. | CSV, JSON and data-dictionary exports when running outside the desktop app (inside it, `fs` and `print()` cover this). |
| `mcp` (optional, F7) | Calls your claude.ai connectors with your credentials. Each server must name the exact tools the page calls. Only in the Claude app for local servers. | Google Calendar (fixed commitments for What if?, class and shift categories for context, X3) and AccuWeather (daily weather, X7), both of which are connected to your account. Tool names and arguments are read from each connector at build time, never guessed. |
| `permissions` (built in) | Reads and requests artifact-level permission states without declaring anything. | One "Permissions" panel in Settings. |

### 5.2 Built-in macOS tools Meridian calls (through `childProcess`, needs `full-access`)

Every one ships with macOS, so nothing has to be installed. Each is called with a fixed command and an argument array, never a shell string built from file names.

| Tool | What Meridian uses it for | Notes |
|---|---|---|
| `unzip -p` / `ditto -x -k` | Streaming `export.xml` out of a zip found on disk (auto-import lane B) | F0 test 3 measures throughput |
| `shasum -a 256` | The archive digest of an export file on disk (the snapshot's identity) | For dropped files, a streaming JS SHA-256 is used instead |
| `sqlite3 -readonly -safe -json` | The analyst mirror: read-only SQL for Claude's `run_sql` tool and the SQL view in Lab | `-safe` blocks `ATTACH`, shell escapes and extension loading |
| `security` | Storing and reading the Pro lane API key and the vault encryption passphrase in the macOS Keychain | Never written to the vault or the page |
| `curl` | The Pro lane (Claude API), optional Open-Meteo weather (X7), optional local model at `localhost:11434` | The page itself has no network |
| `say`, `afconvert` | Offline speech for the audio briefing; exporting it as an `.m4a` with chapter markers | Used when `tts` is unavailable or you choose an offline voice |
| `fdesetup status` | Checking that FileVault protects the disk the vault is on (B13) | Read-only, no admin rights needed |
| `hdiutil` | Creating and mounting an AES-256 encrypted sparse bundle for the vault when FileVault is off; encrypted backup images | Passphrase passed on stdin from the Keychain |
| `osascript -l JavaScript` | Optional read-only Apple Calendar access (X3), which triggers macOS's own Automation prompt | ICS file import is the no-permission alternative |
| `open`, `mdfind` | Opening an exported report in Preview; finding the newest `export*.zip` quickly | |
| `shortcuts run` | Optional: running your own Shortcut from Meridian (for example, one that shares the briefing) | Only shortcuts you name |

### 5.3 Capabilities Meridian deliberately does not declare

| Capability | Why not |
|---|---|
| `db` | Stores rows on Anthropic's servers under the artifact's sharing rules, so anyone given access to the artifact could be granted the data. Capped at 100 MB or 25,000 documents. The local vault has neither problem. |
| `assets` | Uploads files to the artifact's server-side store (20 MiB each). Same reasons. |
| `artifact` (self-republish) | Saves state by republishing the page. Anyone the artifact is shared with could read the data in it. |
| `room`, `comments`, `user` | Multi-viewer features with no use in a single-person health vault. |
| `files` | Reads a Claude Code project's files. Not needed at runtime. |

A consequence worth stating plainly: the published HTML contains code and synthetic demo data only, never your data. If you ever share the artifact link, the recipient gets an empty Meridian with a demo mode, not your health history. Full-data mode sends your data to Claude for analysis; it never puts it in the artifact.

### 5.4 Web platform features and supporting files

Inside the app window, with no capability needed (verify each in F0): Web Workers, `OffscreenCanvas`, WebGL2, the View Transitions API, Web Audio, `navigator.clipboard.writeText()` after a click, the `paste` event, `document.visibilityState`, and the File System API for drag and drop (`File.stream()`, `webkitGetAsEntry()` for dropped folders).

Supporting files published next to the page (F0 test 6): Atlas meshes as `.glb` (meshopt-compressed), the pdf.js worker, and the bundled offline font for the print stylesheet if one is needed. The page fetches them by relative path and caches them in the vault after the first load, so later launches do not depend on the network.

### 5.5 Platform constraints to respect

- The page has no network access. Only scripts from cdnjs, jsDelivr, unpkg, the Tailwind CDN or code.jquery.com, and stylesheets from Google Fonts, may load. Meridian bundles everything inline instead, so it also works offline.
- Pinned versions only, for any external script (for example `fflate@0.8.2`, not `fflate@latest`).
- The published page has a 16 MB limit; each supporting file may be up to 16 MB (text) or 15 MB (binary). Target a page under 4 MB, with Atlas meshes and the pdf.js worker as supporting files loaded on demand (F0 test 6).
- `localStorage`, IndexedDB and OPFS can come back empty, so wrap every access in `try/catch` and treat the desktop vault as the source of truth.
- Wake locks and idle detection are refused. Nothing runs while the app is quit, so there is no background import; reminders fire only while Meridian is running (it keeps running in the menu bar when its window is closed). Pro lane batches run on Anthropic's side and are collected at the next launch.
- `full-access` can only be allowed on an artifact of your own organization that nobody outside it has written in. Meridian's local vault depends on it, so keep the artifact inside your account.
- The desktop app names the app after the page's `<title>` (cut to 50 characters). Use `<title>Meridian</title>`.
- `desktop.window.setOptions` must be called with the same options on every load, or the window reloads forever.
- 32 shared desktop slots (processes, shortcuts, menus, the tray item). Meridian uses about eight at peak: menu, tray, two global shortcuts, and up to four short-lived processes. The process pool caps concurrent children at four.
- Values from the export (for example `sourceName`, which third-party apps write) are untrusted text: always render with `textContent`, never as HTML.

---

## 6. Experience principles

Meridian should feel like an instrument panel for your body that can also reason with you. These principles decide close calls, in this order:

1. **Evidence first.** Every claim has an evidence drawer (A87). Every number shows its denominator (distinct days or nights, not raw sample counts), its dates and its comparison. Exact arithmetic, observations, device estimates, calculations, associations, experiment results and forecasts look different from each other everywhere (section 11.5).
2. **Your normal, not population norms.** Every metric is shown against your own baseline band first. Population references (VO2max by age, for example) are secondary and labelled.
3. **Change is the headline.** Week opens with what changed enough to investigate. Raw totals are one click away.
4. **Absence is visible.** A quiet hour means "no samples recorded", not "nothing happened". Insufficient coverage has its own texture (a fine diagonal hatch), so an unmeasured body region or an unrecorded night never looks healthy by default (A4, A81).
5. **One selection everywhere.** A brush on one chart, a click on the body, a day picked in the calendar or a cohort built in Lab sets one shared selection that every panel follows, with a breadcrumb back (section 9).
6. **Past, plan and prediction never mix.** Historical data is read-only; plans live in their own store; a forecast is saved exactly as it appeared and compared with what happened (A59). A scenario can never edit history.
7. **Say what would answer the question.** When the data cannot support an answer, Meridian says so and names the smallest extra input that would (A70, X12).
8. **Speed is a feature.** A cached selection updates in under 100 ms; scrubbing runs at display refresh rate; only Claude is allowed to be slow, and even then real progress is shown.

---

## 7. Information architecture

A left rail with the five main destinations, a second group for tools, a top HUD bar holding the shared selection and the snapshot indicator, and a command palette over everything.

| Key | Destination | What it is for | Contents |
|---|---|---|---|
| `1` | **Week** | "What happened, and what should I do about it?" | The weekly briefing in three columns (changed, held up, measure next), the import receipt, plan-versus-actual for last week's saved scenario, the insight inbox (A76), saved question results (A80), the weekly visual replay (A79) |
| `2` | **Body** (the Atlas) | "Show me by body system" | The 3D body (A1), anatomical layers (A2), soreness pins and body-specific history (A3), the whole-body time scrubber (A4), and each region's evidence panel |
| `3` | **Timeline** | "Show me everything over time" | Lanes for every metric on one multi-year axis with semantic zoom from years to individual samples (A7); domain lenses for Sleep, Heart, Movement, Body and mobility, Environment and Logs; day replay (A6); event alignment (A8); clock-versus-body time (A92); the multi-scale calendar lens (A93) |
| `4` | **What if?** | "What happens if I change my week?" | The editable future week (A51), side-by-side futures (A52), the three answers for every edit (arithmetic, history, forecast), the trade-off frontier (A56), minimum-change search (A60), saved scenarios |
| `5` | **Experiments** | "Let me test it properly" | The designer (A61), balanced schedules (A62), active trial tracking with adherence (A67), locked outcomes and audit trail (A64), readouts (A68) and replications (A69) |
| `6` | **Lab** | Pattern tools | Matched days (A41), lag explorer (A42), change-point detective (A43), archetypes (A44), within/between (A45), interactions (A46), look-alikes (A47), robustness (A48), counterexamples (A50), relationship map (A10), pattern search (A9), cohort builder (A94), overlap diagram (A95), derived metrics (A99), the question-to-chart workbench (A74), and a SQL view |
| `7` | **Canvas** | A persistent comparison board | Nights, workouts, claims, scenarios and charts dropped onto one board, with synchronised axes and notes (A91) |
| `8` | **Evidence** | "Can I trust this?" | Inventory and metric dictionary (B2, B6), coverage map (A81), sources and device bridges (A82), duplicate-resolution inspector (A83), snapshot time machine (A84), import history and receipts, recording-bias diagnostic (A86), forecast calibration (A88), the Transparency Ledger |
| `9` | **Log** | Quick capture and the journal | One-tap ratings, symptoms with body location, meals, caffeine, notes, bouldering and strength sessions, medication entries as logged, CSV imports with column mapping, the factor vocabulary (X5) |
| `/` or `⌘L` | **Ask** (overlay) | Questions in plain English | Fable with full-data tools, or the offline engine; answers carry evidence chips and inline charts |
| `⌘,` | **Settings** | | Vault and encryption, backups, sources and priorities, time and units, Claude lanes and costs, permissions, appearance, accessibility, diagnostics |

**Narrow widths.** Below 720 px (the artifact panel in Claude can be this narrow), Meridian collapses to one column: Week's three columns stack, the rail becomes a bottom bar with the five main destinations, and the Atlas becomes a 2D front/back body map.

---

## 8. The weekly ritual

This merges the first plan's ritual with the brief's workflow.

1. **Sunday evening reminder.** If Meridian is running (window open or in the menu bar) and no export has arrived since Monday, a notification at 7 pm Sydney time says: "Weekly check-in: on your iPhone, Health › your picture › Export All Health Data, then AirDrop it to this Mac." The tray title shows `⟳ Export due`.
2. **AirDrop lands in Downloads.** Meridian polls `~/Downloads` (and an optional iCloud Drive folder) once a minute while running, sees a new `export*.zip`, notifies "New Health export found (612 MB)" and badges the Dock.
3. **Import into staging.** You press Import, press `⌘I`, or drag the file onto the window. The Portal animation shows parsing live. The import builds a **staged snapshot**: nothing you see changes until it is published. You can keep browsing while it runs, and cancel or retry at any time (B1).
4. **Read the receipt.** The receipt says, in plain sentences with counts: genuinely new records; older periods that were revised (and by how much); possible removals; previously unknown types; and the scope of recomputation ("updates 3 weeks of sleep baselines and 2 insights"). Ambiguous differences, such as a type that vanished entirely, wait for your review. You publish, or keep the previous snapshot (section 16.6).
5. **Week opens.** The deterministic briefing is already on screen (it needs no network). Fable's briefing then streams in on top, card by card, with fact chips. The briefing leads with changes, offers the strongest contrary example for each, and lists unanswered questions. If coverage was thin, or nothing changed meaningfully, the headline says so.
6. **Close last week's loop.** If you saved a scenario last Sunday, Week shows plan versus actual versus forecast as three tracks (A59), with forecast error in minutes or units.
7. **Explore.** Click any sentence to open its evidence; follow it into Timeline, Body or Lab; annotate an unusual week; answer one of Meridian's questions with a quick log.
8. **Plan next week.** Open What if?, start from your usual week (or next week's calendar), drag changes, read the three answers, and save the scenario. The forecast is stored exactly as shown.
9. **Close.** Meridian stays in the menu bar with this week's headline in the tray title.

**First run** is the same flow with a longer import, preceded by onboarding: (1) a demo vault with synthetic data so every screen is explorable before you import anything; (2) where the vault lives, and an encryption check (FileVault status, or create an encrypted volume); (3) time zone, week start, units and the sleep-date rule; (4) your goals in your own words; (5) Claude lanes: full-data mode on (default), optional Pro lane API key, and a one-paragraph statement of what Claude will receive and the 30-day retention that applies.

---

## 9. The shared selection model

The brief's central interaction idea is that the body atlas, the timeline and the scenario planner are three ways into the same evidence. Meridian implements this as one store, built in F2 before any linked view.

### 9.1 What a selection is

```ts
type Selection = {
  snapshot: SnapshotId                 // which published snapshot the view reads (time machine, A84)
  ranges: TimeRange[]                  // one or more absolute intervals (brushes, picked days, a cohort's days)
  focus?: Instant                      // the time needle
  alignment: "clock" | "sinceWake" | "sinceWorkoutEnd" | "sinceEvent"   // A8, A92
  alignAnchor?: EventRef               // the event type or instance used for alignment
  region?: BodyRegionId                // set by the Atlas (A1, A3)
  metrics: MetricId[]                  // pinned metrics
  cohort?: CohortId                    // set by the cohort builder (A94) or matched days (A41)
  entity?: EntityRef                   // a night, workout, log entry, claim, scenario or experiment
  origin: { view: ViewId, gesture: "brush" | "click" | "keyboard" | "query" | "link" }
}
```

### 9.2 How it behaves

- **One writer at a time, many readers.** Any view may propose a selection; the store applies it, pushes the previous selection onto a breadcrumb stack, and every subscribed panel recomputes from the query worker. Panels never talk to each other directly.
- **Breadcrumbs.** The HUD shows the path, for example `Week 48 › Tue 18:00–22:00 › Workout: Bouldering › Night of Tue`. Click any crumb, or press `⌫`, to step back. `⇧⌫` returns to the full week.
- **Survives detours.** Opening raw samples, a receipt or the SQL view and coming back restores the exact selection, scroll position and zoom (brief milestone 2 acceptance test).
- **Keyboard parity.** Every gesture that sets a selection has a keyboard path: arrows move the needle, `⇧←/→` extend a range, `Enter` on a body region or a list row selects it, `S` saves the selection as a bookmark (A90).
- **Serialisable.** A selection is a small JSON object, so bookmarks, Canvas cards, saved questions and Claude's tool calls all use the same shape. Claude can propose a selection, and the UI shows a "Go to" chip that applies it.
- **Fast.** Each panel declares the queries it needs for a selection; the query worker caches results by `(snapshot, query)`, so returning to a selection costs under 100 ms.

### 9.3 Which panels respond

| Selection change | Week | Body | Timeline | What if? | Lab | Canvas |
|---|---|---|---|---|---|---|
| Time range brushed | Briefing cards filter to that range | Regions recolour to that range against baseline | All lanes zoom to the range | History panel uses those days as analogues | Tools default to the range | A card can be pinned from it |
| Body region clicked | Cards about that system rise | Region focuses, layer switches | Lanes for that region's metrics move to the top | | Relationship map centres on its metrics | |
| Entity picked (a workout) | | Regions it loaded highlight (only if logged; see A3 caveat) | Session-to-system path (A98): workout, next night, next rating, comparable sessions | | Comparable sessions listed | |
| Cohort built | Counts shown | | Cohort days highlighted on every lane | Cohort becomes an analogue pool | Every tool restricts to it | |

---

## 10. Screens in detail

### 10.1 Week

**Layout.** A hero line across the top ("Your week: sleep shifted later, training held steady, two nights were thinly recorded"), then three columns:

| Changed enough to investigate | Held up | Worth measuring next |
|---|---|---|
| Up to three changes that cleared your personal threshold (A76). Each card: the change in your units, the baseline and window, distinct days, the strongest contrary example (A50), and a maturity label. | Insights from earlier weeks that this week supported, weakened or retired (A73), and last week's plan versus actual (A59). | Value-of-information prompts (A70): the smallest extra input that would answer an open question; experiments ready to start; logging gaps that block a forecast. |

Below: the import receipt summary, the weekly visual replay (A79) as a scrubbable strip, saved question results (A80), unanswered questions, and the insight inbox (A76).

**Interactions.** Hover a card to preview its chart in place; click to open the evidence drawer on the right (A87); `⌘↩` on a focused card opens it in Timeline with the selection applied. Each card has reactions (useful, already knew, wrong, tell me more, snooze this metric). Press `Space` to hear the audio briefing (X13); the card being read lights up and its chart animates.

**Empty and thin states.** No meaningful change: "Nothing moved beyond your usual week-to-week range. Your most stable signal was resting heart rate." Thin coverage: "Your watch recorded sleep on 3 of 7 nights, so sleep comparisons this week are not reliable," with the coverage map one click away.

### 10.2 The evidence drawer (used everywhere)

A panel that slides in from the right over any view, never a new page:

- **The claim** in one sentence, with its maturity label.
- **The chart** at the claim's window, with the comparison overlaid and the baseline band.
- **The receipt** (A87): formula in words and symbols; source devices and apps; record count; distinct days or nights; coverage percentage by day; exclusions and why; snapshot ID; method, importer and formula versions; time it was computed.
- **Robustness** (A48): toggles for window length, source, matching rule and outlier policy; the claim's verdict updates live, with a small "specification curve" showing how many reasonable choices agree.
- **Counterexamples** (A50): the best-recorded days where the opposite happened, each openable.
- **Competing explanations** (A78), where the engine found more than one.
- **Actions:** open in Timeline, pin to Canvas, save as a question to monitor (A80), ask Claude about it, copy as text.

### 10.3 Body (the Atlas)

**The model.** A rotatable 3D body rendered in WebGL2 with Three.js, in the app's luminous style: a translucent shell with glowing system layers inside.

- **Tier 1 (F2): procedural body.** A stylised humanoid mesh generated at build time from Fable-written geometry code (lofted and blended capsules, then smoothed), so it carries no licence obligations. About 40 named regions are painted into a vertex attribute (head, eyes, ears, neck, chest, heart, lungs, abdomen, upper and lower back, left and right shoulder, upper arm, forearm, wrist, hand, hip, thigh, knee, shin, calf, ankle, foot). Regions are what the brief needs for navigation and soreness pins.
- **Tier 2 (F6): anatomical layers (A2).** Optional meshes for the cardiovascular, respiratory, musculoskeletal and sensory systems, derived from Z-Anatomy (CC BY-SA 4.0, itself built on BodyParts3D), decimated and compressed with meshopt at build time to stay under 15 MB per supporting file, and loaded on demand. Attribution appears in About. If F0 test 6 fails, Tier 2 ships with smaller inline meshes.

**Interactions.**

- Drag to orbit with inertia; scroll or pinch to zoom; double-click a region to fly to it; `R` resets; `←/→` rotate in 45° steps for keyboard users.
- Hovering a region lifts it slightly and shows a label with its key number for the selected week (for example "Heart · resting 52 bpm, 2 below your normal").
- Clicking a region sets `Selection.region`. The side panel lists that region's metrics with sparklines against baseline, recent events, notes and soreness entries, and the sources that supplied them.
- **Layers (A2).** A vertical slider peels from silhouette to cardiovascular, respiratory, musculoskeletal and sensory views. The selected week, needle and region persist across layers, so on the chest you can switch from heart-rate patterns to overnight breathing without losing your place.
- **Whole-body time scrubber (A4).** A strip under the body scrubs week by week; each region's colour shows its deviation from your baseline, and regions without enough coverage show the hatch texture with "insufficient coverage" on hover.
- **Soreness pins (A3).** In Log mode, clicking a point on the body drops a pin (region plus a surface coordinate) with intensity, type and notes. Revisiting the region shows its history: entries, nearby sessions, and time to the next symptom-free entry. A workout label alone never assigns a muscle.
- **Empty regions.** Regions with no measurements show what evidence would be needed: for example the ears list "Headphone audio exposure (iPhone), environmental sound (Apple Watch), audiograms".
- **Accessibility.** A parallel list of regions, navigable by VoiceOver and keyboard, mirrors the 3D view.

**Region to evidence map** (each entry appears only when the data exists):

| Region | Evidence |
|---|---|
| Heart | Heart rate by context, resting and walking heart rate, HRV (SDNN), heart-rate recovery, high/low heart-rate and irregular rhythm notifications, ECGs, VO2max, blood pressure |
| Lungs and airway | Respiratory rate, blood oxygen, sleep breathing disturbances |
| Head and brain | Sleep, self-rated focus, fog and energy, mindfulness minutes, cognitive task results (X8) |
| Eyes | Time in daylight |
| Ears | Headphone and environmental audio exposure, audiograms |
| Wrists | Wrist temperature deviation during sleep (a device estimate) |
| Arms and shoulders | Soreness pins, bouldering and strength logs |
| Abdomen | Meals, nutrition records, glucose if present |
| Legs and feet | Steps, distance, walking speed, step length, asymmetry, double support, steadiness, running mechanics, workouts by type |
| Whole body | Weight and body composition, body temperature, cycles where present |

### 10.4 Timeline

- **Lanes.** Each metric is a lane with its own scale and baseline band; lanes group by domain and can be reordered by drag. The `+` button adds any metric, derived metric (A99) or log type.
- **Semantic zoom (A7).** Pinch or `⌘=`/`⌘-` zooms around the needle from years to months, days, hours and individual samples. The aggregation in use is always written in the corner ("1-hour bins, min-max envelope"), and the envelope keeps short peaks visible that a daily average would hide.
- **Lenses.** Sleep, Heart, Movement, Body and mobility, Environment and Logs each rearrange the lanes and add domain overlays (hypnogram ribbons, heart-rate zones, route thumbnails).
- **Day replay (A6).** Press `P` on a day: a clock face and the lanes animate only through measured intervals, jumping over gaps (shown as gaps) and pausing at changes. `J`/`K` skip to the previous or next change.
- **Event alignment (A8).** Choose an anchor (workout end, waking, first meal, a tag); Timeline stacks every matching occurrence on a shared "time since anchor" axis, with the median and spread drawn through them. Two gym sessions that ended at 7 pm and 9 pm become directly comparable.
- **Clock versus body time (A92).** One toggle switches every chart between Sydney clock time, time since waking and time since workout end, to see whether an apparent 3 pm dip survives alignment.
- **Calendar lens (A93).** A semester-scale heat map of any metric; hovering magnifies weeks in place (fisheye), and selected weekdays can be compared with their surrounding weeks without leaving the calendar.

### 10.5 What if?

**The canvas.** A real Monday-to-Sunday calendar for next week (or any future week), at 15-minute resolution, with rows for sleep, fixed commitments, study or work, meals, workouts (with travel and shower buffers), commute and free time.

- **Starting points:** your usual week (derived from the last 8 comparable weeks: typical bedtimes, wake times and workout slots by weekday), next week's calendar events (through the Google Calendar connector or an ICS file), or a saved scenario.
- **Editing:** drag blocks to move, drag edges to resize, `⌥`-drag to duplicate, lock a block with `L` (classes and shifts are locked by default). Blocks snap to 15 minutes and to other blocks' edges; cross-midnight blocks wrap correctly.
- **Three answers for every edit**, always in three separate panels so they cannot be confused:

| Arithmetic (exact) | History (observed) | Forecast (only if earned) |
|---|---|---|
| Sleep opportunity, free time, conflicts and buffer violations, updated within one frame of the drag. | The most similar past days (A53): their dates, distances, and what actually followed (sleep, next-day ratings), with how close they really were. | An interval for a named outcome, shown only when that outcome's model passed its backtest gate (section 19.9). Otherwise: "No forecast: not enough comparable nights. Log a morning rating on 6 more mornings to enable one." |

- **Collisions first.** If a move collides with a locked commitment or a travel buffer (for example the gym commute), the collision is highlighted before any benefit is calculated.
- **Worked example (brief acceptance test).** Move lights-out from 1:00 am to 12:15 am on four nights and keep the 9:00 am wake time: the arithmetic panel immediately shows **+3 h 00 min weekly sleep opportunity** (45 minutes × 4 nights). History retrieves comparable earlier nights with their actual sleep and next-day ratings if logged. Forecast returns an interval only if its gate passed; with no ratings it says what to log.
- **Side by side (A52).** Compare your usual week with up to two alternatives on shared axes; pinned constraints apply to all three.
- **Trade-off frontier (A56) and minimum change (A60)** are covered in section 21.
- **Outside experience (A58).** A scenario with almost no personal precedent is marked "Outside your experience", keeps its arithmetic, and lists which outcomes it cannot estimate.
- **Saving.** "Save for next week" freezes the plan, the three answers as displayed, and every version stamp. After the next import, Week shows plan versus actual versus forecast.

### 10.6 Experiments

A guided flow, each step one screen: question (from an observation, or typed) → conditions (two routines, such as "10-minute walk after lunch" versus "no walk") → outcome (one primary, with its measurement time, such as "afternoon energy at 3 pm") → meaningful difference (A65) → precision preview (A66: "2 weeks: you would likely be unable to tell; 6 weeks: likely able to detect 1 point") → schedule (A62, balanced and randomised, with carryover buffers, A63) → lock (A64). During the trial: today's assignment in the tray menu and the Week screen, a one-tap rating at the measurement time, adherence and missingness (A67). After: the readout (A68), replication planning (A69). Medication and dosing experiments are refused, with a sentence explaining why.

### 10.7 Lab, Canvas, Evidence and Log

These are described with their features in the ledger (section 29). Three shared rules: every tool shows its sample (distinct days, matched pairs, unmatched days), every result has an evidence drawer, and every result can be pinned to Canvas or saved as a monitored question.

### 10.8 Ask

An overlay from the right (`⌘L` or `/`). Type or dictate. The answer streams with evidence chips, inline charts drawn by the app, and "Go to" chips that apply a selection. A small status line shows the real step in progress ("Running matched days on 214 evenings…"). A toggle switches between **Fable** (default, full-data tools), **Fable Deep** (Pro lane, whole-history context) and **Offline** (local grammar, section 24.10). Before running any query it writes itself, Ask shows the query in plain English with editable definitions (A74), for example: late = "workout ending after 8 pm", next morning = "first rating within 3 h of waking".

### 10.9 The three screen-level examples from the brief (acceptance scenarios)

1. **A body part becomes an investigation.** Click the left forearm, tap a logged soreness episode; the adjacent timeline opens the associated climbing session and later notes. Pin two sessions and align their timelines at the end of the climb. If the archive contains only climbing duration, show exactly that, and say that an illustration cannot tell which muscle was loaded.
2. **A schedule edit returns three different answers.** The four-night lights-out example in 10.5.
3. **An afternoon fog investigation.** Tap a fog entry, select similar study afternoons (matched days), inspect sleep, lunch, caffeine and voluntarily logged medication times. Re-run with exam weeks excluded. If lunch was logged only on difficult days, show the imbalance (A86) and suggest recording ordinary afternoons too (A70). Export the chronology (X9). Never infer which medication caused an episode.

---

## 11. Visual design system

### 11.1 Mood and colour

**Mood.** Dark, deep and luminous, like instruments on a night flight. Data glows; chrome recedes. Translucent glass panels over the macOS vibrancy material. A light "Daylight" theme exists and is fully designed, not an afterthought.

**Color tokens** (defined on `:root`, redefined for dark mode, per the artifact contract):

| Token | Dark | Use |
|---|---|---|
| `--bg-0` | `#05070D` | Window background behind vibrancy |
| `--bg-1` | `rgba(16,20,32,0.72)` | Glass panels |
| `--line` | `rgba(255,255,255,0.08)` | Hairlines and grid |
| `--text-1` / `--text-2` / `--text-3` | `#EEF2FF` / `#A9B1C7` / `#6B7390` | Primary, secondary, tertiary text |
| `--heart` | `#FF5A6E` | Heart family |
| `--sleep` | `#8B7BFF` | Sleep family |
| `--move` | `#B6FF5C` | Activity family |
| `--recover` | `#3EE6E0` | HRV and recovery family |
| `--body` | `#FFB547` | Body and mobility family |
| `--breath` | `#4FB8FF` | Respiratory and oxygen family |
| `--good` / `--watch` | `#5CF2A0` / `#FFD166` | Direction-of-change semantics, always paired with an arrow or sign |
| `--plan` | `#9AA8FF` | Planned blocks and scenario tracks (always dashed outlines, never filled like data) |
| `--forecast` | `#E6E9F5` | Forecast fans, drawn at 12–35% opacity, never as a solid line |
| `--mind` | `#FF8FD8` | Self-ratings, symptoms and notes |
| `--env` | `#7FE0A8` | Weather, noise, daylight and indoor environment |
| `--hatch` | `rgba(255,255,255,0.10)` | The insufficient-coverage texture |

Diverging "versus your normal" colors run from the family color (better) through neutral grey to a desaturated warning tone (worse), and every chart also encodes direction with shape or sign, so the meaning survives color blindness. Run the palettes through a contrast and color-vision-deficiency check in Phase 3.

### 11.2 Typography

**Typography.** The system font (SF Pro on macOS) via `system-ui`, with `font-variant-numeric: tabular-nums` everywhere numbers change, and SF Mono via `ui-monospace` for raw values and the Ledger. No web fonts, so the app works offline. Scale: 11, 12, 13 (body), 15, 20, 28, 44 and 72 (hero numbers) px, with tighter letter-spacing at large sizes.

### 11.3 Surfaces, charts and icons

**Surfaces and depth.** Three elevations: flat (on the window), glass (panels, 20 px backdrop blur, 1 px inner highlight on the top edge), and float (popovers, a soft 40 px shadow). Corner radii 10, 14 and 20 px. Borders are 1 px hairlines lit by the cursor aura (section 12).

**Charts.** Thin 1.5 px lines with a soft glow (a second, blurred stroke at 20% opacity). Baseline bands are filled at 8% opacity. Anomalies are small rings, not dots. Gridlines only on hover. Every chart has a "View as table" toggle.

**Iconography.** One stroked icon set at 1.5 px, 16 and 20 px sizes, drawn in-house as inline SVG.

### 11.4 App icon

**App icon.** Drawn on a 256 px canvas at load: a dark rounded square with a single luminous arc (the meridian) crossing a small pulse wave. Passed to `desktop.app.dock.setIcon`.

### 11.5 Evidence maturity labels (A89)

Every value, chart mark and sentence carries one of seven kinds. Each has a small glyph, a colour treatment and a line style, so the difference survives colour blindness and black-and-white printing.

| Kind | Glyph | Treatment | Examples |
|---|---|---|---|
| Recorded event | ● | Solid mark, full opacity | A logged workout, a logged rating, an ECG recording |
| Device estimate | ◐ | Solid line with a fine dotted halo; "estimate" in tooltips | Sleep stages, VO2max, active energy, wrist temperature deviation |
| Exact arithmetic | = | Monospace number, no uncertainty decoration | Sleep opportunity in a plan, free time, totals |
| Calculated quantity | ◇ | Outlined mark; formula on hover | Sleep regularity index, training load, trend weight, optional readiness |
| Retrospective association | ↔ | Dashed connector; the words "linked with" | Matched-day differences, correlations, lag effects |
| Prospective experiment result | ✦ | Badge with the trial name and its locked outcome | A readout from a completed experiment |
| Forecast | ◌ | Translucent fan with the baseline drawn beside it | A next-night sleep onset interval |

Claude's text inherits these: a sentence that cites an association must use association language, and the validator checks it (section 20.4).

### 11.6 Absence and coverage

- **Hatch texture** for insufficient coverage: a 45° fine hatch at `--hatch`, animated very slowly (one pixel per second) so it reads as "unknown", never as a calm, healthy value.
- **Gaps** in lines are real gaps, never interpolated across more than one bin.
- **Coverage ribbons** under every Timeline lane: a thin bar whose opacity is the fraction of the bin with samples.
- **Sample counts** on hover everywhere, as distinct days or nights first and samples second.

### 11.7 The Atlas look

A translucent shell (fresnel rim lighting in `--text-1` at 25%), internal system layers glowing in their family colours, a soft floor reflection, and a slow idle rotation that stops the moment the pointer moves. Region deviations are a colour wash on the shell (family colour for better than your normal, desaturated amber for worse, hatch for insufficient coverage). Picking uses an ID buffer rendered at quarter resolution, so hover is exact and cheap. Reduced motion turns off idle rotation and fly-to animation.

---

## 12. Motion, micro-interactions and cursor behavior

### 12.1 Motion tokens

| Token | Value | Used for |
|---|---|---|
| `spring.snappy` | stiffness 420, damping 34 | Buttons, toggles, chips |
| `spring.soft` | stiffness 170, damping 26 | Tooltips, panels, the cursor aura |
| `spring.heavy` | stiffness 120, damping 22, mass 1.4 | Week-to-week swipes, view morphs |
| `dur.xs` / `s` / `m` / `l` | 90 / 160 / 240 / 420 ms | Fades and color changes |
| `ease.out` | `cubic-bezier(0.16, 1, 0.3, 1)` | Non-spring transitions |

All springs are implemented once in a tiny interaction kit (a spring integrator on `requestAnimationFrame`) so every element moves with the same physics. With `prefers-reduced-motion: reduce`, springs become 120 ms cross-fades, particles stop, and parallax is off.

### 12.2 The cursor

The native macOS cursor always stays visible. Meridian adds to it rather than replacing it.

- **Cursor aura.** A soft radial light (about 280 px across, 6 to 12% opacity) follows the pointer with `spring.soft` lag. It lights panel borders: each glass panel's border is a gradient masked by CSS custom properties `--mx` and `--my`, updated once per frame for the panels near the pointer only. The effect is a faint specular edge that tracks your hand.
- **Context cursors.** Over charts the cursor becomes a crosshair and the time needle appears. Over draggable metric chips it becomes `grab`, then `grabbing`. Over the timeline minimap it becomes `ew-resize` on the window edges.
- **Magnetic targets.** Primary buttons pull up to 3 px toward the pointer within a 48 px radius and spring back on leave. Only primary buttons, so the effect stays special.
- **Proximity reveal.** Secondary controls on a chart (zoom reset, "View as table", Ask) fade in when the pointer comes within 80 px of the chart, and fade out 600 ms after it leaves.
- **Idle.** After 4 seconds without movement the aura dims to 3% so it never distracts while reading.

### 12.3 The time needle and scrubbing

- One shared needle per view. Moving over any chart moves the needle on every chart in the view (linked brushing).
- The needle tracks the pointer 1:1 with no lag, because precision matters more than smoothness here. The readout card follows with `spring.soft` and flips to the other side near edges.
- The needle snaps to the nearest data point within 10 px, and to anomaly or chapter markers within 14 px. Holding `⌥` disables snapping.
- Values in the HUD bar roll like an odometer (240 ms per digit, 20 ms stagger) as you scrub, in tabular numerals so nothing jitters.
- The hovered point blooms from 1 to 1.6 times its size with `spring.snappy`; neighbors dim to 60%.
- Scrubbing at 120 frames per second needs a frame budget under 8 ms, so hit-testing uses precomputed per-pixel-column indexes (section 17), never a search over raw points.

### 12.4 Selection lens and direct manipulation

- **Range lens.** `⇧`-drag on any chart selects a time range. It becomes a frosted lens with handles you can drag. A small floating toolbar appears above it: Compare (against the previous period of the same length), Ask (sends the range to Ask), Tag, Zoom to, and Export. `Esc` clears it.
- **Drag to compare.** Drag a metric chip from any panel onto any chart to overlay it on a normalized second axis. Drop it onto the Constellation to pin it.
- **Pinch and pan.** Trackpad pinch (which Chromium delivers as `wheel` events with `ctrlKey`) zooms around the cursor's time position. Two-finger horizontal scroll pans with native momentum. The timeline rubber-bands at the first and last day of data.
- **Week swipe.** On Week, a horizontal swipe past a threshold moves to the previous or next week with `spring.heavy`; the seven-day strip under the hero line slides by one week as it lands.
- **Context menus.** Right-click opens a native menu (`Menu.popup`) with the same actions as the lens toolbar.

### 12.5 Feedback and state

- **Press.** Buttons scale to 0.97 in 60 ms and overshoot slightly on release.
- **Focus.** A 2 px glow ring in the family color animates in over 120 ms. Focus is always visible for keyboard users.
- **Numbers.** On first reveal, hero numbers count up over 600 ms; afterwards they roll only the digits that change.
- **Loading.** Skeletons are shaped like the data that is coming (a hypnogram skeleton for sleep, not a grey box), with a slow 1.6 s shimmer.
- **Fable thinking.** A small breathing orb (expanding and contracting at your seven-day average respiratory rate) with real stage text from tool calls: "Comparing your last four weeks of sleep…". It appears within 50 ms of the click, before the consent dialog or the model's first token.
- **Streaming text.** Text appears as it arrives with a 120 ms fade per new sentence. Fact and result citations render as chips the moment their closing bracket arrives.
- **View transitions.** Clicking a day in Week's seven-day strip morphs it into the day view with the View Transitions API (shared-element morph); clicking an insight morphs the card into its evidence drawer chart.
- **Sound (off by default).** Optional soft ticks on scrub snaps and a chime when an import finishes, through Web Audio at low volume. An optional "sonify" mode plays a metric's trend as pitch.
- **Errors.** Plain, specific and calm, with the next step: "Claude isn't available on this account. Everything else still works."

### 12.6 The Portal (import visualization)

- A drop zone that behaves like a gravity well: as you drag a file toward the window, a ring brightens and widens with proximity; on drop, the file "dissolves" into particles.
- During parsing, each particle stands for about 10,000 records, colored by family, spiraling into one ring per family. Live counters show the top types, a throughput sparkline (MB/s) and an ETA.
- When parsing ends, the rings collapse into the receipt, whose counts roll up from zero; publishing the snapshot morphs the receipt into the Week screen.
- Rendered with WebGL2 instanced points (about 20,000 particles at 120 fps) on its own canvas. Reduced motion shows a plain progress bar with the same counters.

### 12.7 Interactions added in this version

- **Atlas orbit.** Drag rotates with inertia (`spring.soft` decay, about 900 ms to rest); releasing near a canonical view (front, back, left, right) snaps to it within 8°. Hover lift is 2% scale with a rim brightening over 120 ms. Fly-to on double-click uses `spring.heavy` on the camera and dims non-selected regions to 35%.
- **Layer peel.** The layer slider has detents at each system; between detents the outer layer's opacity cross-fades, so peeling feels continuous. `↑/↓` step between layers.
- **Planner drag physics.** Blocks lift with a shadow on grab, follow the pointer 1:1, snap to 15-minute lines and neighbouring edges within 6 px, and spring into place on drop. A collision shows as a red notch on the touching edges before release; the arithmetic panel's numbers roll as you drag, not only on drop. `⌘Z` undoes every move, with a 50-step history per scenario.
- **Sketch search (A9).** In Lab, draw a shape with the pointer on an empty chart; the stroke smooths as you draw. Matches appear as small multiples within 300 ms, ranked, with the similarity explanation ("matched the rise within 4 min, the fall 20% slower"). Drag the tolerance handles to widen time warping.
- **Cohort builder (A94).** Each filter is a chip; dropping a chip onto the chain shows a funnel that animates down to the surviving day count. Hovering a funnel step lists the days that dropped out there.
- **Overlap diagram (A95).** An UpSet-style matrix (better than a Venn diagram beyond three sets): click any intersection bar to select those dates everywhere.
- **Canvas (A91).** An infinite board with pan and zoom; cards snap to an 8 px grid; axes of selected cards can be locked together with `⌘⇧A`; notes are plain text with `@` links to entities.
- **Audio exploration (A96).** With sonification on, the needle plays the series under it as pitch (Web Audio oscillator, log-mapped to two octaves), silence for gaps, a soft tick at baseline crossings, and `V` speaks the value under the needle.
- **Quick log.** The global quick-log hotkey (section 13) opens a 360 px floating panel; rating chips are 44 px targets, number keys `1`–`9` pick a rating, and `↩` saves. The panel closes with a soft confirmation pulse in under 150 ms.

---

## 13. Keyboard and hotkeys

Keyboard first, in three layers. Every function is reachable without a pointer (B14).

**In-page single keys** (active when no text field has focus):

| Key | Action |
|---|---|
| `1`–`9` | Week, Body, Timeline, What if?, Experiments, Lab, Canvas, Evidence, Log |
| `[` / `]` | Previous / next week |
| `←` / `→` | Move the needle by one bucket (by one day at day zoom) |
| `⇧←` / `⇧→` | Extend the selected range |
| `↑` / `↓` | Move between lanes, cards or layers |
| `↩` | Open the focused item (card, region, lane, row) |
| `⌫` / `⇧⌫` | Step back one breadcrumb / return to the full week |
| `+` / `-` / `0` | Zoom in / out / fit |
| `Space` | Play or pause the audio briefing |
| `P` | Day replay; `J` / `K` jump to the previous / next change |
| `A` | Align on an event (opens the anchor picker) |
| `B` | Cycle clock time, time since waking, time since workout end |
| `C` | Compare the current range with the previous one of the same length |
| `E` | Explain the chart under the cursor (chart vision) |
| `L` | Lock or unlock the focused block (What if?) |
| `N` | New quick log entry |
| `S` | Save the selection as a reproducible bookmark |
| `V` | Speak the value under the needle |
| `/` | Ask |
| `?` | Shortcut overlay |
| `Esc` | Clear the selection or close the overlay |

**Menu bar accelerators** (set with `Menu.setApplicationMenu`; each needs Command or Control):

| Menu | Item | Shortcut |
|---|---|---|
| File | Import Health Export… | `⌘O` |
| File | Import latest from Downloads | `⌘I` |
| File | Import CSV… (indoor sensors, strength sets, ratings) | `⌘⇧I` |
| File | Print Weekly Report… | `⌘P` |
| File | Appointment Packet… (X9) | `⌘⇧P` |
| File | Export Data… | `⌘⇧E` |
| File | Back Up Vault Now | `⌘⇧B` |
| File | Reveal Vault in Finder | `⌘⇧R` |
| Edit | (system Edit menu role, plus Undo for plans, logs and tags) | standard |
| View | Week … Log | `⌘1` … `⌘9` |
| View | Zoom In / Out / Fit | `⌘=` / `⌘-` / `⌘0` |
| View | Toggle Widget Mode | `⌘⇧W` |
| View | Snapshot Time Machine | `⌘⇧T` |
| Go | Previous / Next Week | `⌘[` / `⌘]` |
| Go | This Week | `⌘T` |
| Go | Back / Forward in Selection History | `⌘⌥←` / `⌘⌥→` |
| Insights | Command Palette | `⌘K` |
| Insights | Ask | `⌘L` |
| Insights | Regenerate Briefing | `⌘G` |
| Insights | Listen to Briefing | `⌘⇧L` |
| Help | Keyboard Shortcuts | `⌘/` |

**Global shortcuts** (need the `shortcuts` permission; two or more modifiers): `⌥⇧M` brings Meridian forward with the command palette focused; `⌥⇧L` opens the floating quick-log panel over any app (overlay window), so a fog or energy rating takes under ten seconds from anywhere on the Mac.

**Voice.** The mic button, or `⌘⇧A` handled as an in-page `keydown` (dictation must start directly from a click or key press in the page; F0 test 9 checks this and whether dictation exists in the installed window at all).

**Command palette (`⌘K`).** Fuzzy search over every destination, metric, chapter, tag, scenario, experiment, bookmark and action, plus natural language: "sleep vs HRV last 90 days" is parsed into a structured query (offline grammar first; a quick-tier `sample.json` call if the grammar cannot parse it), shown as editable chips before it runs.

---

## 14. Mac app integration

**Install.** Outside the installed window, `claude.use("desktop")` returns only `install`. If `await desktop?.install.state()` is `"available"`, Meridian shows "Install Meridian for Mac", which calls `desktop.install.request()` from the click. Otherwise one line: "Meridian works best as a Mac app, which you can install from the Claude desktop app." The browser version still works with drag-and-drop import, demo mode and browser storage.

**Window.** On every load, the same call (changing options rebuilds the window and reloads the page, so the options must never vary between loads):

```js
desktop.window.setOptions({
  titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 18 }, dragHeight: 44,
  vibrancy: "under-window", visualEffectState: "followWindow",
  width: 1440, height: 900, minWidth: 1100, minHeight: 720, backgroundColor: "#05070D"
})
```

If the result says `applied: "next_open"` (it does during installation), Meridian asks once to quit and reopen. CSS marks the top 44 px with `app-region: drag` and the controls inside it with `app-region: no-drag`.

**Permissions**, each asked only at first use and always from a click:

| Permission | Asked when you… | Without it |
|---|---|---|
| `full-access` | Press "Create local vault" in onboarding | Storage falls back to OPFS or IndexedDB; no auto-import, no backups, no native tools, no Pro lane |
| `notifications` | Turn on reminders | Reminders show only in the tray and in-app |
| `menu-bar` | Turn on "Show in menu bar" | No tray item |
| `shortcuts` | Turn on the global hotkeys | `⌥⇧M` and `⌥⇧L` unavailable |
| `overlay` | Turn on Widget mode or the floating quick-log panel | Quick log opens inside the main window instead |

The manifest tag lists exactly these five, because an undeclared permission is refused without asking:

```html
<script type="application/json" id="claude-artifacts-manifest">{"permissions": ["full-access", "notifications", "menu-bar", "shortcuts", "overlay"]}</script>
```

**Auto-import and inbox polling.** While running, Meridian checks once a minute with `fs.readdir` and `fs.stat`:

- `~/Downloads` (and an optional second folder) for `export*.zip` newer than the last import.
- The check-in inbox `~/Library/Mobile Documents/com~apple~CloudDocs/Meridian/inbox/` (F0 test 11) for JSON-lines files written by an iPhone Shortcut or the future companion app (section 23.2).
- CSV drop folders you set up (for example a bedroom air sensor's export folder).

Exports start importing only when you confirm. Check-in lines are ingested automatically, deduplicated by their ID, and shown in Log. Processed exports can be moved to the Trash with `shell.trashItem` if you turn that on.

**Menu bar item.** A template icon plus a title such as `HRV 64↑ · Sleep 7.4h`. Its menu shows three headline numbers, today's experiment assignment if a trial is running, then Quick log, Open Meridian, Import latest export, and Listen to briefing. Set on every load, because it disappears on reload.

**Widget mode (F7).** A 160 by 160 px translucent orb, frameless, always on top and visible on all Spaces, showing the week's headline and breathing slowly at your seven-day average respiratory rate. Because changing window options reloads the page, Widget mode is a persisted mode: Meridian saves the choice in the vault and reloads into the widget's options, and back. Click-through is on except while the pointer is over the orb.

**Encryption and backups (B12, B13).**

- Onboarding runs `fdesetup status`. If FileVault is on, the vault sits in Application Support and Settings says so. If it is off, Meridian offers to create an AES-256 encrypted sparse bundle with `hdiutil`, keeps its passphrase in the Keychain with `security`, mounts it at launch, and stores the vault inside. Settings states exactly what protects the vault, the backups, temporary files and exported reports.
- **Backups.** `⌘⇧B`, and automatically after each published import if turned on: an encrypted `.dmg` (`hdiutil create -encryption AES-256 -srcfolder`) of the vault's objects, manifests and stores, written to a folder you choose (for example an external drive or iCloud Drive). Backups are incremental in effect because objects are immutable: a new backup image only needs the manifests plus objects created since the last one, with a full image monthly.
- **Restore.** Settings › Restore picks a backup, verifies every object's digest, and restores to a new vault folder before switching, so a bad backup can never damage the current vault. The restore instructions are also printed into the in-app guide and the repository README (brief deliverable).

**Reports.** `⌘P` lays out a print stylesheet (white, vector SVG charts, maturity glyphs kept) and calls `desktop.window.print()`, where "Save as PDF" is one click. The appointment packet (X9) uses the same path.

**Updates and recovery (B15).** A new published version of the artifact may change the vault schema. Migrations write to a new schema folder (`vault/v2/`) and switch only when complete, leaving the old one intact; holding `⌥` during launch starts **safe mode**, which skips migrations, opens read-only, and offers to roll back to the previous schema folder. Diagnostics (Settings › Diagnostics) export timings, counts and error codes with no health values, names or free text.

**Lifecycle.** Processes, shortcuts and the tray end when the page reloads or the window closes. On macOS, while the app runs from its Dock tile and has a tray item, closing the window only hides it, so reminders, auto-import and inbox polling keep working until you quit.

---

## 15. Architecture

### 15.1 Shape of the system

```
┌──────────────────────────────── Main thread (UI) ─────────────────────────────────┐
│ Shell: window · menus · tray · dock · shortcuts · permissions · overlay windows     │
│ Router → Week · Body · Timeline · What if? · Experiments · Lab · Canvas ·           │
│          Evidence · Log · Ask · Settings                                            │
│ Selection store (section 9) · Settings · Jobs · Insights · Plans · Logs (signals)   │
│ Chart kit (Canvas2D scene graph, WebGL2 layers) · Atlas (Three.js) · Interaction kit│
│ Services: Platform · IngestController · QueryClient · AIService · VoiceService      │
└──────────▲───────────────────────────────▲────────────────────────▲───────────────┘
           │ typed messages + transferable ArrayBuffers                │
┌──────────┴──────────────── Workers ──────┴────────────────────────┴───────────────┐
│ ingest.worker   unzip (fflate) → byte scanner → identity hashing → bucket digests │
│                 → diff vs HEAD → stage objects → receipt                           │
│ derive.worker   dedupe and source resolution → sessions (sleep, workouts) →        │
│                 pyramids → day table → events → analyst-mirror CSVs                │
│ engine.worker   baselines · trends · change points · matching · analogues ·        │
│                 decomposition · FDR · backtests · experiments · facts · dossier    │
│ query.worker    selection queries · pyramid reads · envelopes · LTTB · caches      │
│ planner.worker  schedule arithmetic · constraints · solver · analogue retrieval    │
└──────────▲─────────────────────────────────────────────────────────────────────────┘
           │ Platform interface (files, processes, keychain, notifications, Claude)
┌──────────┴───────────────────────── Storage ──────────────────────────────────────┐
│ Vault (desktop fs): objects/ (content-addressed) · snapshots/ · HEAD · stores/ ·   │
│   derived/<snapshot>/ · analyst/meridian.sqlite · attachments/ · ai/ · journal/    │
│ Fallbacks: OPFS → IndexedDB → memory                                               │
└────────────────────────────────────────────────────────────────────────────────────┘
AIService lanes: SampleLane (default, claude.use("sample")) · ApiLane (Pro, curl) ·
                 OfflineLane (grammar → query AST) · LocalModelLane (optional, curl → localhost)
```

### 15.2 Technology choices

| Concern | Choice | Reason |
|---|---|---|
| Language | TypeScript, strict mode | The parser, binary formats, engine and solver need types. |
| Build | Vite with a single-file plugin producing one `index.html`, plus supporting files for meshes and the pdf.js worker | The artifact is one page; inlining avoids CDNs and works offline. |
| UI | Preact with `@preact/signals` | Fine-grained updates: the needle updates dozens of readouts per frame without re-rendering views. |
| Charts | In-house Canvas2D scene graph; WebGL2 for dense layers and particles; `d3-scale`, `d3-shape`, `d3-array` bundled | Linked, physical interaction at display refresh rate. |
| 3D | Three.js (pinned, bundled), meshopt decoder | The Atlas. |
| Unzip | `fflate` streaming `Unzip` with `UnzipInflate`, pinned | Pure JS, streaming. Check ZIP64 in F0. |
| XML | Hand-written byte-level scanner | Much faster than a general parser on this regular format. |
| Hashing | Streaming SHA-256 (`@noble/hashes`) for archive digests of dropped files; `shasum` for files on disk; a fast non-cryptographic 64-bit hash with two seeds (wyhash-style, implemented with `Math.imul`) for record identities | Identity hashing runs on every record, so it must be cheap. |
| PDF | pdf.js worker as a supporting file | Lab reports to images or text (X10). |
| SQL | macOS `sqlite3` CLI for the analyst mirror | Ships with macOS; read-only `-safe` mode. |
| Workers | Created from Blob URLs of inlined code | Single-file build. F0 test 1. |
| Tests | Vitest, a seeded synthetic export generator, Playwright screenshots, property tests | Fable can run all of it in Claude Code. |

### 15.3 Module boundaries

- `platform/` is the only code that touches `claude.use()`, `desktop`, child processes or the Keychain. It exposes one `Platform` interface, so a Tauri shell could implement the same interface (section 2.1).
- `ingest/` owns everything about Apple's format and snapshot reconciliation. Nothing else reads XML.
- `store/` owns the object store, manifests, stores and adapters behind `readObject`, `writeObject`, `readManifest`, `publish`, `readJSON`, `writeJSON`, `appendLine`.
- `derive/` turns a snapshot into source-resolved series, sessions, pyramids, the day table and events, each stamped with versions.
- `engine/` is pure functions over typed arrays and tables, testable without a browser.
- `evidence/` owns facts, receipts, maturity labels, insight lifecycle and invalidation.
- `planner/` owns scenarios, constraints, arithmetic and the solver. It can read history; it can never write it.
- `ai/` builds payloads, calls lanes, validates output, writes the Transparency Ledger.
- `ui/` never parses or computes statistics; it asks the query, engine and planner workers.

---

## 16. Ingestion and snapshot reconciliation

### 16.1 What is in an Apple Health export

Exported from the Health app on iPhone: your picture › Export All Health Data. The result is `export.zip` containing an `apple_health_export/` folder:

| File | Contents | Meridian |
|---|---|---|
| `export.xml` | Nearly everything; about 95% of the archive | Parsed in full on every import |
| `export_cda.xml` | Clinical Document Architecture copy, usually small or empty | Inventoried; parsed if non-empty |
| `workout-routes/*.gpx` | One GPX per outdoor workout with points, elevation, speed and time | Parsed into the attachment vault and simplified polylines |
| `electrocardiograms/*.csv` | One file per ECG: typically a header (name, date of birth, recorded date, classification, symptoms, software version, device, sample rate, lead, unit), then about 30 seconds of voltage samples at 512 Hz | Parsed into the ECG desk (A40). Name and date-of-birth lines are dropped at parse time |
| `clinical-records/*.json` | FHIR resources, only if you connected health records | Parsed for observations (labs, X10), conditions and medications as display-only history |

Typical sizes: 30 to 80 MB for a year without a watch; 200 to 500 MB for five years of daily Apple Watch wear; 1 to 1.5 GB or more for ten years with several apps writing to Health. The zip is about a third of that. Plan for several gigabytes uncompressed.

### 16.2 Structure of `export.xml` (confirm against your export in F0)

- An internal DTD (`<!DOCTYPE HealthData [...]>`), then `<HealthData locale="…">`.
- `<ExportDate value="2026-11-29 21:04:11 +1100"/>`.
- `<Me …/>` with date of birth, biological sex, blood type, skin type and cardio-fitness medication use. Meridian keeps an age band and sex for reference ranges.
- `<Record>` (the bulk): `type`, `sourceName`, `sourceVersion`, `device`, `unit`, `creationDate`, `startDate`, `endDate`, `value`. Some records have `<MetadataEntry key value/>` children; HRV records carry a `<HeartRateVariabilityMetadataList>` of `<InstantaneousBeatsPerMinute bpm time/>`.
- `<Correlation>` groups records into one event (blood pressure pairs, food entries).
- `<Workout>`: `workoutActivityType`, `duration`, `durationUnit`, source, device and dates, with `<WorkoutStatistics>`, `<WorkoutEvent>` (pauses, laps, segments), `<WorkoutActivity>` (multi-sport), `<MetadataEntry>` (indoor flag, elevation, average METs, weather temperature and humidity at the start) and `<WorkoutRoute>` with a `<FileReference path>`. Older exports put totals in attributes; support both.
- `<ActivitySummary>`: one per day with move, exercise and stand values and goals.
- `<ClinicalRecord>`, `<Audiogram>` and rarer elements: kept generically.
- Dates look like `2026-11-29 07:14:23 +1100`, with the offset where the record was made.
- Sleep stages are category values: `HKCategoryValueSleepAnalysisInBed`, `AsleepUnspecified`, `AsleepCore`, `AsleepDeep`, `AsleepREM`, `Awake`.
- Symptoms (fatigue, headache, memory lapse and others) are category records with a severity value, which is how Shortcuts-logged check-ins arrive (F0 test 12).

Apple publishes no schema, and the format has changed between iOS versions without notice. Recent additions to watch for include medications and dose events, the sleep score and hypertension notifications from watchOS 26, sleep breathing disturbances, workout effort scores, workout zones (2026) and menopause states. The parser is **schema-agnostic**: any unknown `type` or element becomes a new raw series automatically, with its unit and a guessed kind, listed in the receipt as "previously unknown type", and kept so a later parser upgrade can interpret it (B2).

### 16.3 Two ingestion lanes

**Lane A, universal.** A dropped file or a picked file gives a `File`. `File.stream()` reads from disk without loading it all, through `fflate`'s streaming unzip in `ingest.worker`, into the byte scanner. Works for a zip, an unzipped `export.xml`, or a dropped `apple_health_export` folder, in the installed app and in a browser.

**Lane B, desktop accelerator (decided in F0).** For files Meridian found on disk, either `fs.readFile` on the zip if the read cap allows, or `spawn("unzip", ["-p", zipPath, "apple_health_export/export.xml"])` streaming stdout to the worker. If neither beats Lane A, auto-import reveals the file in Finder and asks you to drop it.

### 16.4 The byte scanner

- Works on `Uint8Array` chunks with a carry-over buffer for elements split across chunks.
- Skips the DTD, then finds `<Record `, `<Workout `, `<ActivitySummary `, `<Correlation `, `<Me ` and any other element by first byte and a short compare.
- Reads `key="value"` pairs by scanning for `=` and `"`; decodes entities only inside values containing `&`.
- Interns `type`, `sourceName`, `sourceVersion`, `unit` and `device` through a hash of the byte slice.
- Parses dates with a fixed-position parser into Unix seconds plus an offset in minutes, and numbers with a fast parser that falls back to `parseFloat`.
- Handles children (metadata, HRV beat lists, workout statistics and events) and tolerates malformed elements: it logs and skips them, and the receipt counts them.
- Computes each record's **identity hash** as it goes (16.5).
- Target: at least 150 MB/s of XML on Apple Silicon (measured in F0).

### 16.5 Snapshot semantics (A84 and B3)

Every Apple export is a complete snapshot of your history, and an old period can legitimately change between exports: a late sync, an app that rewrote its data, a record you deleted in Health. Meridian therefore reconciles snapshots rather than appending.

1. **Archive digest.** Each import gets a SHA-256 digest of the archive bytes (streamed) and a new snapshot ID. Re-importing an identical archive is detected immediately and changes nothing ("This export is identical to the one imported on 23 Nov").
2. **Normalised identity.** Each record's identity is a canonical tuple: element kind, type, source name, source version, device, unit, creation date, start date, end date, value (as the parsed float's bits), and sorted metadata pairs. Its 64-bit identity hash (two seeds, 128 bits combined) is computed from that tuple.
3. **Buckets.** Records group into buckets by `(type, local month of start date)`, roughly 200 types × 120 months for a long history.
4. **Multiset digests.** Each bucket's digest is the record count plus the sums (mod 2⁶⁴, per seed) of its records' identity hashes. Sums are order-independent and keep multiplicity, so two legitimate identical readings count twice, as the brief requires.
5. **Compare with HEAD.** Buckets whose digest matches the published snapshot are unchanged and cost nothing more. For changed buckets, the worker parses the bucket's records fully and computes the multiset difference against the stored bucket: identities added (with multiplicity) and identities removed.
6. **Classify each change** for the receipt:

| Change | Rule | Receipt wording |
|---|---|---|
| New records | Added identities with start dates after the previous export date | "48,213 new records across 37 types" |
| Late additions | Added identities in older periods | "312 records added to older weeks (mostly heart rate, Oct 2026), likely a late sync" |
| Revisions | A removed and an added identity with the same type, source and times but a different value or metadata | "14 sleep intervals on 12 Nov were revised" |
| Possible removals | Removed identities with no replacement | "Possible removal: 96 step records on 3 Nov from 'Pedometer++'" |
| Unknown types | Types absent from the registry | "2 previously unknown types" |

7. **Completeness checks before publishing.** A snapshot is **incomplete** (never published automatically) if the XML did not close properly, the zip reported an error, the export date is older than HEAD's, or a type with many records in HEAD vanished entirely. A snapshot with possible removals or large revisions to old periods is **ambiguous**: it waits in staging with a review screen. Device overlap (an iPhone and a Watch recording the same walk) is not a removal or duplicate import: it is resolved later by source rules (16.7), and the receipt never confuses the two.
8. **Atomic publish.** New objects are written first; then the new manifest; then `HEAD` is replaced by writing `HEAD.tmp` and renaming it. A crash at any point leaves the previous snapshot intact. A failed or cancelled import simply never moves `HEAD` (rollback is "do nothing").
9. **Invalidation.** Changed buckets map to affected days. Every derived result that depends on those days is marked stale: rolling baselines that include them, model fits and backtests, insights citing facts in those windows, saved questions and bookmarks that pinned the old snapshot (which keep showing the old answer, labelled). They are recomputed for the new snapshot, and the insight lifecycle records "revised by late data" where an answer changed (A73).
10. **Version stamps.** Every derived table, fact and insight stores the snapshot ID, the importer version, the derivation rule versions (dedupe, sessions, day assignment), the method version and the formula version (A87).

**Performance.** A weekly import still inflates and scans the whole XML (unavoidable for a full snapshot), but only hashes most records; full parsing, diffing and storage happen only in changed buckets, usually the last few weeks. Expected weekly import for a 500 MB export: under 25 seconds.

### 16.6 Import review and receipts

The receipt (B1) is a durable record in `journal/imports.jsonl` and a screen with: archive digest, export date, duration and MB/s; the change classes above with counts and drill-downs to the exact records; new sources and devices; days with thin coverage (for example no heart-rate samples for more than 4 waking hours); skipped malformed elements; and the recomputation scope. For an ambiguous snapshot the review screen lists each ambiguous group with "Accept", "Keep previous" and "Inspect", then publishes the accepted result as the new snapshot (the rejected groups carry the previous bucket objects forward, and the decision is recorded).

### 16.7 Normalisation and source resolution (in `derive/`)

- **Units.** Original units are kept on every record. Derived series use canonical units (kilograms, metres, kilocalories, °C, mg/dL for glucose) with a display preference per metric (B4).
- **Local day.** Each record is placed on a calendar day using its own offset, then shown in your display zone (section 18).
- **Sources.** Each source and device pair gets an ID, a label, a category (Watch, iPhone, scale, cuff, third-party app) and a priority. The default puts Apple Watch first, then iPhone, then other apps; you can reorder it, as in Health's Data Sources screen. The priority list is versioned (A83).
- **Cumulative types** (steps, distance, energy, flights, exercise time): split each record's value evenly across the one-minute bins it spans; in each bin keep the highest-priority source with data; sum the bins. Every bin keeps a record of which sources were present and which won, so the duplicate-resolution inspector (A83) can replay it.
- **Discrete types** (heart rate, HRV, weight, SpO₂, blood pressure pairs): keep every sample, tag its source, and prefer the higher-priority source only when two samples fall within 5 seconds.
- **Sleep:** one primary source per night (the watch by default), others only for nights with no primary data; intervals join into sessions when gaps are under 60 minutes; naps (sessions under 3 hours that start between 9 am and 8 pm, configurable) are separate episodes (A16).
- **Workouts:** workouts from different apps that overlap by more than 80% merge, keeping the richer record and noting the other.
- **Acceptance check:** daily step totals match the Health app within 1% on ten days you pick, and every mismatch is explained by the inspector.

### 16.8 Attachments

GPX routes, ECG CSVs and clinical JSON files are stored in `attachments/` by content digest, linked to their parent workout or record by the export's file references, and carried across snapshots the same way as buckets. Routes are simplified (Douglas–Peucker at 3 m) into a display polyline and kept in full for replay.

---

## 17. Data model and storage

### 17.1 Vault layout

```
~/Library/Application Support/Meridian/vault/v2/        (or inside the encrypted volume)
  vault.json                       schema version, settings, source priority versions
  HEAD                             the published snapshot ID
  snapshots/<id>.json              manifest: archive digest, export date, bucket → object map, versions
  staging/<id>/                    a snapshot being imported or awaiting review
  objects/<ab>/<digest>.mrdn       immutable bucket chunks (content-addressed, deflate level 1)
  attachments/<ab>/<digest>.*      GPX, ECG, clinical JSON, imported PDFs and photos
  derived/<snapshot>/              series, pyramids, day table, events, sessions (rebuildable)
  stores/
    logs.jsonl                     check-ins, notes, symptoms, meals, sessions (append-only with edits as new versions)
    plans/<scenario>.json          scenarios, each saved version immutable
    experiments/<id>/              protocol, lock record, assignments, audit chain
    insights.jsonl                 insight lifecycle events
    questions.json, bookmarks.json, canvas/<board>.json, derived-metrics.json, vocabulary.json
  analyst/meridian.sqlite          the analyst mirror (rebuildable)
  ai/ledger.jsonl, ai/memory.json, ai/briefings/2026-W48.json, ai/readthrough/<week>.json
  journal/imports.jsonl, journal/migrations.jsonl
```

Writes are atomic: write `.tmp`, then `rename`. Anything under `derived/` and `analyst/` can be deleted and rebuilt from `objects/`, `snapshots/` and `stores/`; backups therefore skip them.

### 17.2 Object format (MRDN v2)

One object holds one bucket (one type, one month), column by column, lossless for every identity field:

```
header   magic "MRDN" | version 2 | type id | count | base epoch | bucket digest
columns  t_start   Int32    seconds since base
         dur       Uint32   seconds (0 for instant samples)
         t_create  Int32    creation minus start, seconds
         v         Float64  value (category values as enum codes)
         srcdev    Uint16   source + version + device dictionary id (dictionary in the manifest)
         tz        Int8     offset in 15-minute units
         meta      Uint32   offset into the metadata block (0 = none)
         unit      Uint8    unit dictionary id
blocks   metadata (key/value pairs, HRV beat lists, workout statistics and events)
```

About 28 bytes per record before compression. A heavy ten-year archive of around 35 million records takes roughly 1 GB raw and about 300 MB compressed. Objects are shared between snapshots whenever a bucket did not change, so keeping every past snapshot costs only the changed buckets.

### 17.3 Derived series and pyramids

For every metric, after source resolution: pre-aggregated levels at 1 minute (cumulative types), 5 minutes, 1 hour, 1 day and 1 week, each bin holding count, sum, sum of squares, minimum, maximum, last value and a coverage fraction. Charts read the coarsest level that still gives at least one bin per pixel column, so ten years of heart rate costs the same to draw as one week. Inside a bin a min/max envelope keeps spikes visible; at raw resolution, Largest-Triangle-Three-Buckets downsampling simplifies lines. Hit-testing uses a precomputed per-pixel-column index, never a search over raw points.

### 17.4 The day table and events

- **Day table.** One row per local day, about 150 columns: activity (steps, distance, flights, energy as estimates, exercise and stand minutes, non-workout steps), heart (resting, walking, all-sample average, by-context medians, HRV nightly median and sample count, recovery), sleep (in bed, asleep, stages as estimates, efficiency, onset, midpoint, wake, regularity, naps, opportunity), breathing and temperature, body (weight, trend weight, composition), mobility, environment (daylight, audio exposure, weather), logs (every rating, symptom and tag as a column), calendar categories, plans, experiment assignments, coverage flags per domain, and the device mix. Ten years is about 3,650 rows, which stays in memory.
- **Events.** Workouts, sleep sessions and naps, high/low heart-rate and irregular rhythm notifications, ECGs, symptoms, meals, check-ins, tags, life events, chapters, travel segments, device changes, experiments, calendar events.
- **Residency.** Always in memory: the registry, the day table, events and the 1-hour and 1-day pyramids. On demand: 5-minute and 1-minute levels when zoomed below a week; raw objects below a day.

### 17.5 Stores you edit

Logs, plans, experiments, questions, bookmarks, boards, derived metrics and the vocabulary are your own data, not Apple's. They are append-only: an edit writes a new version with a timestamp, so every analysis can be reproduced as of any date, and undo is unlimited (B14).

### 17.6 Query layers

- **Meridian Query (MQ).** A typed JSON query language that every UI tool, saved question, bookmark and Claude tool compiles to. It covers selection, filters (cohorts), alignment, aggregation, matching and method calls. Each MQ query renders to an English description and to a readable pseudo-SQL, which is what "show the query" displays (A74, A100). MQ is read-only by construction.
- **Analyst mirror (SQLite).** After each publish, `derive.worker` writes CSVs for changed buckets and the stores; a short `sqlite3` script replaces the affected rows in `analyst/meridian.sqlite` (tables `records`, `days`, `events`, `sleep_sessions`, `workouts`, `logs`, `plans`, `experiments`, plus views). Claude's `run_sql` tool and Lab's SQL view run `sqlite3 -readonly -safe -json` with a timeout, wrap every query in `SELECT * FROM (…) LIMIT 2000`, and accept only statements that start with `SELECT` or `WITH`. The UI never depends on it, so if F0 test 7 fails, only SQL features disappear.

### 17.7 Browser fallback

Without the desktop vault, the same adapter writes objects and stores to OPFS, then IndexedDB, then memory. Every access is wrapped in `try/catch`, and the UI says plainly when data will not persist.

---

## 18. Time, units and day conventions (B4)

- **Stored:** UTC seconds plus the original offset for every record; the original unit; the original value.
- **Displayed:** Australia/Sydney by default (any IANA zone can be chosen), using `Intl.DateTimeFormat` with the `timeZone` option. Daylight saving changes (first Sunday in October and first Sunday in April in Sydney) produce 23- and 25-hour days; day totals are computed on the real local day, and per-hour charts show the repeated or missing hour explicitly.
- **Weeks** start on Monday (configurable) and are labelled with ISO week numbers.
- **Sleep date rule:** a main sleep session belongs to the local date of waking; naps belong to the date they start; the rule is visible in Settings and in every receipt, and changing it previews the effect on daily and weekly totals before applying (A16).
- **Travel:** offsets on your own records reveal time-zone changes; Meridian proposes travel segments, which you can correct (X14). During travel, charts offer local clock time, home clock time and elapsed time. If the original local clock is uncertain (for example records with a home offset written during a flight), the record is flagged and the receipt offers an explicit correction.
- **Units:** SI by default; per-metric display preferences (kg or lb, km or mi, °C or °F, mmol/L or mg/dL).
- **Body time (A92):** any chart can re-index time as time since waking, time since workout end, or time since any chosen event.

---

## 19. The engine: methods catalogue ("the engine computes")

All methods run locally in `engine.worker`, are deterministic for a given snapshot and settings, and stamp their results with method versions. Sample sizes are always reported as **distinct days or nights**, and uncertainty accounts for serial dependence (consecutive days are not independent).

### 19.1 Baselines: "your normal" (A85)

- A rolling robust baseline per daily feature: median and a spread from the median absolute deviation, over the previous 60 days by default, excluding the period being judged.
- Alternatives you can switch to in any evidence drawer: 28 or 90 days, weekdays only, weekends only, same season last year, a named chapter. The band and the claim's verdict update together.
- A robust z-score for every day and week, and a personal **meaningful-change threshold** per metric (by default the larger of 0.5 baseline spreads and a floor in user units, editable in the insight inbox, A76).

### 19.2 Trends

- Theil–Sen slope with a Mann–Kendall test corrected for autocorrelation (Hamed–Rao), over 4, 12 and 52 weeks.
- Weekday profile and, on long series, seasonal-trend decomposition, so "Mondays are always low" is separated from a real change.
- Exponentially weighted smoothing for trend weight and other noisy series, always drawn with every raw point visible (A34).

### 19.3 Change points and chapters (A43, M10)

- Bayesian online change-point detection on key daily features (resting heart rate, HRV, sleep duration and midpoint, steps, weight trend, ratings). It updates incrementally with each import.
- Each detected change carries a **credible interval for its start** (from the run-length posterior) and an effect size. The change-point detective lays the interval over the context timeline: device changes, travel, exams or tags, logging changes, chapter boundaries.
- A change holding at least 14 days with a meaningful effect becomes a proposed chapter, which you name, edit or reject.

### 19.4 Anomalies and overnight vitals (A19, A31, M11)

- Single-metric anomalies: days beyond about 3 robust spreads.
- **Overnight constellation:** nightly resting heart rate, HRV, respiratory rate, wrist temperature deviation and SpO₂ each as a z-score against their own range; nights where several moved together are highlighted.
- **Competing nightly signals:** nights with ordinary duration but unusual breathing rate, temperature deviation or your own sleep rating.
- **Multi-signal deviation pattern (M11, from the first plan):** when resting heart rate, HRV, respiratory rate and temperature all move unfavourably together for two or more nights, a calm card says "several overnight signals moved together, which sometimes happens when your body is fighting something". It never names an illness.
- Known context (a hard workout, travel, a tagged late night) is attached as a possible explanation, never used to hide the anomaly.

### 19.5 Matching, look-alikes and analogues (A41, A47, A53, A75)

- **Matched-day comparisons.** For an exposure (for example "gym session ending after 7 pm") and an outcome (for example "sleep onset"), each exposed day is matched to unexposed days on weekday type, prior-night sleep (within 45 minutes), calendar category (class day, exam week) and any covariates you add. Coarsened exact matching first; nearest neighbour within a caliper on a Gower distance (which handles mixed types and missing values) second. The result shows every matched pair, every unmatched day and why it failed to match, the estimated difference, and a block-bootstrap interval (resampling whole weeks).
- **Look-alike days.** Nearest neighbours of a specified day or of a feeling ("days like a tired Tuesday") on a feature vector you can see and edit, with each neighbour's distance and the major differences that limit the comparison.
- **Historical analogues for a plan.** The planner's proposed day becomes a feature vector (bedtime, wake time, workout timing and length, class hours, meals if planned); its nearest past days, their dates, distances, and observed outcomes are returned, along with an "analogue quality" bar (how close they really are). Often more informative than a predicted score.
- **Reverse the question.** For an unusual day, each recorded feature's percentile among similar days (same weekday type, nearby season) is ranked, with base rates ("only 2 of your 31 similar Tuesdays had a workout after 9 pm").

### 19.6 Associations and lags (A10, A42)

- Spearman and partial rank correlations between daily features at lags from 0 to 7 days (and hourly lags for intraday features), controlling for weekday.
- The lag explorer shows the relationship's estimate across all explored lags with intervals, and counts the comparisons it implies, feeding the multiplicity control (19.8).
- The relationship map draws an edge only when an association clears the false-discovery threshold and has matched-day support; every edge opens its matched days, estimated difference and a counterexample.

### 19.7 Decompositions (A32, A45, A72)

- **What changed the average (A72).** Kitagawa–Oaxaca decomposition of a weekly change into a mix effect (a different share of day or activity types) and a within-group effect (changes inside comparable groups), with the numerical contribution of each group.
- **Heart rate by context (A32).** All-sample heart rate split into resting, sleeping, walking and workout contexts, with the same decomposition explaining how more workouts can raise the all-sample average while resting heart rate stays steady.
- **Within-week versus between-week (A45).** A hybrid (within/between) model with week-mean centring: the within-week estimate and the between-week estimate are both shown, and reversals are labelled.
- **Interactions (A46).** Subgroup estimates for a narrow question (late workouts on early-wake versus late-wake days), each with its count and interval, and an explicit interaction estimate.

### 19.8 Robustness, multiplicity and counterexamples (A48, A49, A50)

- **Multiverse.** A finding is recomputed across reasonable alternatives: baseline window, source choice, matching rule, outlier policy and day-assignment rule. A specification curve shows how many agree, and which choices flip the conclusion.
- **False-discovery control.** Tests are grouped into families (one exposure across many outcomes, or one pair across many lags); Benjamini–Hochberg controls the false-discovery rate within each family. Anything found by broad search is labelled **exploratory** until it reproduces on later weeks that were not used to find it (a holdout that grows with every import). Reproduction promotes it to **replicated** (A73).
- **Counterexamples.** For every highlighted pattern, the best-recorded days where the opposite happened, plus a leave-one-week-out influence check that flags a result driven by one unusual week.

### 19.9 Forecasts, backtests and calibration (A20, A57, A88)

- **Gate.** A forecast for an outcome is shown only if a rolling-origin backtest (train on the past, predict the next week, repeat across at least 8 test weeks) beats the **weekday median of the last 4 comparable weeks** by at least 10% in mean absolute error, with adequate recent coverage of that outcome. Errors are reported in user units ("off by 22 minutes on average, versus 31 for the simple baseline").
- **Models.** Start simple: weekday median, then a regularised linear model on lagged features, then gradient-free quantile regression where data supports it. Nothing uses future information; feature selection happens inside each training window.
- **Intervals.** Split-conformal intervals calibrated on the backtest residuals, so an advertised 80% interval is checked against reality.
- **Calibration report (A88).** How often each advertised interval contained the outcome, against its nominal level, alongside the baseline's error on the same dates.
- **Uncertainty fan (A57).** Horizons of 1, 2 and 4 weeks; the fan stops at the horizon where backtesting says skill is lost, and the baseline is drawn beside it.
- **Retirement.** A model whose rolling skill falls below the gate for four consecutive weeks is retired, and the forecast disappears with a note.
- **Never:** calorie-driven weight forecasts, medication-driven alertness predictions, or anything about organ function.

### 19.10 Personal response curves (A54)

A smooth curve (LOESS, or a penalised spline with a monotonicity option) of a next-day outcome against a supported variable such as bedtime, drawn only within the observed range, with conformal prediction bands and a density rug showing where your observations are. Outside the observed range the curve stops.

### 19.11 Routine archetypes (A44)

k-medoids clustering of days on a Gower distance over partially observed day profiles (sleep timing, activity timing, workouts, class hours, logs), with the number of clusters chosen by silhouette. Each archetype shows its medoid day, the features that define it, and why a given day was assigned. You can rename, merge or reject an archetype; rejections are remembered.

### 19.12 Visual pattern search (A9)

Your sketch is resampled and z-normalised, then compared with every window of the target series using MASS (an FFT-based sliding distance) at the matching pyramid level, and re-ranked with dynamic time warping inside a Sakoe–Chiba band whose width is the timing tolerance. Windows with low coverage are excluded. Each match reports its similarity, coverage and an explanation of where it differs.

### 19.13 Sleep methods (A11–A20)

- Sessions, stages (as device estimates), awakenings, wake after sleep onset and efficiency per night (A11).
- Sleep Regularity Index, social jet lag (weekday versus weekend midpoint), and the regularity clock: every night of a period stacked on a 24-hour dial, with separate bedtime and wake drifts (A12).
- **Sleep-opportunity accounting (A13):** planned time in bed (from plans), recorded time in bed, recorded sleep (estimate) and unaccounted time, kept as separate quantities.
- **Fragmentation (A15):** nights of similar total duration with different interruption counts, paired with next-day ratings.
- **Nap-aware ledger (A16):** naps, split sleeps and main sessions reconciled under a chosen date convention, with a preview of how a post-midnight nap changes daily and weekly totals.
- **Schedule-shift recovery (A17):** after a marked shift (travel, daylight saving, end of exams), the number of well-recorded nights until sleep timing returns within your previous range.
- **Light timing (A18):** if time in daylight is recorded, earlier versus later daylight exposure against later sleep timing, matched on season and wake time.
- **Next-night forecast (A20):** sleep onset or duration under the forecast gate (19.9).

### 19.14 Movement and training methods (A21–A30, X4)

- Training load: Banister TRIMP from duration and heart-rate reserve; acute (7-day) and chronic (42-day) exponentially weighted loads and their balance, as calculated quantities.
- **Recovery traces (A23):** sessions aligned at exercise end; heart-rate decline curves compared; Apple's one-minute recovery value used where present, Meridian's own estimates labelled separately.
- **Training response curve (A22):** pace against heart rate for comparable activities, grades (grade-adjusted pace from GPX elevation) and durations, by month, with markers where sessions stop being comparable.
- **Ghost replay (A21):** two routes aligned by cumulative distance (nearest-point projection onto a shared polyline), scrubbed by distance, showing where pace or heart rate diverged.
- **Best-duration curves (X4):** mean-maximal pace or power for every duration from 5 seconds to 2 hours, rejecting windows that span gaps longer than 10 seconds.
- **Training mix (A24):** weekly time by activity type, optionally weighted by perceived effort, flagging weeks with similar totals but a different mix.
- **Effort versus performance (A28):** perceived exertion against pace, power or heart rate; sessions that felt hard despite ordinary output, with the surrounding sleep and notes.
- **Movement substitution (A29):** exercise time, non-workout steps and total movement on gym days against similar weekdays.
- **Interrupted blocks (A30):** breaks from pause events, timestamp gaps or your tags; pace and density with and without breaks, with the rule shown.
- **Strength progression (A26) and bouldering (A25):** from logs (section 23): session volume, peak load and repetitions at fixed load per exercise; attempts by grade and style.
- **Walking mechanics (A27):** speed, step length, asymmetry and double-support time compared at matched walking speeds, alongside phone-carrying and source coverage changes.

### 19.15 Body, heart and environment methods (A33–A40, A81–A86)

- **Comparable HRV windows (A33):** SDNN readings compared at similar times of day and contexts (overnight only, or the morning reading), with sample counts and a toggle excluding unusually dense sessions (such as Breathe sessions).
- **Weight with context (A34):** every weigh-in kept; smoothing by a local-level model; filters by device and time of day; a slope-stability indicator that warns when sparse or differently timed weigh-ins make the trend unstable.
- **Blood-pressure pairs (A39):** each systolic/diastolic pair kept with its device and time; like-for-like comparisons (seated, morning) when those contexts were recorded.
- **Noise exposure (A38):** headphone and environmental sound separately, as time above each level, with the commutes, workouts or listening sessions that contributed most.
- **Device-change bridge (A82):** during an overlap between two devices, the paired difference (Bland–Altman bias and limits of agreement) on comparable periods; the trend is bridged by the estimated offset only if the limits are narrow enough, otherwise the trend is broken with a visible seam.
- **Coverage (A81):** samples per hour per metric per device, as a heat map.
- **Recording bias (A86):** sampling intensity by context (for example heart-rate density during workouts versus rest), and a model of whether a self-rating was logged given the day's context, which flags "ratings logged mostly on bad days".

### 19.16 Composite scores (optional)

Readiness (0 to 100) from the first plan remains available as an optional calculated quantity, off the headline, with its weights in a waterfall you can edit. Cardio fitness is shown against labelled population references. Mobility trends are shown as recognised markers of healthy ageing, not diagnoses.

### 19.17 Analysis gates (from the brief)

1. A question and its minimum useful effect are defined before a finding is promoted to the briefing.
2. Sample size is distinct days or nights; serial dependence is handled with week-block bootstrap and effective sample sizes.
3. Broad searches control multiplicity and require reproduction on unseen weeks.
4. No future data enters feature engineering, matching pools for forecasts, or model selection.
5. Forecasts are compared with the weekday median on rolling holdouts, report error in user units, and pass interval-coverage checks.
6. A forecast needs meaningful gain and adequate recent coverage for that outcome; models that deteriorate retire.
7. Experiments follow section 22; medication experiments are outside this design.

---

## 20. The evidence system

### 20.1 Facts

Every number the engine produces for display or for Claude is a fact:

```json
{
  "id": "f:sleep.onset.week.median",
  "label": "Sleep onset, weekly median",
  "value": "00:52", "unit": "clock", "kind": "device_estimate",
  "comparison": {"baseline": "00:21", "window": "2026-09-29..2026-11-23", "rule": "median of previous 60 days"},
  "n": {"nights": 6, "of": 7}, "coverage": 0.86,
  "sources": ["Apple Watch"], "exclusions": ["1 night not recorded"],
  "snapshot": "s_2026-11-30T03:12Z", "versions": {"importer": "1.4.0", "derive": "2.1.0", "method": "baseline-robust@1"},
  "receipt": "r:sleep-onset-w48"
}
```

`kind` is one of the seven maturity kinds in section 11.5. `receipt` points to the full evidence receipt (A87).

### 20.2 Tool results

Every tool call Claude makes returns a result with an ID (`r:…`) and a stored copy of the rows it returned, so a number Claude quotes from a tool result can be checked exactly like a fact.

### 20.3 Insight candidates and their lifecycle (A71, A73, A76)

- **Scoring.** Size of change against your threshold, confidence (distinct days, interval width), robustness (share of the multiverse that agrees), novelty, relevance to your goals and actionability.
- **States.** `candidate` → `shown` → `supported` / `weakened` / `replicated` / `retired`, plus `snoozed` and `dismissed`. Each import re-evaluates every non-retired insight on the new snapshot and records the transition with its evidence.
- **Resurfacing.** A dismissed insight returns only if its evidence changes materially (its estimate moves by more than its threshold, or it replicates).
- **Inbox controls.** Per-metric thresholds, snooze for a period, pin a question.

### 20.4 Validation of Claude's text

1. Parse the output (JSON contract in section 24.3).
2. Every cited ID must exist in the payload: facts (`[f:…]`) or tool results (`[r:…]`).
3. Every number in a sentence must match a cited fact or a value in a cited tool result within its displayed rounding; times and dates are normalised before comparison.
4. Language must match maturity: a sentence citing an association must not use causal verbs ("caused", "made", "led to"); a device estimate must not be described as measured exactly.
5. Numbers from a Pro-lane Analyst session that cannot be reproduced locally are shown with a distinct "computed by Claude, not re-checked" marker (section 24.6).
6. A sentence that fails is removed; the card says "1 statement removed: could not be verified" with a link to the raw reply in the Transparency Ledger.

### 20.5 Evidence receipts (A87)

Generated for every fact and every chart: the formula in words and symbols, source devices and apps, record count, distinct days or nights, coverage by day, exclusions and their reasons, the snapshot, all version stamps, and a "Reproduce" button that re-runs the computation and diffs the result.

### 20.6 Bookmarks and saved questions (A80, A90)

- A **bookmark** stores a selection, an MQ query, filters and a snapshot ID. It reopens exactly as saved, or can be explicitly re-run on the latest snapshot with a diff.
- A **saved question** stores a versioned definition (the MQ query and its term definitions). Each import re-runs the same version, records the answer, and flags when either the definition (you edited it) or the evidence (new or revised data) changed the answer.

---

## 21. The What if? engine (A51–A60)

### 21.1 Model

```ts
type Scenario = {
  id: string; week: IsoWeek; base: "usual" | "calendar" | ScenarioId
  blocks: Block[]; constraints: Constraint[]; priorities: Priority[]
  savedVersions: SavedVersion[]          // immutable: plan + three answers as displayed + versions
}
type Block = {
  id: string; kind: "sleep" | "class" | "shift" | "study" | "meal" | "workout" | "commute" | "commitment" | "free"
  start: LocalDateTime; end: LocalDateTime   // may cross midnight
  locked: boolean; bufferBefore?: Minutes; bufferAfter?: Minutes   // e.g. gym travel and shower time
  source: "you" | "usual" | "calendar"; label?: string
}
type Constraint =
  | { type: "noOverlap" } | { type: "minDuration", kind, minutes }
  | { type: "window", kind, earliest, latest } | { type: "keep", blockId }
  | { type: "weeklyTotal", kind, min?, max? }
```

Scenarios live in `stores/plans/` and never touch history. The planner reads history only to derive the usual week and to retrieve analogues.

### 21.2 The usual week

For each weekday, the median bedtime, wake time and workout slots from the last 8 comparable weeks (excluding marked travel and exams unless you include them), each with its spread, so "usual" is visibly a range.

### 21.3 Exact arithmetic (runs every frame of a drag)

- **Sleep opportunity:** the sum of planned in-bed windows, per night and per week.
- **Free time:** waking hours minus all non-free blocks and buffers.
- **Conflicts:** overlaps between blocks, including buffers, flagged before any benefit is computed.
- **Time-budget substitution (A55):** "add 30 minutes of walking" asks where the time comes from (leisure, an open gap, sleep opportunity) and shows the arithmetic for each choice.
- All of this is exact and labelled "=" (section 11.5).

### 21.4 History and forecast panels

- **History:** analogue retrieval (19.5) for each changed day, run in `planner.worker` with results cached by the day's feature vector; an outside-experience score (A58) from the distance to the nearest analogues, which marks scenarios with almost no personal precedent.
- **Forecast:** only outcomes whose model passed the gate (19.9); otherwise the panel names what to log and for how long.

### 21.5 Solver (A56, A60)

- **Representation:** 15-minute slots for one week (672 slots), blocks as intervals with movable starts and adjustable lengths within their constraints.
- **Minimum-change search (A60):** given a goal ("+3 h weekly sleep opportunity, keep work and gym"), find the smallest edit, measured in minutes moved plus a penalty per day changed. For the common sleep-opportunity family the problem separates by night (each night's feasible earlier-bedtime or later-wake range is bounded by locked blocks and buffers), so a dynamic programme over nights finds the exact optimum and every tie. Other goals use beam search over block moves with a feasibility check, reporting the best found and the gap to a lower bound.
- **Trade-off frontier (A56):** enumerate feasible schedules under your constraints, score them on your priorities (sleep opportunity, gym hours, evening flexibility, study hours), and show the Pareto-optimal set as a small scatter of distinct weeks, each with its cost in hours for each benefit. Choosing one opens it as a scenario.

### 21.6 Plan versus actual (A59)

When you save a scenario for next week, Meridian freezes: the blocks, the arithmetic, the analogues shown, the forecast intervals shown, and every version stamp. After the next import, Week and What if? show three distinct tracks for each day: intended timing, actual behaviour, and forecast error. The saved forecast is never recomputed.

### 21.7 Calendar input (X3)

Next week's events from the Google Calendar connector (through `mcp`) or an ICS file, converted into categories (class, shift, exam, social, appointment) by rules you edit; titles and locations can be discarded at import if you prefer. Apple Calendar can be read through `osascript` after macOS's own Automation prompt.

---

## 22. The experiments engine (A61–A70)

### 22.1 Protocol

```ts
type Protocol = {
  id: string; question: string
  conditions: [Condition, Condition]          // e.g. "10-min walk after lunch" vs "no walk"
  primaryOutcome: { metric: MetricId | LogType, measuredAt: string, window: string }
  meaningfulDifference: { value: number, unit: string }      // A65, chosen in advance
  design: { unit: "day", blocking: "weekday" | "classDay" | "none", carryoverBufferDays: number, durationDays: number }
  exploratoryOutcomes: MetricId[]             // allowed, but reported separately
  seed: string                                // randomisation seed, stored
}
```

### 22.2 Scheduling (A62, A63)

Eligible days are randomly allocated to conditions within blocks (for example each weekday type gets both conditions equally often), using the stored seed so the allocation is reproducible. Where yesterday's routine could affect today, a carryover buffer excludes the first day after a switch from analysis, or a lagged analysis is pre-specified; the readout shows results under each plausible carryover assumption. Skipped days stay recorded with their original assignment.

### 22.3 Lock and audit (A64)

Before the first day, the protocol is serialised canonically and hashed (SHA-256 via WebCrypto). Every later event (assignment shown, rating logged, day skipped, protocol amendment) appends a record containing the previous record's hash, forming a tamper-evident chain in `stores/experiments/<id>/audit.jsonl`. The primary outcome and comparison cannot change after lock; additional things you noticed remain available as exploratory results, labelled.

### 22.4 Precision preview (A66)

From your past values of the outcome, Meridian fits a simple autocorrelated model (AR(1) around a weekday profile), simulates trials of 2, 4 and 6 weeks with your typical missingness, and shows the distribution of interval widths against your meaningful difference: "With 2 weeks you would usually be unable to tell a 1-point difference; with 6 weeks, about 70% of the time you could."

### 22.5 During the trial (A67)

Today's assignment appears in the tray menu and on Week; the outcome rating is requested at its measurement time; adherence (assigned, done, not done, unknown) and missing ratings are tracked per condition, and a warning appears if one condition keeps losing its busiest days.

### 22.6 Readout (A68), replication (A69) and value of information (A70)

- **Readout:** the estimated difference with an interval (randomisation inference plus a week-block bootstrap), every observation plotted, the number of independent blocks, adherence, and one of four verdicts against the meaningful difference: better, worse, no meaningful difference, or inconclusive (the interval spans the threshold).
- **Replication:** a repeat during another part of the semester; the original, the repeat and an inverse-variance combined estimate side by side.
- **Value of information:** for any open question, the smallest extra input that would answer it, with its expected effect on precision (for afternoon fog: "a ten-second rating at 3 pm on ordinary days as well as difficult ones").

### 22.7 Boundaries

Low-risk routine changes only: timing of sleep, meals, caffeine, walks, workouts, screens, light, study blocks. Medication, supplement dosing and anything requiring clinical supervision are refused with a one-line explanation. Any trial can be stopped at any time; stopping is recorded, not hidden.

---

## 23. Logging and check-ins (B10, A3, A25, A26, A35–A37, A77, X2, X5, X8, X11)

### 23.1 Entry types and scales

| Entry | Fields | Notes |
|---|---|---|
| Rating | energy, focus, fog, mood, alertness, soreness, appetite, perceived effort (RPE), sleep quality | 1–7 scales with fixed anchors, the same everywhere; RPE uses the 0–10 CR10 scale |
| Symptom | type, intensity, onset, body location (Atlas pin), notes | Fog has one-tap intensity and onset (A36) |
| Meal | time, size (light, normal, large), optional photo or description, optional nutrients | A missing meal log is unknown, never "skipped"; "skipped" is its own explicit entry (A35) |
| Caffeine | time, drink, optional estimated mg (kept separate from the time) | X5 distinguishes coffee time from amount |
| Session | bouldering: attempts per problem, gym grade scale, style, perceived difficulty; strength: exercise, sets, reps, load | A25, A26 |
| Medication (display only) | name as you write it, scheduled, taken, skipped or unknown, time | A37: chronology for review; never dose advice |
| Context | tags, life events, travel, exams, shift ends | Become timeline markers and covariates |
| Note | free text, optionally dictated | |

Every entry stores **recorded at** and **refers to** times. If they differ by more than 2 hours, the entry is marked **retrospective**, which analyses can include or exclude (A77). Scheduled prompts record whether they were answered, so a missing answer is "unknown", not a value.

### 23.2 Capture lanes

| Lane | How | Time to log | Lands in |
|---|---|---|---|
| Mac, anywhere | `⌥⇧L` floating quick-log panel (overlay permission), or `N` inside Meridian | Under 10 s | Log store directly |
| Mac, scheduled | Neutral prompts at random times inside windows you choose (for example one between 2 pm and 4 pm), so ordinary days are recorded as well as difficult ones | Under 10 s | Log store |
| iPhone | A Shortcut (provided as a step-by-step recipe in the in-app guide) on the Lock Screen, Action Button or Home Screen that asks for a rating and appends one JSON line to `iCloud Drive/Meridian/inbox/<date>.jsonl` | 2 taps | Inbox, ingested within a minute while Meridian runs (F0 test 11) |
| Apple Watch | A Shortcut using "Log Health Sample" for symptom types (for example Fatigue severity), which arrives in the next Health export | 2–3 taps | Weekly export (F0 test 12) |
| Native companion (X1, X2, optional F9) | A small Swift iPhone and Watch app with complications for one-tap energy, fog, effort and soreness, writing to the same inbox | 1 tap | Inbox |

Inbox line format (versioned, deduplicated by `id`):

```json
{"v":1,"id":"7f3c…","type":"rating","scale":"energy","value":4,"refersTo":"2026-11-30T15:02:00+11:00","recordedAt":"2026-11-30T15:02:09+11:00","via":"shortcut-iphone"}
```

### 23.3 CSV import with column mapping (B10, X6)

Drop any CSV (an air-quality sensor's export, a strength-training app's sets, a spreadsheet of ratings). Meridian previews the first rows, guesses column roles (timestamp, value, unit, category), lets you map and name them, infers the time zone, shows coverage, and saves the mapping for next time. Indoor environment data (PM2.5, temperature, humidity, CO₂) becomes Environment lanes; logged device state (purifier on and its setting) becomes a context column.

### 23.4 Factor vocabulary (X5)

All tags and factors live in one vocabulary. Meridian suggests merges for spelling variants ("cofee", "coffee"), separates related but different factors (coffee time versus estimated caffeine), and previews how a merge would change prior analyses before applying it. Fable can propose merges; you confirm.

### 23.5 Study-performance diary and alertness task (X8, A14)

An optional fixed-time alertness rating, plus a 3-minute psychomotor vigilance task in the app (random intervals of 2 to 10 seconds, reaction to a visual stimulus, timed with `performance.now()`; lapses over 500 ms counted). Results chart practice effects, interruptions and missed sessions, and feed the morning alertness map (A14): alertness by time since waking and by clock time.

### 23.6 Food log with confirmation (X11)

Drop a meal photo (from Photos or an iPhone share to the inbox) or type a description; Fable (with image input) prefills the meal, time and a portion guess; you confirm portions or leave them unknown. Guessed nutrients are stored separately from label-derived values and are never mixed in one total without a label.

---

## 24. The intelligence layer, with full-data mode ("Fable interprets")

### 24.1 Lanes and what each one sees

| Lane | How it reaches Claude | What Claude receives by default | Best for |
|---|---|---|---|
| **R: `sample`** (default) | The artifact's `sample` capability, on your Claude plan, naming `claude-fable-5-2` | Per call up to 256 KiB: checked facts, the week at 5-minute resolution, every sleep interval, workout and log entry of the week, about 180 days of the day table, the memory and the long view; plus read-only tools that reach any record in the vault | The weekly briefing, Ask, chart explanations, experiment design, food photos |
| **P: Pro lane** (add an API key) | Direct Claude API through `curl`, billed to the API | Everything R gets, plus your entire history in one 1M-token Deep Read, uploaded tables for code execution, programmatic tool calling into your local SQL, and batch jobs | Deep Reads, Analyst sessions, the historical Read-through, long Ask conversations that keep context for months |
| **Offline** | No network | Nothing leaves the Mac | Standard questions when offline; the deterministic briefing |
| **Local model** (optional) | `curl` to a local model server on `localhost:11434` if you install one | Your question and the metric dictionary | Freer phrasing for offline questions |

Full-data mode is on by default (section 2.2). A single switch in Settings turns it off, which reverts R and P to facts-only payloads like the first plan.

### 24.2 Calls and settings

| Feature | Lane, model and tier | Effort | Payload | Tools | Images | Trigger |
|---|---|---|---|---|---|---|
| Weekly briefing (A71) | R: `claude-fable-5-2`, fallback `complex` | `high` | Full-data week payload (24.4) | Yes, up to 3 rounds | Optional: the week's three key charts | After publish, or `⌘G` |
| Ask | R: `claude-fable-5-2` | `medium`; "Think harder" uses `high` | Question, selection, recent conversation turns, memory | Yes | Optional | You send a message |
| Ask Deep | P: `claude-fable-5-2` | `high`, or `xhigh` on request | Deep Read context (24.5), cached | Yes, plus code execution | Yes | Toggle in Ask |
| Explain this chart | R: `claude-fable-5-2` | `low` | The chart's data and the selection | No | The chart as PNG | `E` |
| Question-to-chart parsing (A74) | Offline grammar, then R `quick` tier | (none) | The question and the metric dictionary | No | No | Typing in Ask, Lab or `⌘K` |
| Micro-copy ("3rd latest bedtime this month") | R `quick` tier, one JSON call per view | (none) | Facts for the view | No | No | View load, stable prompt |
| Chapter and archetype naming | R `default` | `low` | The change or archetype facts | No | No | New change point or archetype |
| Competing explanations (A78) and missing-explanation prompts (A77) | R: `claude-fable-5-2` | `high` | The change, its decompositions, matched days and context | Yes | No | Opening a change in the evidence drawer |
| Experiment design help and readout narration | R: `claude-fable-5-2` | `high` | Protocol, history of the outcome, precision preview | Yes | No | Designer and readout screens |
| Factor merge suggestions (X5) | R `default` | `low` | Vocabulary and counts | No | No | Vocabulary screen |
| Receipt and data-quality explanation | R `default` | `low` | The receipt, coverage and source facts | No | No | "Explain" on a receipt or the coverage map |
| Food photo prefill (X11) | R: `claude-fable-5-2` | `medium` | Photo and time | No | Yes | You add a meal photo |
| Lab report extraction (X10) | R (pages as images) or P (PDF) | `medium` | The report | No | Yes | You import a report |
| Appointment packet text (X9) | R: `claude-fable-5-2` | `high` | The chosen range, concern and measures | Yes | No | Packet builder |
| Read-through week notes (24.7) | P batch, or R for a week you open | `medium` | One week at fine resolution | No | No | After import, or "Read this week" |

Every feature checks `result.modelApplied` (R) or the response's `model` field (P). If Fable did not answer, a small "answered by a fallback model" note appears.

### 24.3 Prompt structure and the briefing contract

`sample` has no system prompt, so each call sends a leading user turn with stable instructions, then data, then the request. Following the Fable 5.2 guidance:

1. **The reason.** "You are writing the weekly health briefing for Devesh, who reads it on Sunday evening to decide what to look into and what to try next week. He is not a clinician. He has chosen to share all of his data with you so the briefing can be as insightful as possible."
2. **Ground rules.** Use the provided facts and tool results; cite each number as `[f:ID]` or `[r:ID]`. Use association language for associations ("linked with", never "caused"). No diagnosis, dose advice or organ-function claims; when something is worth a clinician's attention, say so plainly and calmly. Prefer the strongest contrary example over a confident story. If the week was thinly recorded or nothing changed meaningfully, say so. Give a short statement of the evidence rather than your reasoning.
3. **The reader.** A version of Anthropic's "Communicating clearly" block: write for an intelligent, low-context reader; lead with the point; plain words; full sentences.
4. **The output contract** (below), with one example.
5. **The data**, in a fixed order: facts, the week's fine-resolution tables, the day table, events and logs, last week's saved plan and forecast, memory and the long view.

What the prompts avoid: "be brief" or "don't think" (ignored at `medium` and above), hard word-count rules (they make prose choppy), and requests to reveal reasoning (they invite `reasoning_extraction` refusals).

```json
{
  "headline": "one sentence",
  "coverage_note": "string or null",
  "changed": [{ "title": "", "body": "text with [f:…]/[r:…]", "ids": [], "maturity": "association|device_estimate|…",
                "contrary_example": {"date": "YYYY-MM-DD", "body": "", "ids": []},
                "chart": {"metric": "", "from": "", "to": "", "overlay": null}, "confidence": "low|medium|high" }],
  "held_up":   [{ "insight_id": "", "status": "supported|weakened|replicated|retired", "body": "", "ids": [] }],
  "plan_vs_actual": { "body": "", "ids": [] },
  "measure_next": [{ "question": "", "smallest_input": "", "why": "", "ids": [] }],
  "experiment_suggestion": { "question": "", "conditions": ["", ""], "outcome": "", "duration_days": 28 },
  "questions_for_you": [""]
}
```

Validation is section 20.4. The deterministic briefing (built from the same facts with templates) is always on screen first, so Fable's version is an upgrade, never a dependency.

### 24.4 Full-data payload and tools (R lane)

**Weekly payload, about 150 to 220 KiB:**

| Part | Approximate size |
|---|---|
| Instructions and output contract | 6 KiB |
| Checked facts and insight candidates, with receipts' key fields | 30 KiB |
| The week at 5-minute resolution: heart rate, HRV readings, respiratory rate, steps, active energy (estimate), as compact CSV | 40 KiB |
| Every sleep interval of the week with stage, source and confidence; naps | 8 KiB |
| Workouts with statistics, events and a 30-second heart-rate curve; route summaries | 12 KiB |
| Every log entry, symptom, meal, tag and calendar category of the week | 6 KiB |
| About 180 days of the day table, 40 key columns | 40 KiB |
| Last week's saved plan, forecast and actuals; active experiments | 6 KiB |
| Memory (24.8) and the Read-through long view (24.7) | 20 KiB |

**Tools** (read-only page functions; results under 32 KB, with an ID and a stored copy):

| Tool | Returns |
|---|---|
| `list_metrics()` | Every series with family, unit, date range, sources, coverage and accuracy notes |
| `get_records({metric, from, to, cursor})` | Raw records (after or before source resolution, as asked), paged |
| `get_series({metric, from, to, resolution, agg, align?})` | Aggregated points from the pyramids, optionally event-aligned |
| `get_days({from, to, columns})` | Day-table rows |
| `get_night({date})` / `get_workout({id})` | Everything about one night or one session, including the next day's ratings |
| `run_sql({query})` | Read-only SQL over the analyst mirror (17.6), up to 2,000 rows |
| `run_method({method, params})` | Any engine method: `matched_days`, `analogues`, `lag_scan`, `changepoints`, `decompose_change`, `within_between`, `robustness`, `counterexamples`, `response_curve`, `pattern_search`, `cohort_count`, `backtest` |
| `get_receipt({id})` | The evidence receipt for a fact or chart |
| `get_logs({from, to, types})` | Log entries with recorded-at and refers-to times |
| `render_chart({spec})` | The app draws a real chart inline and returns `rendered` |
| `propose_selection({selection})` | A "Go to" chip; nothing changes until you click |
| `propose_tag`, `propose_experiment`, `propose_merge` | Confirm cards only; nothing is written without you |

No tool can delete or overwrite anything, because text inside data (for example a third-party `sourceName` or a note) can influence what Claude calls next. Each `execute` updates the status line with a real step ("Matching 214 evenings…").

### 24.5 Deep Read (P lane)

One request holds your whole history in Fable 5.2's 1M-token context:

- the full day table at about 80 columns for every day you have (roughly 500,000 tokens for ten years; proportionally less for fewer years);
- every event (workouts, sleep sessions, notifications, ECG classifications, tags, chapters, travel, device changes, experiments);
- every log entry;
- the last 8 weeks at 5-minute resolution for key signals;
- facts, memory and the Read-through journal.

Token counting sizes the request before sending; if it would exceed about 900,000 tokens, older years drop to weekly resolution first. The long, stable part goes first and is cached (5-minute cache, refreshed by each follow-up), so a session of follow-up questions costs a fraction of the first call. Facts and tool results go in as search result blocks so citations map to IDs natively. A Deep Read can run interactively (Ask Deep) or as a weekly batch whose result is collected at the next launch.

### 24.6 Analyst sessions (P lane)

For questions that need real computation across everything ("Across all my years, does training load predict my HRV two days later, controlling for sleep?"):

- Meridian uploads the analyst tables with the Files API (day table, events, logs, 5-minute pyramids for key signals; raw records only for periods the session asks for), split by year to stay under 500 MB per file, and reuses them for the session.
- Fable runs Python in code execution (`code_execution_20260521`). With programmatic tool calling, its code can also call Meridian's local `run_sql` and `run_method` tools in loops, so the heaviest tables never need to leave the Mac and only filtered results enter its context.
- Charts Fable produces come back as files and appear in Ask; its numbers are re-checked: Meridian re-runs the equivalent MQ or SQL locally where possible and marks each number "re-checked" or "computed by Claude, not re-checked".
- A task budget caps the run, and the cost estimate is shown before it starts.

### 24.7 Read-through: Claude reads every week (P batch; R on demand)

- One request per historical week, each with that week at fine resolution plus the surrounding month's day table, asking for structured week notes: notable observations (cited), context Claude would want to know, and questions. Results are stored in `ai/readthrough/<week>.json`.
- In the P lane the whole history is submitted as one batch at half price; results are collected whenever Meridian next opens. In the R lane, Meridian reads only the current week automatically and any week you open with "Read this week" (it never loops through history on its own, to respect `sample`'s rate limits).
- A reduce step turns all week notes into a **long view** (a few pages: recurring patterns, seasons, chapters, open questions) used in every later prompt.
- When a snapshot revises an old week, that week's note is marked stale and re-read in the next batch.

### 24.8 Memory across weeks

`sample` remembers nothing, so Meridian keeps memory in the vault (`ai/memory.json`, up to 32 KB), editable in Settings: your goals in your words and as tracked targets; life events; a digest of each of the last 12 briefings; your reactions to cards (useful, already knew, wrong, tell me more), which feed insight scoring; and Claude's own open questions. In the P lane, the API memory tool is backed by the same local files.

### 24.9 Cost estimates (P lane, list prices, before any plan discounts)

| Job | Typical size | Estimated cost |
|---|---|---|
| Weekly briefing on P instead of R | 60K tokens in, 6K out | About US$0.70 |
| Deep Read, interactive, first call | 500K in (5-minute cache write), 10K out | About US$5.40 |
| Each follow-up within the cache window | 500K cached reads plus about 5K new in, 3K out | About US$0.25 |
| Deep Read as a weekly batch | 500K in, 10K out at batch prices | About US$2.20 |
| Read-through, per week | 40K in, 2K out at batch prices | About US$0.20 (about US$52 once for five years of history; US$0.20 a week after) |
| Analyst session | 100–300K in across turns, plus code execution time | Shown before each run |

In the R lane these calls draw on your Claude plan's usage instead; F0 test 4 measures what a full-data briefing uses.

### 24.10 Offline and local-model lanes (A100)

- **Offline grammar.** Standard questions ("how did my resting heart rate change since September", "sleep on gym days versus other days", "days with fog after short nights", "average HRV on Mondays") parse into MQ with editable term definitions, show the proposed query in plain English, run it, and show the result with its receipt.
- **Local model (optional).** If you install a local model server, phrasing the grammar cannot parse goes to it with the metric dictionary, and must come back as valid MQ, which is validated and shown before it runs. It never writes anything.

### 24.11 Voice: the private weekly audio briefing (X13)

The verified briefing is split into lines (headline, each card, plan versus actual, questions) and spoken with `tts.speak([...lines])` in your chosen voice and rate (`tts` allows up to 2,000 characters per call; longer briefings are queued with `add`). `onLine` lights up the card and opens its chart, so each line is a chapter marker; `onPosition` drives a progress ring; `Space` pauses. Offline, or if `tts` is unavailable in the installed window, `say` speaks the same lines, and "Export audio" writes an `.m4a` (via `say -o` and `afconvert`) with a chapter list. The narration is built from the same validated text as the written briefing, never generated separately.

### 24.12 Context through connectors (X3, X7)

Through the `mcp` capability, each only after you allow it: Google Calendar for next week's commitments (What if?) and daily categories (class, shift, exam), and AccuWeather for daily weather. Open-Meteo through `curl` is a no-account alternative for historical weather at a suburb-level location you type (never derived from GPS). Weather is marked as an approximation of outdoor exposure, with the source, timestamp and station distance.

### 24.13 Pro lane mechanics

- **Key storage.** You paste an API key once. Meridian stores it in the Keychain by writing an `add-generic-password` command to `security -i` on stdin, so the key never appears in a process list, and reads it back with `find-generic-password -w`.
- **Requests.** `curl` reads its header configuration (including the key) from stdin with `--config -`; the request body is written to a temporary file with owner-only permissions and passed with `--data-binary @file`, then deleted. Streaming responses (`-N`) are parsed as server-sent events from stdout chunks.
- **Conversations.** Long Ask Deep conversations stay append-only: a frozen system prompt and tool list, new weeks announced as mid-conversation system messages, compaction for conversations spanning months, so the preserved-thinking prefix check always passes. Server-side fallbacks are enabled for refusals, and a fallback answer is labelled.
- **Effort.** `xhigh` is available for Deep Reads and Analyst sessions on request.

### 24.14 Transparency Ledger

Every Claude call is logged locally with time, lane, feature, model requested and applied, input and output size, estimated cost (P lane), the full payload and the raw reply (payloads kept 90 days by default, adjustable). It is searchable in Evidence, and entries can be deleted. It exists so you can always see exactly what Claude was given, not to restrict it.

---

## 25. Privacy, security and safety

### 25.1 Privacy (B13)

- **Where data lives.** On your Mac only: the vault, its backups and any exports you make. No server-side artifact storage is declared, the published page holds no personal data, and there is no analytics or telemetry containing health data.
- **What Claude receives.** In full-data mode, whatever helps the question, as described in section 24, from actions you take or from the post-import briefing (which you can turn off). Anthropic's 30-day retention for Fable 5.2 applies. The Transparency Ledger shows every payload.
- **Two narrow defaults remain:** precise GPS coordinates are summarised to route shapes, distances and elevation unless you turn on "Send precise routes"; and the ECG header's name and date of birth are dropped at parse time (they add nothing to analysis).
- **Shareable outputs** (appointment packets, printed reports, the shareable route view) apply redaction: privacy zones of 500 m around frequent start and end points, no timestamps on routes, no device serials, and only the measures you choose (A97, X9).
- **Selective deletion.** Delete a date range, a source, a type or a log category from the vault; Meridian writes a new snapshot without them and can also purge old objects that only the deleted data used.

### 25.2 Security

- Everything from the export, the inbox, CSVs and connectors is untrusted text: rendered with `textContent`, never `innerHTML`; links only if they start with `https://`.
- Claude's tools are read-only; anything that would change data comes back as a confirm card.
- Child processes run fixed commands with argument arrays, never shell strings built from file names; file names from Downloads and the inbox are validated; at most four children run at once.
- `sqlite3` runs with `-readonly -safe`; SQL is limited to `SELECT` and `WITH`, wrapped in a row limit and a timeout.
- Secrets (API key, vault passphrase) live in the Keychain and never appear in process arguments, the vault, logs or the page.
- Deletion of your own files goes through `shell.trashItem`, and only for files you approved.
- The vault is protected by FileVault or Meridian's encrypted volume; backups are encrypted images (section 14).

### 25.3 Health safety

- Meridian is a personal wellness tool, not a medical device. That line appears in Settings, in every printed report, and wherever a flag could worry you.
- Red-flag patterns get a calm card suggesting a clinician, never a diagnosis: oxygen saturation repeatedly below 90%, repeated irregular rhythm notifications, high or low heart-rate notifications, blood pressure pairs repeatedly in a high range, or the multi-signal overnight pattern persisting for several days.
- No dose suggestions, no medication-driven predictions, no calorie-driven weight forecasts, no inference of organ function from indirect measurements.
- Accuracy notes per metric in the dictionary reflect validation evidence: heart rate shows small average bias with individual variation; sleep stages and steps are moderately accurate; energy expenditure often has large errors, so it is always labelled an estimate and never drives a forecast.
- Fable's tone instructions forbid alarmism and false reassurance alike. `refused` responses are handled gracefully: the card says Claude could not help with that request, and nothing breaks.

---

## 26. Performance budgets

Measured on your Mac and published with the hardware, archive size and peak memory (brief milestone 5).

| Measure | Target |
|---|---|
| First import of a 1 GB `export.xml` | Under 60 s (stretch 30 s), peak memory under 1.5 GB |
| Weekly import of a 500 MB export with a few changed weeks | Under 25 s, including receipt |
| Re-import of an identical archive | Under 5 s (digest match) |
| Cold start to an interactive Week view | Under 1.2 s |
| A cached selection change across all panels | Under 100 ms |
| An uncached selection change | Under 400 ms, with skeletons after 120 ms |
| Scrubbing and zooming | Display refresh rate (120 fps on ProMotion): under 8 ms per frame, under 2 ms of JavaScript; never below 60 fps during common gestures |
| Atlas orbit and hover | 60 fps minimum on Tier 2 meshes |
| Planner drag arithmetic | Within the same frame as the drag |
| Minimum-change search | Under 1 s for the sleep-opportunity family; under 5 s otherwise, with progress |
| Thinking indicator after any Claude action | Under 50 ms |
| Weekly Fable briefing | 30 to 120 s end to end, streaming from the first card |
| Published page | Under 4 MB, plus supporting files loaded on demand |

Reduced motion has its own budget: every animation replaced by a cross-fade under 120 ms.

---

## 27. Accessibility (B14)

- Every function is reachable by keyboard, with a visible focus ring and a logical tab order; the shared selection has keyboard parity (section 9.2).
- Every chart has a "View as table" toggle, a text summary for screen readers and exact-value tooltips; new insights are announced through an ARIA live region.
- The Atlas has a parallel region list for VoiceOver and keyboard (A1).
- Direction of change and maturity are never colour alone: arrows, signs, glyphs and line styles too. Palettes are checked for colour-vision deficiencies and contrast in F2.
- `prefers-reduced-motion` and `prefers-contrast` are respected; a high-contrast theme and a fully designed light theme exist.
- Audio chart exploration (A96) lets you compare series by ear with keyboard control.
- Text scales with the system setting; nothing important is below 12 px; touch targets in quick log are at least 44 px.
- Empty states explain what is missing and how to get it; onboarding includes demo data.

---

## 28. Testing and verification

### 28.1 Synthetic data (built first, in F1)

A seeded generator writes realistic Apple Health exports (10 MB to 3 GB) with a ground-truth manifest, including:

- **Two cumulative exports** of the same person a week apart (the brief's starting fixture), and a series of weekly snapshots for longer tests;
- legitimately identical readings (same type, time, source and value twice);
- an exact duplicate re-import; old additions (late sync); a corrected historical night; a removed source's records; an incomplete snapshot (truncated XML) and a corrupted zip; malformed elements; unknown new types;
- daylight-saving transitions in Sydney, sleep over midnight, naps after midnight, travel across zones, mixed units;
- iPhone and Watch overlap for steps and distance; a device change with an overlap period;
- planted patterns with known effects: a change point in resting heart rate, a tag with a known next-day effect, a lag-2 association, a within/between reversal, a recording bias (ratings logged mostly on bad days), an afternoon fog pattern linked to short nights with counterexamples, and a null dataset with no effects at all;
- ECG CSVs, GPX routes with a repeated route, clinical JSON with lab observations, CSV sensor files and inbox check-in lines.

The generator also builds the **demo vault** shipped in the artifact (brief deliverable).

### 28.2 Unit, property and golden tests

- Date parsing across offsets and daylight saving; day assignment rules; nap conventions.
- Identity hashing and multiset digests: order independence, multiplicity, and correct added/removed sets under random edits (property tests).
- Source resolution: no double counting under any overlap; duplicate inspector replays match totals.
- Pyramids match raw data at every level; object format round trips; atomic publish survives a simulated crash at every step.
- Engine methods against known answers (hand-worked fixtures for matching, decomposition, BH, bootstrap, change-point onset, backtest gates, calibration).
- Planner arithmetic, including cross-midnight blocks and simultaneous commitments; solver optimality on small exhaustive cases.
- Experiment randomisation reproducibility from the seed; audit chain tamper detection.
- Golden tests: the facts and deterministic briefing for fixed synthetic vaults are snapshot-tested.

### 28.3 The brief's acceptance tests (run in the real interface with Playwright)

Listed per milestone in section 30. Four demonstrations are required before F3 closes: the four-night schedule example, an exact duplicate re-import, a corrected historical night, and the empty state for an unsupported forecast.

### 28.4 AI evaluation

Twenty fixed synthetic weeks with expected findings; the briefing must mention each planted pattern, cite valid IDs, never state an unverifiable number, use association language for associations, report thin coverage when planted, and offer a contrary example where one exists. Run for the R lane and the P lane. The validator itself is tested with adversarial outputs (wrong numbers, causal verbs, missing IDs).

### 28.5 Visual and interaction review

Playwright screenshots of every destination in both themes at 1440 by 900 and at phone width, plus frame-time traces for scrubbing, Atlas orbit and planner drags. Fable reviews screenshots with its high-resolution vision against sections 11 and 12. In F8, computer use drives the installed app through the full weekly ritual.

### 28.6 Real-data checks

- **Calibration (F1):** Meridian's inventory of your real export is reviewed with Fable (section 31.7) to tune the registry and parser.
- **Spot checks:** daily totals for ten days you choose, compared with the Health app; every difference explained by the duplicate inspector.
- **Soak test (F8):** four consecutive weekly imports of your real exports, each with its receipt reviewed.

---

## 29. The feature ledger

Every feature from the brief, its extensions and the first plan, with the milestone that delivers it, the inputs it needs, how it is built, its known limits, and the test that proves it. Copy this into `FEATURES.md` with an added **State** column (Planned, In progress, Built, Verified, Limited, Deferred), and update it in the same commit as the code. Nothing is marked Verified without its test passing in the real interface.

**Feasibility summary.** Every one of the 148 features is feasible in the installed artifact. Six depend on an F0 result, an optional install or an outside tool, and each has a stated fallback: A2 (mesh loading), X1 and X2 (a native companion needs Xcode and an Apple developer account, so they are optional after F8, with Shortcut-based lanes delivering most of the value first), X3 via Apple Calendar (needs macOS Automation consent; Google Calendar and ICS work regardless), X7 via Open-Meteo (needs `curl`; AccuWeather works through the connector), and A100's local model (optional install). None had to be dropped.

Inputs shorthand: **XML** = `export.xml`; **Watch** = Apple Watch data in the export; **GPX**, **ECG**, **FHIR** = the export's attachments; **Log** = Meridian's log store; **Plan** = What if? scenarios; **Cal** = calendar connector or ICS; **CSV** = an imported CSV.

### 29.1 Baseline feature groups (B1–B15)

| ID | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|
| B1 | Import: drag the original ZIP, progress and work remaining, cancel or retry, unsupported files identified, a receipt per import | F1 | ZIP or XML | Lanes A/B (16.3), staged snapshots (16.5), receipt (16.6), Portal (M1) | ZIP64 checked in F0 | Cancel mid-import leaves HEAD unchanged; receipt counts match the fixture manifest |
| B2 | Inventory: every record type, source, unit, date range and attachment; unknown types kept | F1 | XML | Schema-agnostic scanner; registry with guessed kinds; raw series for unknowns | Labels for unknown types are guesses until you edit them | Fixture with 3 unknown types lists all three and keeps their records |
| B3 | Reliable history: reconcile snapshots, keep equal-valued readings, isolate source overlap, edits and late arrivals, roll back a failed import | F1 | XML | Multiset digests, classification, review, atomic publish (16.5) | Removal versus incomplete export is a judgement; ambiguous cases wait for you | The brief's milestone 1 list (section 30) |
| B4 | Time and units: raw timestamps, offsets and units kept; Sydney or chosen zone; SI or preferred units; week start; overnight sleep rule | F1 | XML | Section 18 | Original local clock can be uncertain after travel; flagged with a correction | DST and cross-midnight fixtures; unit conversions round-trip |
| B5 | Overview: day, week, month, year and all-time views, custom periods, previous-period comparison, favourites, goals, trend cards with actual values | F2 | XML | Week plus Timeline zoom levels; `C` compare; pinned metrics; goals from onboarding | | Every period view renders from the demo vault with correct comparisons |
| B6 | Browse and search: metric dictionary with definitions and sources, raw sample tables, date and device filters, workout lists, sort, bookmarks, keyboard navigation | F1 (dictionary, raw tables), F5 (bookmarks) | XML | Evidence › Inventory; raw table virtualised list; A90 bookmarks | | Search finds any metric by name or synonym; raw table opens from any chart point |
| B7 | Charts: line, bar, distribution, calendar and scatter; units on axes; accessible tables; missing-data marks; sample counts; exact-value tooltips | F2 | | Chart kit (15.2) with maturity styles (11.5) and coverage (11.6) | | Each chart type passes screenshot review and "View as table" |
| B8 | Core domains: activity rings, steps, distance, flights, activity minutes, heart rate, resting HR, HRV, workouts, sleep, weight | F2 | XML, Watch | Derive and day table (17.4); Timeline lenses | Energy is a device estimate with large errors | Ten-day spot check against Health within 1% for steps |
| B9 | Conditional domains: respiration, temperature, oxygen, cardio fitness, hearing, mobility, nutrition, mindfulness, mood, symptoms, cycles, blood pressure, glucose, clinical data | F6 | XML, FHIR | Registry entries and lenses per domain; each activates only when its data exists | State of Mind appears absent from exports (F0 test 12) | Each domain fixture activates its lens; absent domains show what would enable them |
| B10 | Logging: quick notes, timestamped tags, editable self-ratings, context and meals, scheduled versus completed events, CSV import with column mapping | F2 (quick log), F5 (CSV mapping) | Log, CSV | Section 23 | | Ten-second quick log from the hotkey; CSV mapping saved and reused |
| B11 | Routine planning: recurring activities, time budgets, goals, scenario save, duplicate and undo, weekly review; planned kept apart from measured | F3 | Plan | Section 21 | | A scenario never changes a historical query result (hash of history before and after) |
| B12 | Portability: CSV or JSON for selected records, original attachments, printable PDF summaries, accessible chart exports, encrypted backup, restore, selective deletion | F1 (backup, restore), F7 (exports, deletion) | | `fs` exports, `print()`, `hdiutil` images (14), selective deletion (25.1) | | Restore onto a clean install reproduces the same facts; deleted range absent from all views and the mirror |
| B13 | Privacy: local account protection, encrypted storage or a required encrypted volume, Keychain secrets, offline mode, permission controls, no analytics with health data | F1 | | FileVault check or `hdiutil` volume, Keychain via `security`, permissions panel, Transparency Ledger | Offline launch depends on F0 test 14 | Settings shows the protection in force; no network calls except Claude lanes (verified by a network trace) |
| B14 | Usability: responsive layouts, light and dark, high contrast, reduced motion, VoiceOver labels, keyboard operation, undo, onboarding with demo data, clear empty states | F2 onward, audited F8 | | Sections 7, 11, 12, 13, 27 | | Accessibility audit checklist in F8; keyboard-only weekly ritual |
| B15 | Maintenance: data-version migrations, diagnostics without personal content, last-import date, storage usage, reproducible demo mode, recovery if an update fails | F1 (basics), F8 (complete) | | Versioned schema folders, safe mode, diagnostics export (14) | | Migration from v2 to a test v3 schema with rollback; diagnostics file contains no values or free text |

### 29.2 Explore your body and your day (A1–A10)

| ID | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|
| A1 | Clickable 3D body atlas: rotate, tap a region to open its measurements, trends and records; unmeasured regions show what evidence is needed | F2 | XML | Three.js, Tier 1 procedural mesh with 40 regions, ID-buffer picking, region map (10.3) | Navigation aid only; it cannot say which tissue a measure reflects | Click each region in the demo vault opens the right metrics; an empty region shows its "would need" list |
| A2 | Anatomical layers: silhouette to cardiovascular, respiratory, musculoskeletal or sensory, keeping the selected week | F6 | | Tier 2 meshes from Z-Anatomy (CC BY-SA 4.0), meshopt-compressed supporting files, layer slider | F0 test 6; fallback to smaller inline meshes | Switching layers keeps `Selection` unchanged (state diff is empty) |
| A3 | Body-specific history: pin soreness to a location, revisit to see notes, sessions and time to next symptom-free entry | F2 | Log | Surface pins (region plus barycentric coordinate) in the log store; region history panel | A workout label cannot identify which muscle hurt; the UI says so | Forearm soreness scenario (10.9, example 1) |
| A4 | Whole-body time scrubber: week by week, systems changed against baseline; insufficient coverage has a distinct texture | F2 | XML | Per-region weekly deviation from facts; hatch shader for low coverage | | A fixture week with no sleep data shows the head region hatched, not neutral |
| A5 | Linked chart selections: drag across Tuesday evening and every panel focuses there, with a breadcrumb back | F2 | | Shared selection store (section 9) | | Brush on heart; map, workout, sleep and journal panels update; `⌫` restores the full week |
| A6 | Day replay: workouts, walks, meals and sleep on one clock, animating only measured intervals, skipping to changes or gaps | F2 | XML, Log | Timeline replay mode with a clock face; `J`/`K` jump | | Replay skips a planted 3-hour gap and stops at a planted change |
| A7 | Zoom from years to samples, showing the aggregation and keeping short peaks | F2 | XML | Pyramids, min/max envelopes, LTTB (17.3) | | A planted 2-minute heart-rate spike is visible at every zoom level |
| A8 | Event-aligned timelines: stack gym evenings around workout end or mornings around waking | F2 | XML | `Selection.alignment`; query worker re-indexes series around anchors; median and spread | | Two sessions ending at 19:00 and 21:00 overlay at t = 0 |
| A9 | Visual pattern search: sketch a shape, retrieve similar segments with timing tolerance, coverage and an explanation | F5 | XML | MASS plus banded DTW on pyramids (19.12) | Very long ranges at fine resolution are searched at a coarser level first | A planted rise-and-fall shape is retrieved in the top 3 |
| A10 | Metric relationship map: select a metric, unfold associated variables; each edge opens matched days, difference and a counterexample | F5 | XML, Log | Associations that pass FDR and matched-day support (19.6) | Associations, not causes; labelled | Planted lag-2 association appears; null dataset shows no edges |

### 29.3 Read sleep and daily rhythms (A11–A20)

| ID | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|
| A11 | Night fingerprint: stage strip with breathing, heart rate and awakenings on one clock; stages marked as estimates; gaps as gaps | F2 | Watch | Night view from sessions and 1-minute series | Stages are wearable estimates | Planted unrecorded hour renders as a gap |
| A12 | Sleep regularity clock: a semester stacked on a 24-hour dial; later wake, later bedtime or both | F6 | Watch | Radial chart; separate bedtime and wake drift estimates | | Planted weekend wake shift is attributed to wake time |
| A13 | Sleep-opportunity accounting: planned time in bed, recorded sleep and unaccounted time kept separate | F3 | Plan, Watch | 19.13 and planner arithmetic | Actual sleep stays an estimate | Four-night example adds exactly 3 h of opportunity |
| A14 | Morning alertness map: alertness by time since waking and clock time | F6 | Log | Ratings plus wake times; 2D binned map with counts | Needs morning ratings | With fewer than 10 ratings it shows what to log instead |
| A15 | Fragmentation explorer: similar-duration nights with different interruptions, with next-day ratings | F6 | Watch, Log | Matched nights on duration; interruption counts | | Planted fragmented nights pair with their unfragmented matches |
| A16 | Nap-aware sleep ledger: naps, split sleeps, overnight episodes; choose a wake-date convention and preview totals | F1 (rule), F6 (ledger view) | Watch | Session builder (16.7) and rule preview (18) | | Post-midnight nap fixture changes daily totals exactly as previewed |
| A17 | Schedule-shift recovery: mark travel, daylight saving or end of exams; count nights to return to your range | F6 | Watch, Log | 19.13 | Needs well-recorded nights | Planted shift returns after the known number of nights |
| A18 | Light-timing comparison: earlier versus later daylight with later sleep timing, matched on season and wake time | F6 | XML (time in daylight) | Matched-day method on daylight timing | Daylight is a device estimate; needs a recent Watch | Absent data shows the empty state |
| A19 | Competing nightly signals: ordinary duration but unusual breathing, temperature or rating | F6 | Watch, Log | 19.4 | | Planted night with high respiratory rate and normal duration is listed |
| A20 | Next-night forecast with a benchmark: onset or duration range only if it beats the weekday median; error in minutes | F4 | Watch | Backtest gate, conformal intervals (19.9) | Often fails the gate; then hidden with a reason | Null-ish fixture hides the forecast with "did not beat baseline" |

### 29.4 Understand movement, workouts and recovery (A21–A30)

| ID | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|
| A21 | Workout ghost replay: two walks or runs on the same route, scrubbed by distance | F6 | GPX | Distance alignment (19.14); dual polylines, no basemap by default | No map tiles offline; route shapes on a dark ground | Two fixture runs diverge at the planted kilometre |
| A22 | Training response curve: pace versus heart rate for comparable activities, grades and durations, by month | F6 | XML, GPX | Grade-adjusted pace; comparability filters | Few comparable sessions limits it | Planted fitness gain shifts the curve |
| A23 | Post-workout recovery traces: aligned at exercise end; Apple's one-minute recovery where present; own estimates labelled | F6 | Watch | 19.14 | | Apple value and Meridian estimate shown with different maturity glyphs |
| A24 | Training mix map: the week by activity type, sized by duration and optionally effort; same totals, different mix | F6 | XML, Log | Treemap-style weekly mix | | Planted mix change with equal totals is flagged |
| A25 | Bouldering session notebook: attempts, grade scale, style, difficulty; compare similar grades; styles needing more attempts | F6 | Log | Session log type (23.1) | Requires your log | Logged fixture sessions produce the comparison |
| A26 | Strength progression: sets, reps, load; volume, peak and reps at fixed load per exercise | F6 | Log, CSV | 19.14 | Requires a log or import | Fixture CSV import yields three separate trends |
| A27 | Walking mechanics explorer: speed, step length, asymmetry, double support at similar speeds; phone-carrying and coverage changes shown | F6 | XML (iPhone mobility) | Matched-speed comparison | Depends on carrying the phone | Planted asymmetry change at matched speed is detected |
| A28 | Effort versus performance: RPE against pace, power or heart rate; hard-feeling ordinary sessions | F6 | Log, XML | 19.14 | Needs RPE logs | Planted session surfaces with its prior night |
| A29 | Movement substitution: did gym add activity or displace walking | F6 | XML | Non-workout steps on gym days versus matched weekdays | | Planted displacement shows a negative non-workout difference |
| A30 | Interrupted exercise blocks: breaks from pauses, gaps or tags; pace and density with and without | F6 | XML | Workout events and gaps; transparent rules | | Fixture with pause events computes both versions |

### 29.5 Connect measurements to everyday life (A31–A40)

| ID | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|
| A31 | Overnight vitals constellation: overnight HR, breathing, temperature or oxygen against their own ranges | F6 | Watch | 19.4 | Temperature is a deviation estimate | Planted multi-signal night is selectable |
| A32 | Heart rate by context: resting, walking, workout and sleep; why the all-sample average can move while resting HR holds | F6 | Watch | 19.7 | | Planted extra-workout week shows the composition effect numerically |
| A33 | Comparable HRV windows: SDNN at similar times and circumstances; counts; excluding dense sessions | F6 | Watch | 19.15 | SDNN from short readings is noisy | Excluding a planted Breathe session changes the estimate as expected |
| A34 | Weight trend with context: smoothing with every point kept; device and time-of-day filters; unstable-slope warning | F6 | XML (scale) | 19.15 | No calorie-based forecast | Sparse fixture triggers the instability warning |
| A35 | Meal-timing explorer: first and last meal timing against appetite or afternoon energy; missing versus skipped | F6 | Log | Meal entries (23.1) | Needs meal logs | Missing logs are excluded, not treated as skipped |
| A36 | Afternoon fog investigator: one-tap intensity and onset; compare similar afternoons across sleep, lunch, caffeine, study and exercise, with contradicting days | F2 | Log, XML | Quick log, matched afternoons (19.5), counterexamples (19.8), recording-bias check (A86 basic) | Needs fog logs, ideally on ordinary days too | Fog scenario (10.9, example 3), including the "logged only on difficult days" warning |
| A37 | Medication history overlay: scheduled, taken, skipped and unknown; symptom notes alongside; no dose advice | F6 | Log, XML (medications) | Display-only lanes | No inference about which medication caused anything | UI has no dose or causal text; a validator test fails any such Claude sentence |
| A38 | Noise and listening exposure: headphone and environmental separately; which sessions contributed most | F6 | XML | 19.15 | | Planted loud commute ranks first |
| A39 | Blood-pressure pair viewer: each pair with device and time; like-for-like comparisons | F6 | XML (cuff) | Correlation records kept as pairs | Contexts only if recorded | Pairs never split in any table |
| A40 | ECG tracing desk: zoom, measure between points, original classification, attach symptoms, share | F6 | ECG | 512 Hz strip on a standard ECG grid with calipers; export via print | No interpretation beyond the device's classification | Caliper measurement equals the fixture's known interval |

### 29.6 Discover patterns that survive scrutiny (A41–A50)

| ID | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|
| A41 | Matched-day comparisons: pair on weekday, prior sleep and schedule; open every pair and the unmatched days | F2 | XML, Log, Cal | 19.5 | Small pools give wide intervals; shown | Planted effect recovered within its interval; unmatched days listed with reasons |
| A42 | Lag explorer: hours to days; how the relationship varies; extra comparisons flagged | F5 | XML, Log | 19.6 | | Planted lag-2 effect peaks at lag 2 |
| A43 | Change-point detective: sustained changes with an onset interval; context on the same timeline | F5 | XML | 19.3 | | Planted change found with its true date inside the interval |
| A44 | Routine archetypes: cluster days; show why; rename or reject | F5 | XML, Log, Cal | 19.11 | | Three planted day types recovered |
| A45 | Within-week versus between-week effects, both visible | F5 | XML, Log | 19.7 | | Planted reversal shows opposite signs |
| A46 | Interaction explorer: subgroup estimates with counts and uncertainty | F5 | XML, Log | 19.7 | Subgroups shrink fast; counts always shown | Planted interaction detected; null shows none |
| A47 | Look-alike day finder: closest historical days with features and differences listed | F3 | XML, Log, Plan | 19.5 | | Query day's nearest neighbours match the fixture's ground truth |
| A48 | Robustness controls: recompute across windows, sources, matching and outlier rules | F5 | | Multiverse and specification curve (19.8) | | Planted fragile finding flips under one choice and says which |
| A49 | False-discovery control with reproduction on unseen weeks | F5 | | BH within families; growing holdout (19.8) | | Null dataset yields no promoted findings over 52 simulated weeks |
| A50 | Counterexample finder: well-recorded opposite days; one-week-driven results flagged | F2 (basic), F5 (influence) | | 19.8 | | Planted one-week outlier flagged by the influence check |

### 29.7 Change your plans and inspect possible futures (A51–A60)

| ID | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|
| A51 | Editable future week: drag sleep, study, meals, workouts and commitments; free time, opportunity, conflicts and buffers recalculate immediately | F3 | Plan, Cal | Section 21 | | Four-night example; cross-midnight shift; two simultaneous commitments flagged |
| A52 | Side-by-side futures: usual week and two alternatives with shared constraints | F3 | Plan | Shared constraint set across scenarios | | A locked class appears identically in all three |
| A53 | Historical analogue forecast: most similar past days, dates and closeness | F3 | XML, Log | 19.5 | Thin history means weak analogues; quality bar shows it | Fixture plan retrieves the planted analogue days |
| A54 | Personal response curves with prediction intervals and data density | F4 | XML, Log | 19.10 | Stops outside the observed range | Curve truncates at the observed bedtime range |
| A55 | Time-budget substitution: where 30 minutes would come from, with arithmetic | F3 | Plan | 21.3 | | Arithmetic matches hand calculation for three sources |
| A56 | Schedule trade-off frontier: materially different feasible weeks with costs in hours | F3 | Plan | 21.5 | Heuristic beyond simple goals; gap reported | Frontier on a small exhaustive case equals brute force |
| A57 | Uncertainty fan: 1, 2, 4 weeks; stops where skill is lost; baseline beside | F4 | | 19.9 | | Fan stops at the horizon where the fixture model loses skill |
| A58 | Outside-experience detector: no precedents; calculable effects only | F3 | Plan | Analogue distance threshold (21.4) | | Unprecedented scenario shows arithmetic and an "unsupported" list, no estimate (brief demo) |
| A59 | Plan-versus-actual replay: intended, actual and forecast error as three tracks | F3 | Plan | Frozen saved versions (21.6) | | Saved forecast unchanged after a new import and a model update |
| A60 | Minimum-change search: smallest edit achieving a goal, with equal alternatives | F3 | Plan | 21.5 | | "+3 h opportunity, keep work and gym" returns the optimal edit and all ties |

### 29.8 Run experiments on your own routines (A61–A70)

| ID | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|
| A61 | Personal experiment designer | F5 | Log | 22.1, guided flow (10.6) | Low-risk routines only | Medication question is refused with an explanation |
| A62 | Balanced scheduling with retained assignments | F5 | | Seeded blocked randomisation (22.2) | | Same seed gives the same schedule; weekday balance holds |
| A63 | Carryover-aware comparisons | F5 | | Buffers and lagged analyses (22.2) | | Results shown under each carryover assumption |
| A64 | Outcome lock and audit trail | F5 | | SHA-256 hash chain (22.3) | | Editing an audit line is detected |
| A65 | Meaningful-difference threshold chosen in advance | F5 | | Protocol field; readout drawn against it | | Readout verdict uses the locked threshold |
| A66 | Precision preview for 2 versus 6 weeks | F5 | Log history | AR(1) simulation (22.4) | Needs some history of the outcome | Simulated interval widths match an analytic check |
| A67 | Adherence and missingness view | F5 | Log | 22.5 | | Planted busy-day dropout in one arm triggers the warning |
| A68 | Experiment readout, including "inconclusive" | F5 | Log | 22.6 | | Fixture trial with no effect returns inconclusive or no meaningful difference |
| A69 | Replication tracker | F5 | | Inverse-variance combination (22.6) | | Combined estimate matches the hand calculation |
| A70 | Value-of-information prompts | F5 | | 22.6; also drives Week's "measure next" | | Fog scenario suggests ordinary-day ratings |

### 29.9 Make each weekly import tell a story (A71–A80)

| ID | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|
| A71 | Weekly change briefing: the few changes that matter; every sentence opens chart, denominator, dates, comparison and source | F1 (deterministic), F2 (Fable) | XML | Facts, insight scoring, templates, then Fable with validation (24.3) | | AI evaluation (28.4); thin-coverage week says so |
| A72 | What changed the average: mix versus within-group, with numbers | F5 | XML | Kitagawa–Oaxaca (19.7) | | Contributions sum to the total change exactly |
| A73 | New, replicated and retired insights across imports | F5 | | Lifecycle (20.3) | | Planted transient pattern retires; planted stable one replicates |
| A74 | Question-to-chart workbench: plain English, editable definitions, then the chart | F2 (basic), F5 (full) | | Offline grammar, then Fable to MQ (17.6, 24.2) | | "late gym days vs next morning" shows its definitions before running |
| A75 | Reverse the question: an unusual day's uncommon features with base rates | F5 | XML, Log | 19.5 | | Planted unusual Tuesday ranks its planted feature first |
| A76 | Insight inbox with memory: thresholds, snooze, pins, resurfacing on material change | F5 | | 20.3 | | Dismissed insight returns only after its estimate moves past threshold |
| A77 | Missing-explanation panel: relevant unmeasured context; add a timestamped note; retrospective marked | F5 | Log | Fable plus rules (24.2); recorded-at versus refers-to (23.1) | | Retrospective note excluded by the toggle |
| A78 | Competing explanations side by side | F5 | | Decompositions and matched alternatives; Fable narrates (24.2) | | Planted two-cause change shows both, with what each explains |
| A79 | Weekly visual replay: a short, scrubbable recap of the nights and sessions behind the changes | F5 | | Sequenced views from the briefing's charts; pause opens evidence | | Every frame links to an evidence drawer |
| A80 | Saved question monitoring with definition and evidence changes flagged | F5 | | 20.6 | | Revised history flags "evidence changed"; edited definition flags "definition changed" |

### 29.10 See exactly what the data can support (A81–A90)

| ID | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|
| A81 | Coverage map by hour, metric and device | F1 | XML | 19.15 | | Planted watch-off nights are blank, not low |
| A82 | Device-change bridge: overlap difference; old, new and overlap traces; break if indefensible | F6 | XML | Bland–Altman (19.15) | Needs an overlap period | Planted offset is estimated; no-overlap fixture breaks the trend visibly |
| A83 | Duplicate-resolution inspector: replay how overlapping records became a total; switch priorities; compare with a checked Health total | F1 | XML | Per-bin source record (16.7) | | Switching priority changes the total by the fixture's known amount |
| A84 | Snapshot time machine: the app as of an earlier export; late additions, corrections and disappearances | F1 (data), F5 (full UI) | | Manifests over immutable objects (17.1) | | Opening the previous snapshot reproduces its facts byte for byte |
| A85 | Personal baseline sensitivity: 28 to 90 days, weekdays only, same season | F2 | | 19.1 | | Band and verdict change together in the drawer |
| A86 | Recording-bias diagnostic | F5 (basic in F2) | XML, Log | 19.15 | | Planted bad-day-only ratings flagged |
| A87 | Per-claim evidence receipt | F1 | | 20.5 | | Every displayed number has a receipt; "Reproduce" matches |
| A88 | Forecast calibration report | F4 | | 19.9 | | Coverage of 80% intervals reported against nominal |
| A89 | Evidence maturity labels everywhere | F1 | | 11.5 and the validator (20.4) | | Every chart mark and card carries one of seven kinds |
| A90 | Reproducible analysis bookmarks | F5 | | 20.6 | | Bookmark reopens identically after two later imports |

### 29.11 Use the app as an interactive workspace (A91–A100)

| ID | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|
| A91 | Persistent comparison canvas: nights, workouts, claims and scenarios on one board; synced axes; notes; survives imports | F7 | | Board store (17.5); cards are serialised selections | | Board reopens after an import with cards pinned to their snapshots |
| A92 | Clock-time versus body-time toggle | F2 | XML | `Selection.alignment` (9.1) | | Planted "3 pm dip" that is really "6 h after waking" disappears under clock alignment and appears under wake alignment |
| A93 | Multi-scale calendar lens: semester heat map, magnify in place, compare weekdays with surrounding weeks | F7 | XML | Fisheye calendar (10.4) | | Magnified week keeps neighbouring context visible |
| A94 | Visual cohort builder with survivor counts per filter | F5 | | MQ filter chains (17.6) | | Counts at each step match a direct SQL count |
| A95 | Interactive overlap diagram: intersections with counts, outcomes and dates | F5 | | UpSet-style matrix (12.7) | | Clicking an intersection selects exactly those dates |
| A96 | Audio chart exploration: pitch, silence for gaps, spoken values, keyboard control | F7 | | Web Audio and `tts`/`say` (12.7) | | Gap produces silence; `V` speaks the needle value |
| A97 | Private annotated route atlas with a shareable redacted view | F6 | GPX | Route clustering by start, end and shape; segment splits; redaction (25.1) | No basemap offline | Shared view contains no points within 500 m of home or work |
| A98 | Session-to-system navigation | F6 | XML, Log | Selection entity path (9.3) | | Bouldering session leads to the next night and next rating and back |
| A99 | Build your own derived metric: constrained formula with units, English preview, coverage preview | F5 | | A typed expression language over day-table columns with unit checking | Day-level only at first | "Non-workout walking minutes per campus day" previews coverage before saving |
| A100 | Offline evidence-based assistant: proposed read-only query, then the result; optional local model | F7 | | 24.10 | Local model optional | Ten standard questions answered offline with their queries shown |

### 29.12 Extensions (X1–X15)

| ID | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|
| X1 | Native iPhone sync with HealthKit anchored queries | F9 (optional) | Xcode, Apple developer account | A Swift companion that keeps per-type anchors and writes additions and deletions to the iCloud inbox; ZIP import stays for recovery | Needs a signed app; not an artifact | Anchored deltas reconcile with the next full export with zero differences |
| X2 | One-tap Watch check-ins | F2 (Shortcut lanes), F9 (native) | Shortcuts, Watch | Section 23.2 lanes | Shortcut on Watch subject to F0 test 12 | A 10-second check-in reaches Log within one polling cycle |
| X3 | Read-only calendar context | F3 | Cal | Google Calendar via `mcp`, ICS import, optional Apple Calendar via `osascript` | Apple Calendar needs Automation consent | Categories derived; titles discarded when chosen |
| X4 | Personal best-duration curves | F6 | XML (speed, power) | 19.14 | Rejects windows spanning gaps | Fixture best efforts match brute force |
| X5 | Factor-naming assistant | F5 | Log | 23.4 | | Merge preview shows changed analyses before applying |
| X6 | Indoor environment overlay | F6 | CSV | 23.3 | | Purifier-setting comparison from a fixture CSV |
| X7 | Outdoor environment context | F7 | Connector or `curl` | 24.12 | An approximation of exposure | Source, timestamp and station distance shown on every value |
| X8 | Study-performance diary with an alertness task | F6 | Log | 23.5 | Practice effects | Practice-effect trend shown separately |
| X9 | Appointment packet | F7 | | One-page chronology with original units, devices, selected medication entries and your questions; `print()` | | Packet contains only selected measures and redacted routes |
| X10 | Lab trend notebook | F6 | FHIR, PDF | Structured observations with assay, lab, units and reference intervals; PDF values confirmed by you | No interpretation beyond the lab's own reference interval | Points connect only within the same assay and units |
| X11 | Food log with confirmation | F7 | Log, photos | 23.6 | Guessed nutrients separated | Unconfirmed portions stay unknown |
| X12 | Recording consistency plan | F5 | | VOI engine (22.6) with incremental coverage per entry | | Weigh-in plan shows its coverage gain |
| X13 | Private weekly audio briefing with chapter markers | F2 | | 24.11 | `tts` in the installed window is F0 test 9 | Each line opens its chart as spoken; offline `say` path works |
| X14 | Travel-aware recap | F6 | XML, Log | Offset-based travel segments; local, home and elapsed time (18) | Uncertain zones flagged | Planted trip detected and correctable |
| X15 | Portable personal data dictionary | F7 | | Export definitions, vocabulary, scenarios, analysis and source versions as JSON and readable Markdown | | Re-importing the dictionary into a clean vault reproduces derived metrics |

### 29.13 Meridian features beyond the brief (M1–M18)

| ID | Feature | F | How it is built | Test |
|---|---|---|---|---|
| M1 | The Portal import visualisation | F1 | WebGL2 particles (12.6); reduced-motion progress bar | 120 fps during import on the demo export |
| M2 | Menu bar item | F1 | `tray` with headline numbers and quick actions (14) | Re-created after every reload |
| M3 | Auto-import, Dock badge and Sunday reminder | F1 | Polling, `notification`, `dock.setBadge` (14) | AirDrop to Downloads produces a notification within 60 s |
| M4 | Time needle, range lens and linked scrubbing | F2 | Section 12.3 and 12.4 | Frame budget held while scrubbing ten years |
| M5 | Command palette with natural-language parsing | F2 | Section 13 | "sleep vs HRV last 90 days" renders editable chips |
| M6 | Explain this chart (chart vision) | F2 | Canvas PNG to `sample` with images (24.2) | Explanation cites only the chart's data |
| M7 | Ask with full-data tools | F2 | Section 24.4 | Answers cite tool results; validator passes |
| M8 | Transparency Ledger | F2 | Section 24.14 | Every call logged with its full payload |
| M9 | Global hotkeys and floating quick log | F2 | Section 13 and 23.2 | `⌥⇧L` to saved entry in under 10 s |
| M10 | Chapters | F5 | 19.3 | You can name, edit and reject proposed chapters |
| M11 | Multi-signal overnight pattern card | F6 | 19.4 | Planted pattern triggers a calm, non-diagnostic card |
| M12 | Training load (acute, chronic, balance) | F6 | 19.14 | Matches a hand-computed TRIMP series |
| M13 | Optional readiness score | F6 | 19.16 | Off the headline; weights editable |
| M14 | Widget mode | F7 | Section 14 | Enter and leave without a reload loop |
| M15 | Deep Read | F7 | 24.5 | Token count checked before sending; cost shown |
| M16 | Analyst sessions | F7 | 24.6 | Claude's numbers marked re-checked or not |
| M17 | Read-through and long view | F7 | 24.7 | Revised weeks re-read in the next batch |
| M18 | Year in Review | F7 | Engine facts plus Fable narrative and printable layout | Every number cited and verified |

---

## 30. Milestones and acceptance tests

Each milestone ends with a demo you run on your Mac and a short report that quotes test output. The brief's priority features land in F1 to F3: A71 (F1/F2), A41 (F2), A53 (F3), A51 (F3), A5 (F2), A36 (F2), A8 (F2), A1 (F2), with A81, A83 and A87 underneath in F1.

### F0. Feasibility spike (about 1 week)

- **Goal:** settle the fourteen unknowns in section 3.
- **Deliverable:** a throwaway artifact, installed on your Mac, that runs each test and prints measured numbers; a spike report with a decision for every fork, including the platform gate in section 2.1.
- **Done when:** every row of the table in section 3 has a measured answer and a chosen path; `NOTES.md` records each decision with its reason.

### F1. Prove the weekly loop (brief milestone 1)

- **Ledger:** B1, B2, B3, B4, B6 (dictionary and raw tables), B12 (backup and restore), B13, B15 (basics), A16 (rule), A71 (deterministic), A81, A83, A84 (data), A87, A89, M1, M2, M3.
- **Builds:** synthetic generator and demo vault; scanner, identity hashing and bucket digests; snapshot staging, review, atomic publish and rollback; object store and manifests; derive (source resolution, sessions, pyramids, day table); receipts; inventory and data-source inspector; duplicate-resolution inspector; coverage map; facts, receipts and maturity labels; deterministic weekly briefing with a plain evidence drawer; vault, FileVault check or encrypted volume; backup and restore; window, menus, tray, notifications, auto-import.
- **Acceptance tests (from the brief, all through the real interface):**
  1. Re-importing an identical ZIP changes nothing and says so.
  2. Legitimate same-valued rows are both kept (count 2, not 1).
  3. Old additions appear as late additions in the receipt and update only the affected weeks.
  4. A corrected historical night appears as a revision; the old version stays visible in the time machine.
  5. An incomplete snapshot (truncated XML) is refused and HEAD is unchanged.
  6. Malformed input is skipped and counted, never fatal.
  7. Daylight-saving transitions in Sydney produce correct 23- and 25-hour days.
  8. Sleep over midnight is assigned by the wake-date rule; the rule's preview matches the applied result.
  9. Mixed units convert correctly and keep their originals.
  10. Interrupting mid-import (quit, crash simulation, cancel) leaves the vault consistent.
  11. Selected day totals match your Health app within 1% on ten days you pick, and every difference is explained in the duplicate inspector.
  12. Backup, wipe and restore onto a clean install reproduces identical facts.
- **Demo:** AirDrop an export, see the notification, import, read the receipt, publish, read the deterministic briefing, open any number's receipt.

### F2. Build one polished investigation (brief milestone 2)

- **Ledger:** B5, B7, B8, B10 (quick log), B14 (ongoing), A1 (Tier 1), A3, A4, A5, A6, A7, A8, A11, A36, A41, A50 (basic), A71 (Fable), A74 (basic), A85, A86 (basic), A92, X2 (Shortcut lanes), X13, M4, M5, M6, M7, M8, M9.
- **Builds:** design tokens, interaction kit and both themes; the shared selection store with breadcrumbs; Week; Timeline with lenses, semantic zoom, replay and alignment; linked heart and sleep views; night fingerprint; the Atlas Tier 1 with region panels, pins and the time scrubber; Log with quick log, the floating panel, the iPhone Shortcut recipe and inbox; matched days; the fog investigator; the R lane (full-data payload, tools, validation, Transparency Ledger); Ask; chart explanation; the audio briefing.
- **Acceptance tests:**
  1. Brushing an interval on the heart chart focuses every related chart, map, workout, sleep and journal panel.
  2. The selection survives a trip into raw samples, a receipt and the SQL view, and back.
  3. The same investigation works end to end by keyboard alone.
  4. The Atlas shows precise provenance for every region value and a useful empty state for unavailable measurements.
  5. The forearm scenario and the fog scenario (10.9) run as described, including the "logged only on difficult days" warning.
  6. The AI evaluation (28.4) passes on the R lane; no unverifiable number reaches the screen; consent, fallback and every `sample` error code are handled.
  7. Scrubbing ten years holds the frame budget; a cached selection updates in under 100 ms.
- **Demo:** the weekly ritual with Fable's briefing streaming in, one investigation from a briefing sentence to the body and back, and the audio briefing.

### F3. Ship the What if? planner (brief milestone 3)

- **Ledger:** B11, A13, A47, A51, A52, A53, A55, A56, A58, A59, A60, X3.
- **Builds:** scenarios, usual week, calendar import, blocks and constraints, exact arithmetic, analogues, outside-experience detection, minimum-change search, trade-off frontier, saved versions and plan versus actual.
- **Acceptance tests:**
  1. The four-night example: lights-out 1:00 am → 12:15 am on four nights with a 9:00 am wake adds exactly 3 h 00 min of weekly sleep opportunity, history shows comparable nights, and the forecast panel either shows a gated interval or says what to log.
  2. A move that collides with the gym commute shows the collision before any benefit.
  3. A cross-midnight class or shift computes correctly.
  4. Two simultaneous commitments are flagged.
  5. A scenario outside your experience shows its calculable effects and lists unsupported outcomes, with no invented estimate.
  6. A future scenario never edits historical data (history hash identical before and after).
- **Required demonstrations before F3 closes:** the four-night example, an exact duplicate re-import, a corrected historical night, and the empty state for an unsupported forecast.

### F4. Earn predictive features (brief milestone 4)

- **Ledger:** A20, A54, A57, A88.
- **Approach:** start with one outcome (sleep onset). Record a forecast before a new import, evaluate it after, and add the next outcome only when the first pipeline is reproducible end to end. Report analytical feasibility separately from whether your own measurements support a prediction.
- **Acceptance tests:** the backtest gate hides a forecast that does not beat the weekday median and says why; calibration reports coverage against nominal; a forecast saved in a plan is unchanged after model updates; a deteriorating model retires.

### F5. Patterns and experiments

- **Ledger:** B6 (bookmarks), B10 (CSV mapping), A9, A10, A42, A43, A44, A45, A46, A48, A49, A50 (influence), A61–A70, A72, A73, A74 (full), A75, A76, A77, A78, A79, A80, A84 (full UI), A86, A90, A94, A95, A99, X5, X12, M10.
- **Acceptance tests:** every planted pattern in the synthetic vault is found with correct uncertainty; the null dataset promotes nothing over 52 simulated weeks; experiment schedules reproduce from their seed; the audit chain detects tampering; a no-effect trial reads out as inconclusive or no meaningful difference; saved questions flag definition and evidence changes separately.

### F6. Expand the catalogue (brief milestone 5, first half)

- **Ledger:** B9, A2, A12, A14, A15, A16 (ledger view), A17, A18, A19, A21–A35, A37–A40, A82, A97, A98, X4, X6, X8, X10, X14, M11, M12, M13.
- **Approach:** measured slices, one domain at a time, each with source-specific fixtures (ECGs, routes, labs, cuffs, scales, CSV sensors).
- **Acceptance tests:** each domain's fixture activates its lens and its Atlas region; absent domains show what would enable them; exported routes are redacted; lab points connect only within one assay and unit.

### F7. Workspace, integrations and the Pro lane

- **Ledger:** B12 (exports, selective deletion), A91, A93, A96, A100, X7, X9, X11, X15, M14, M15, M16, M17, M18.
- **Acceptance tests:** a Canvas board survives imports with snapshot-pinned cards; ten standard questions are answered offline with their queries shown; the Pro lane stores its key in the Keychain and never in process arguments (checked with `ps` during a call); Deep Read token counts are checked before sending and costs shown; Analyst numbers are marked re-checked or not; Read-through batches collect on the next launch.

### F8. Harden, benchmark and package (brief milestone 5, second half)

- **Builds:** performance pass; accessibility audit; reduced-motion and high-contrast passes; empty and error states everywhere; the in-app guide (including the Shortcut recipes and backup and restore instructions); migrations and safe mode; computer-use QA of the installed app; the four-week real-data soak test.
- **Acceptance tests:** a multi-year synthetic archive benchmarked on your Mac with published hardware, archive size, peak memory, time to first view and import duration; every budget in section 26 met; offline operation verified (or the Tauri gate taken); restore from a clean install; redaction of exported routes.
- **Brief deliverables:** a working Mac app (the installed artifact), a demo dataset (the synthetic exports and demo vault), and backup and restore instructions.

### F9 (optional). Native companion

X1 and the native half of X2: a small Swift iPhone and Watch app for one-tap check-ins and anchored HealthKit sync into the iCloud inbox. Needs Xcode and an Apple developer account. ZIP import stays as the recovery and portability path.

---

## 31. How to drive Fable 5.2 to build it

### 31.1 Where to build

**Claude Code, with a git repository.** Meridian is a multi-module TypeScript project with workers, a data generator, tests and screenshot checks. Claude Code lets Fable run all of it, review its own screenshots with high-resolution vision, use subagents for parallel work and fresh-context review, and publish the built page with the Artifact tool. You then open the artifact in the Claude desktop app and choose Install as app. Each milestone republishes the same artifact, so the installed app updates in place.

Use a claude.ai chat only for the F0 spike if you want to start before the repository exists.

### 31.2 Settings

- Effort `high` by default. `xhigh` for the scanner, snapshot reconciliation, source resolution, the statistics engine and the solver, where correctness is hard. `medium` for quick UI iterations, with the Finishing-work block in `CLAUDE.md`.
- Hardest problems first: F0, then the snapshot pipeline, before any polish.
- One milestone per session (or a few sessions), with this plan in the repository as `PLAN.md`.

### 31.3 Files in the repository

| File | Purpose |
|---|---|
| `PLAN.md` | This document, unchanged except through recorded decisions |
| `FEATURES.md` | The ledger from section 29 with a State column, updated in the same commit as the code |
| `NOTES.md` | Decision log: one lesson or decision per entry, with the reason; updated rather than duplicated |
| `CLAUDE.md` | Working rules (31.4) |
| `fixtures/` | Synthetic exports and their ground-truth manifests (never real data) |
| `.gitignore` and a pre-commit hook | Block `*.zip`, `export*.xml`, `apple_health_export/`, `*.mrdn`, `vault/` and any file over 5 MB |

### 31.4 `CLAUDE.md`

```markdown
# Meridian

You are the owner and long-term maintainer of this codebase, and its design is up to you.

## What this is
Meridian is a Claude artifact, installed as a Mac app, that imports weekly Apple Health
exports into a local vault and explains them with Claude Fable 5.2. PLAN.md is the
specification. Its acceptance tests are the definition of done. FEATURES.md is the scope:
update its State column in the same commit as the code.

# Finishing work
Please avoid stopping while you still owe work the user asked for. Be persistent and do not
stop unless needed.

While status notes are welcome, as is clarifying with the user on open decisions, carry on
with work that does not depend on the user's answer without unnecessary stops.

If you notice yourself inviting the user to redirect you or offering to wait, instead proceed
on the next part of the task. You may meet ordinary obstacles like errors, timeouts, locked
files, empty results or failing tools. Diagnose them first, and when they are not real
blockers, work through them with the access you have (wait and retry, fix the request, use
another tool or source) rather than stopping unnecessarily.

If someone clearly decided something is a hard blocker, such as a file marked not to be
touched, access that was intentionally withheld, or a safety guardrail, leave it alone, say
plainly what you found, and look for another safe way to finish the task. Stopping before the
task is complete is very rarely merited, as in when the task can't move forward without user
input, or where the blocker is deliberate and should not be worked past. This does not
override the need for confirmation on risky or destructive actions.

## Verification
Establish a way to check your own work as you build, and run it regularly. Before reporting
progress, check each claim against a tool result from this session. Milestone reports quote
test and benchmark output. Review rendered screenshots of every view you change.

# Communicating clearly
Write for an intelligent but low-context reader. The person reading has not seen your tool
calls, your reasoning or the files you opened, and may be switching in from other work.
Messages should generally be self-contained: the reader should understand what you mean
without having to dig for other context. Put the key points in the first few sentences.
Practice progressive disclosure in your sentence order, and do not use undefined references
and ideas in line 1 that won't make sense until the reader reaches line 12.

Use plain words, and write in clear, understandable full sentences. Do not use a term or
abbreviation that you made up during the work. Say what the thing is in a way any reader
would understand. Leave out unnecessary details unless the reader asks, but do ensure that
your messages have the key context.

## Data rules
- The repository and git history contain synthetic data only. Real exports live outside the
  repository (for example ~/HealthExports/). The pre-commit hook enforces this.
- Devesh has consented to Claude reading his real health data. You may read his real export
  or vault locally when he asks, for calibration (PLAN.md 31.7). Never copy it into the repo,
  fixtures, the published page or any file that is committed.
- The published artifact never contains personal data and never declares db, assets,
  artifact or room.
- Every number shown to the user comes from the engine or is re-checked by it.

## Engineering rules
- Prefer targeted edits to whole-file rewrites for small and medium changes.
- All parsing, statistics and solving run in workers; the UI never computes statistics.
- Performance budgets are in PLAN.md section 26. Treat a budget miss as a bug.
- Subagents add real cost: use them for genuinely parallel workstreams and for a
  fresh-context check of a finished milestone against its acceptance tests, not for
  small lookups. Brief each one with the goal, the files and what is already ruled out.
```

### 31.5 Kickoff prompt (F0)

> I'm building Meridian from `PLAN.md`, a Claude artifact I'll install as a Mac app to analyse my weekly Apple Health exports, with Claude Fable 5.2 inside it. Read `PLAN.md` fully, then copy section 29 into `FEATURES.md` with a State column. Start with F0: build a throwaway artifact that measures each of the fourteen unknowns in section 3 on my Mac, and publish it so I can install it and run it. I'll paste back the results. Then write the spike report with a decision for each fork, including the platform gate in section 2.1, and record the decisions in `NOTES.md`.

### 31.6 Milestone prompt (F1 onward), merged with the brief's Claude Code prompt

> Build milestone F1 of Meridian from `PLAN.md` as a local-first Mac app (an installed Claude artifact, with the platform decision recorded in `NOTES.md`). Start with the synthetic Apple Health generator and two cumulative exports of the same person. Deliver a runnable import-to-weekly-briefing workflow before adding more screens. Keep real archives out of the repository. Preserve raw evidence, source decisions and replayable snapshots. Build the shared selection model early (F2) so an Atlas click, a chart brush or a calendar selection opens the same evidence everywhere. Keep observed data, exact arithmetic, calculated quantities, associations and forecasts visually distinct. Implement and verify each acceptance test through the real interface, and keep `FEATURES.md` current with each feature's inputs, state, reproducible test and known limits. When F3 closes, demonstrate the four-night schedule example, an exact duplicate re-import, a corrected historical night and the empty state for an unsupported forecast. By F8, package a working Mac app, a demo dataset, and backup and restore instructions. Say in one line what you are about to do before you start, give short updates while you work, and close each session with a recap that quotes test output.

### 31.7 Real-data calibration (F1, with your go-ahead)

Synthetic fixtures cannot predict every quirk of a real export. Because you are comfortable with Claude reading your data, F1 includes one calibration pass:

1. You place your newest export at `~/HealthExports/` (outside the repository).
2. Meridian's inventory tool runs on it locally and writes a report: every type, source, unit, date range, attachment, malformed element, and a few sampled records per type.
3. Fable reads the report (and, if useful, samples of the raw file) and adjusts the registry, units, source categories and parser edge cases. Any new fixture it writes reproduces the *shape* of a quirk with synthetic values.
4. Fable never commits the report or any real value; the decision log records what changed and why.

This runs in a Claude Code session on your Mac (or through a session that can reach your Mac's folder). The same step repeats in F8 for the soak test.

### 31.8 Working rhythm per milestone

1. Fable restates the milestone's goal, ledger IDs and acceptance tests, and lists open questions the plan does not answer.
2. It works, using subagents only for genuinely parallel workstreams (for example engine statistics alongside UI components).
3. The report quotes test, benchmark and screenshot-review results.
4. A fresh-context verifier subagent checks the work against the acceptance tests and `FEATURES.md`.
5. You review the diff and the report, not only the summary (the ownership sentence makes unrequested changes more likely).
6. Fable republishes the artifact; you try the weekly ritual on the installed app.

---

## 32. Risks and open questions

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| The installed artifact cannot launch offline | Medium | The brief's offline goal is unmet | F0 test 14; Tauri shell around the same core (2.1) |
| Blob workers blocked | Low to medium | Slower, main-thread parsing | F0 test 1; time-sliced fallback |
| `fs.readFile` cap too small | Medium | Auto-import must stream or ask for a drop | `unzip -p` lane or drop prompt |
| Fable 5.2 not offered to `sample` on your plan, or usage limits | Medium | Briefings run on a fallback model or less often | `modelTier: "complex"`; storing results ourselves; the Pro lane |
| Full-data payloads use a lot of plan usage | Medium | Fewer Claude calls per week | F0 test 4 measures it; payload tiers; Pro lane batches |
| Apple changes the export format | Medium over time | New types or attributes | Schema-agnostic parser; unknown types kept; receipt flags them |
| Exports over 4 GB need ZIP64 | Medium for heavy users | Unzip fails | F0 check; accept an unzipped XML or folder |
| Removals versus incomplete exports misjudged | Low to medium | History wrongly changed | Ambiguous snapshots wait for review; nothing deleted, only superseded; time machine |
| Spurious insights from many comparisons | High without care | Loss of trust | FDR families, holdout reproduction, counterexamples, robustness, validator |
| Forecasts rarely pass the gate | Medium | Fewer predictive features | By design; history and arithmetic still answer; the briefing says what to log |
| Watch check-ins via Shortcuts do not reach the export | Medium | Fewer comparison days for fog and energy | iPhone inbox Shortcut and the Mac quick log; native companion in F9 |
| Atlas meshes too heavy | Low to medium | Slow Atlas | Tier 1 procedural body first; meshopt; smaller inline meshes |
| CC BY-SA terms for Tier 2 meshes | Low | Attribution and share-alike apply to the adapted meshes | Attribution in About; adapted meshes kept under the same licence; Tier 1 has no obligations |
| Nothing runs while the app is quit | Certain | No import or reminder while quit | Menu bar presence; reminders on next open; Pro lane batches collect later |

**Open questions for you** (none blocks F0):

1. How large is your current export, and roughly how many years of Apple Watch data does it hold? This sets the F0 test file sizes and the Deep Read cost.
2. Do you want the Pro lane (an API key, billed separately), and should Read-through cover your whole history or the last two years?
3. Which goals matter most (sleep, energy and fog, training, weight, longevity markers)? They set the default insight priorities and the first forecast outcome in F4.
4. Do you climb or lift regularly enough that the bouldering and strength notebooks should be in F2 instead of F6?

---

## 33. Sources

- Anthropic, "What's new in Claude Fable 5.2": https://platform.claude.com/docs/en/models/fable-5-2/whats-new-fable-5-2
- Anthropic, "Prompting Claude Fable 5.2": https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2
- Anthropic, features overview: https://platform.claude.com/docs/en/build-with-claude/overview
- Anthropic, vision (resolution limits): https://platform.claude.com/docs/en/build-with-claude/vision
- Anthropic, programmatic tool calling: https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling
- Claude artifact runtime contract 0.2.99 type definitions (`desktop`, `sample`, `tts`, `dictation`, `downloads`, `mcp` and others), read on 30 Nov 2026
- The Personal Health Atlas build brief (your file), including its sources: Apple's export guide, Apple's data-source priority article, HealthKit data types and anchored queries, the forensic study of exported time and location, the 2026 Apple Watch validation review (PubMed 41513748), UK guidance on N-of-1 studies, research on serial correlation in personalised studies, Oura, Bearable, TrainingPeaks and EventFlow
- Apple Community, "Health Data Export Doesn't Include Logged Emotions/Moods": https://discussions-jp-prz.apple.com/thread/255896268
- Apple Community threads on logging symptoms with the Shortcuts "Log Health Sample" action: https://discussions.apple.com/thread/253799438 and https://discussions.apple.com/thread/254208078
- Apple, HealthKit updates: https://developer.apple.com/documentation/updates/healthkit
- Apple Health export structure and sizes: https://www.aihealthexport.com/guides/apple-health-xml-format
- Reference parsers: https://duckdb.org/community_extensions/extensions/healthkit_export and https://github.com/jshrake/healthkit-to-sqlite
- Z-Anatomy (CC BY-SA 4.0), built on BodyParts3D, for Tier 2 Atlas meshes
