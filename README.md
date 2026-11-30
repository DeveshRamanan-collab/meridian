# Meridian

Meridian is a Claude artifact that installs as a Mac app. Each week you export your Apple
Health data from your iPhone, Meridian imports the archive into a private vault on your Mac,
shows exactly what changed, and explains your week with Claude Fable 5.2.

- `PLAN.md` is the specification, including the acceptance tests for each milestone.
- `FEATURES.md` lists every feature and its state.
- `NOTES.md` records each design decision and what real exports taught us.
- `docs/apple-export-format.md` describes the Apple Health export shapes Meridian parses.

No real health data is stored in this repository. Tests run on synthetic exports produced by
the seeded generator in `tools/generate/`.

## Commands

```
npm install
npm test             # unit, property and golden tests
npm run typecheck
npm run gen -- --help   # write a synthetic Apple Health export
npm run build        # build the single-file artifact page into dist/
```
