/**
 * The read-only tools Claude may call while it writes (PLAN.md 24.4). Each one reads through the
 * core's own contract, pinned to the snapshot the call is about, so a tool can never see more or
 * other data than the screens do, and none can write, delete or overwrite anything: text inside
 * the data (a source name, a note) may influence what Claude calls next, so nothing it calls can
 * change the vault.
 *
 * Every result gets an id Claude may cite, is kept in the Transparency Ledger, and is offered to
 * the validator as citable evidence. A result over 32 KB is refused with a message asking for a
 * narrower request, so one call cannot crowd out the rest of the context.
 */
import type { EngineMethod, MeridianCore } from "../contracts/clients";
import type { CanonicalUnit, SnapshotId } from "../contracts/types";
import { stableJson } from "../engine/data";
import { ENGINE_METHOD_NAMES } from "../engine/run";
import type { Citable } from "../evidence/validate";
import { lowerLabel, parseDateOrThrow } from "../util/format";
import { hash32 } from "../util/random";
import { dayStartUtc } from "../util/tz";
import { citableFromEngine, citableFromTool } from "./citable";
import type { LedgerToolCall } from "./ledger";
import type { AiTool } from "./sampler";

export const MAX_TOOL_RESULT_BYTES = 32 * 1024;

/** JSON with typed arrays as lists and missing values (NaN) as null. */
export function toolJson(x: unknown): string {
  return JSON.stringify(x, (_k, v: unknown) => {
    if (ArrayBuffer.isView(v) && !(v instanceof DataView)) return Array.from(v as unknown as ArrayLike<number>, (n) => (Number.isFinite(n) ? n : null));
    if (typeof v === "number" && !Number.isFinite(v)) return null;
    return v;
  });
}

export interface ToolHost {
  core: MeridianCore;
  snapshot: SnapshotId;
  zone: string;
  /** Called for every call, with the citable evidence it produced (null for an error). */
  record(call: LedgerToolCall, citable: Citable | null): void;
  /** A plain description of the step, for the status line ("Matching 214 evenings…"). */
  status?(text: string): void;
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v) throw new Error(`${name} is required.`);
  return v;
};

