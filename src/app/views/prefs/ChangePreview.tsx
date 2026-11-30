/**
 * What a time setting would change, shown under its control before it is saved (PLAN.md 18
 * "Sleep date rule", A16). It says in a sentence how many nights move, shows the most recent
 * one that does, and lists the latest days and weekly totals as they are now and as they
 * would be. Every figure is the core's (`vault.previewSettings`); nothing is saved until
 * "Apply the change".
 */
import { useState } from "preact/hooks";
import type { CanonicalUnit, DayColumnInfo, Settings, SettingsPreview } from "@/contracts";
import { formatDay, formatValue } from "@/ui/format";
import { Button, Segmented, Skeleton } from "@/ui/kit";
import { changeTitle, changedColumns, exampleWords, latestDays, latestWeeks, previewExample, previewWords } from "./preview-rules";
import { applyChange, keepAsIs, pendingChange, type SaveSettings } from "./preview-state";

const DAY_ROWS = 4;
const WEEK_ROWS = 3;

/** A figure, or a dash that is read out as "no value". */
function Figure(props: { v: number; unit: CanonicalUnit }) {
  if (!Number.isFinite(props.v)) {
    return (
      <>
        <span aria-hidden="true">—</span>
        <span class="visually-hidden">no value</span>
      </>
    );
  }
  return <>{formatValue(props.v, props.unit)}</>;
}

function Figures(props: { caption: string; first: string; unit: CanonicalUnit; rows: { key: string; label: string; before: number; after: number }[] }) {
  if (!props.rows.length) return null;
  return (
    <table class="pf-preview-table t-12">
      <caption class="t-12 c-3">{props.caption}</caption>
      <thead>
        <tr>
          <th scope="col">{props.first}</th>
          <th scope="col">Now</th>
          <th scope="col">After the change</th>
        </tr>
      </thead>
      <tbody>
        {props.rows.map((r) => (
          <tr key={r.key}>
            <th scope="row">{r.label}</th>
            <td class="num c-2">
              <Figure v={r.before} unit={props.unit} />
            </td>
            <td class="num">
              <Figure v={r.after} unit={props.unit} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Ready(props: { preview: SettingsPreview; columns: DayColumnInfo[]; zoneNow: string }) {
  const p = props.preview;
  const words = previewWords(p);
  const example = previewExample(p);
  // Only the columns the core could name are listed, in its own order.
  const named = changedColumns(p)
    .map((id) => props.columns.find((c) => c.id === id))
    .filter((c): c is DayColumnInfo => !!c);
  const [chosen, setChosen] = useState<string>("");
  const column = named.find((c) => c.id === chosen) ?? named[0];
  return (
    <>
      <p class="pf-preview-headline t-14 w-500">{words.headline}</p>
      {words.lines.map((line) => (
        <p key={line} class="t-12 c-2">
          {line}
        </p>
      ))}
      {example ? <p class="pf-preview-example t-13">{exampleWords(example, p.settings.displayZone, p.settings.displayZone !== props.zoneNow)}</p> : null}
      {column ? (
        <div class="pf-preview-figures">
          {named.length > 1 ? (
            <div class="pf-preview-pick">
              <Segmented<string> label="Figure to compare" size="sm" value={column.id} onChange={setChosen} options={named.map((c) => ({ value: c.id, label: c.label }))} />
            </div>
          ) : null}
          <div class="pf-preview-tables">
            <Figures
              caption={`${column.label}, the latest days that change`}
              first="Day"
              unit={column.unit}
              rows={latestDays(p, column.id, DAY_ROWS).map((d) => ({ key: d.date, label: formatDay(d.date), before: d.before, after: d.after }))}
            />
            <Figures
              caption={`${column.label}, the latest weekly totals that change`}
              first="Week of"
              unit={column.unit}
              rows={latestWeeks(p, column.id, WEEK_ROWS).map((w) => ({ key: w.weekStart, label: formatDay(w.weekStart), before: w.before, after: w.after }))}
            />
          </div>
        </div>
      ) : null}
      {words.range ? <p class="t-12 c-3">{words.range}</p> : null}
    </>
  );
}

/** The waiting change whose patch names `setting`, under that setting's control. Nothing when there is none. */
export function ChangePreview(props: { setting: keyof Settings; settings: Settings; save: SaveSettings }) {
  const pending = pendingChange.value;
  if (!pending || !(props.setting in pending.patch)) return null;
  // A quick answer shows nothing in between, so a new vault's choices do not flash a panel.
  if (pending.state === "working" && !pending.slow) return null;
  const titleId = `pf-preview-${props.setting}`;
  return (
    <section class="pf-preview" aria-labelledby={titleId}>
      <header class="pf-preview-head">
        <p class="eyebrow">Before you change it</p>
        <h3 id={titleId} class="t-13 w-600">
          {changeTitle(pending.patch)}
        </h3>
      </header>
      {pending.state === "working" ? (
        <div class="pf-preview-working" role="status">
          <p class="t-13 c-2">Working out what this would change. On a large vault it can take a few seconds.</p>
          <Skeleton shape="text" lines={2} label="Working out the preview" />
        </div>
      ) : pending.state === "failed" ? (
        <p class="t-13 pf-problem" role="alert">
          The preview could not be worked out: {pending.message} You can still apply the change without it.
        </p>
      ) : (
        <Ready preview={pending.preview} columns={pending.columns} zoneNow={props.settings.displayZone} />
      )}
      <footer class="pf-preview-actions">
        {pending.state === "working" ? null : (
          <Button size="sm" variant="primary" onClick={() => void applyChange(props.save)}>
            {pending.state === "failed" ? "Apply without a preview" : "Apply the change"}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={keepAsIs}>
          Keep it as it is
        </Button>
        <span class="t-12 c-3">Nothing has been changed yet.</span>
      </footer>
    </section>
  );
}