export function dataTools(h: ToolHost): AiTool[] {
  const range = (from: unknown, to: unknown) => {
    const a = parseDateOrThrow(str(from, "from"), "from");
    const b = parseDateOrThrow(str(to, "to"), "to");
    if (b < a) throw new Error("to is before from.");
    return { start: dayStartUtc(h.zone, a), end: dayStartUtc(h.zone, b + 1) };
  };

  const tool = (
    name: string,
    description: string,
    inputSchema: AiTool["inputSchema"],
    run: (input: Record<string, unknown>) => Promise<{ value: unknown; id?: string; citable?: (id: string, value: unknown) => Citable; status: string }>,
  ): AiTool => ({
    name,
    description,
    inputSchema,
    async execute(input) {
      const args = input && typeof input === "object" ? input : {};
      try {
        const out = await run(args);
        h.status?.(out.status);
        const id = out.id ?? `r:tool:${hash32(`${name}|${stableJson(args)}|${h.snapshot}`).toString(16).padStart(8, "0")}`;
        const json = toolJson(out.value);
        // what Claude receives is {id, result}; the platform's cap is on that
        const bytes = new TextEncoder().encode(json).length + id.length + 20;
        if (bytes > MAX_TOOL_RESULT_BYTES) {
          const msg = `The result is ${Math.round(bytes / 1024)} KB, over the 32 KB limit; ask for a shorter range or fewer columns.`;
          h.record({ id, name, input: args, result: msg, bytes }, null);
          return { error: msg };
        }
        h.record({ id, name, input: args, result: json, bytes }, (out.citable ?? ((i, v) => citableFromTool(i, v)))(id, JSON.parse(json)));
        return { id, result: JSON.parse(json) as unknown };
      } catch (e) {
        const msg = e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : String(e);
        h.record({ id: "", name, input: args, result: `error: ${msg}`, bytes: 0 }, null);
        return { error: msg };
      }
    },
  });

  const c = h.core;
  const snap = { snapshot: h.snapshot };
  return [
    tool("list_metrics", "Every series in the vault with its family, unit, date range, sources and coverage.", { type: "object", properties: {} }, async () => ({
      value: (await c.query.metrics(h.snapshot)).map((m) => ({ id: m.id, label: m.label, family: m.family, unit: m.unit, maturity: m.maturity, first: m.first, last: m.last })),
      status: "Listing the measures in the vault",
    })),
    tool(
      "get_days",
      "Day-table rows (one per local day, null where a day has no value) for the given columns. Use list_metrics or the day table in the data for column ids.",
      { type: "object", properties: { from: { type: "string", description: "YYYY-MM-DD" }, to: { type: "string", description: "YYYY-MM-DD" }, columns: { type: "array", items: { type: "string" } } }, required: ["from", "to", "columns"] },
      async (i) => {
        if (!Array.isArray(i.columns) || !i.columns.length) throw new Error("columns must list at least one column.");
        const t = await c.query.days({ from: str(i.from, "from"), to: str(i.to, "to"), columns: i.columns as string[], ...snap });
        const units: Record<string, CanonicalUnit> = Object.fromEntries(t.info.map((x) => [x.id, x.unit]));
        return {
          value: { dates: t.dates, columns: t.columns, units },
          citable: (id, v) => citableFromTool(id, v, { units }),
          status: `Reading ${t.dates.length} days of ${t.info.map((x) => lowerLabel(x.label)).join(", ")}`,
        };
      },
    ),
    tool(
      "get_series",
      "Aggregated points of one measure over a date range, at a step of 300 (5 minutes), 3600 (an hour) or 86400 (a day) seconds.",
      { type: "object", properties: { metric: { type: "string" }, from: { type: "string" }, to: { type: "string" }, step: { type: "number" } }, required: ["metric", "from", "to"] },
      async (i) => {
        const step = i.step === 300 || i.step === 3600 || i.step === 86400 ? i.step : 3600;
        const s = await c.query.series({ metric: str(i.metric, "metric"), range: range(i.from, i.to), step, ...snap });
        return { value: s, status: `Reading ${str(i.metric, "metric")} from ${String(i.from)} to ${String(i.to)}` };
      },
    ),
    tool("get_night", "Everything about one night: sessions, stages, heart rate, and the next day's ratings.", { type: "object", properties: { date: { type: "string", description: "the date of waking, YYYY-MM-DD" } }, required: ["date"] }, async (i) => ({
      value: await c.query.night(str(i.date, "date"), h.snapshot),
      status: `Reading the night of ${String(i.date)}`,
    })),
    tool("get_workout", "One workout with its statistics, events and heart-rate curve.", { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, async (i) => ({
      value: await c.query.workout(str(i.id, "id"), h.snapshot),
      status: "Reading a workout",
    })),
    tool(
      "get_logs",
      "Log entries (ratings, tags, symptoms, notes) with when they were recorded and when they refer to.",
      { type: "object", properties: { from: { type: "string" }, to: { type: "string" }, kinds: { type: "array", items: { type: "string" } } }, required: ["from", "to"] },
      async (i) => ({
        value: await c.logs.list({ range: range(i.from, i.to), ...(Array.isArray(i.kinds) ? { kinds: i.kinds as never } : {}) }),
        citable: (id, v) => ({ ...citableFromTool(id, v), kind: "recorded_event" }),
        status: `Reading the log from ${String(i.from)} to ${String(i.to)}`,
      }),
    ),
    tool(
      "run_method",
      `Run one of the statistics engine's methods on the day table: ${ENGINE_METHOD_NAMES.join(", ")}. params are the method's own (see the engine's documentation in the instructions); {} uses its defaults.`,
      { type: "object", properties: { method: { type: "string" }, params: { type: "object" } }, required: ["method"] },
      async (i) => {
        const method = str(i.method, "method") as EngineMethod;
        if (!ENGINE_METHOD_NAMES.includes(method)) throw new Error(`Unknown method ${method}.`);
        const params = i.params && typeof i.params === "object" && !Array.isArray(i.params) ? (i.params as Record<string, unknown>) : {};
        h.status?.(`Running ${method.replace(/_/g, " ")}`);
        const r = await c.engine.run(method, params, snap).done;
        return { value: r, id: r.id, citable: () => citableFromEngine(r), status: r.summary };
      },
    ),
    tool("get_receipt", "The evidence receipt of a fact or engine result: how it was computed, from which records.", { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, async (i) => ({
      value: await c.evidence.receipt(str(i.id, "id"), h.snapshot),
      status: "Reading a receipt",
    })),
  ];
}
