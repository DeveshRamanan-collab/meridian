/**
 * The derived-metric formula language (A99, NOTES M1 and M2): a small typed expression language
 * over day-table columns, read by a hand-written lexer and recursive-descent parser (never `eval`
 * or `Function`), checked for units, compiled to closures that evaluate one day at a time, and
 * read back in plain words.
 *
 *   formula  := expr ( "when" expr )?
 *   expr     := and ( "or" and )*
 *   and      := not ( "and" not )*
 *   not      := "not" not | compare
 *   compare  := sum ( ( "<" | "<=" | ">" | ">=" | "=" | "!=" ) sum )?
 *   sum      := product ( ( "+" | "-" ) product )*
 *   product  := unary ( ( "*" | "/" ) unary )*
 *   unary    := "-" unary | primary
 *   primary  := number unit? | hh:mm | column | "[" column text "]" | name "(" expr ( "," expr )* ")" | "(" expr ")"
 *   unit     := "%" | unitword ( "/" unitword )*
 *
 * A day's value is NaN when any column it needs has no value that day, when its `when`
 * condition is false or unknown, or when the arithmetic has no answer (a division by zero).
 * Conditions use three values: a comparison with a missing value is unknown, "unknown or true"
 * is true and "unknown and false" is false.
 *
 * Formulas are the person's text: messages quote them as plain text only.
 */
import * as U from "./units";

export interface Span {
  start: number;
  end: number;
}

export class FormulaError extends Error {
  constructor(
    message: string,
    readonly at: Span | null,
  ) {
    super(message);
  }
}

export const MAX_FORMULA = 500;
const MAX_DEPTH = 40;

type Cmp = "<" | "<=" | ">" | ">=" | "=" | "!=";
type Fn = "min" | "max" | "abs" | "if" | "has";
const FNS: Fn[] = ["min", "max", "abs", "if", "has"];
const KEYWORDS = ["when", "and", "or", "not"];

export type Node =
  | { t: "num"; v: number; unit: U.Unit | null; at: Span }
  | { t: "clock"; v: number; at: Span }
  | { t: "col"; id: string; at: Span }
  | { t: "neg"; x: Node; at: Span }
  | { t: "bin"; op: "+" | "-" | "*" | "/"; a: Node; b: Node; at: Span }
  | { t: "cmp"; op: Cmp; a: Node; b: Node; at: Span }
  | { t: "and" | "or"; a: Node; b: Node; at: Span }
  | { t: "not"; x: Node; at: Span }
  | { t: "call"; fn: Fn; args: Node[]; at: Span };

export interface Parsed {
  value: Node;
  when: Node | null;
}

// ───────────────────────────────────────────────────────────── lexer

type Tok =
  | { k: "num"; v: number; at: Span }
  | { k: "clock"; v: number; at: Span }
  | { k: "id"; s: string; at: Span }
  | { k: "col"; s: string; at: Span }
  | { k: "op"; s: string; at: Span }
  | { k: "end"; at: Span };

const OPS: [string, string][] = [
  ["<=", "<="],
  [">=", ">="],
  ["!=", "!="],
  ["==", "="],
  ["≤", "<="],
  ["≥", ">="],
  ["≠", "!="],
  ["<", "<"],
  [">", ">"],
  ["=", "="],
  ["+", "+"],
  ["-", "-"],
  ["−", "-"],
  ["*", "*"],
  ["×", "*"],
  ["/", "/"],
  ["÷", "/"],
  ["(", "("],
  [")", ")"],
  [",", ","],
  ["%", "%"],
];

/** A column id as written without brackets: "steps", "sleep.asleep", "custom.walk_minutes". */
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*/;

function quote(s: string): string {
  return `“${s}”`;
}

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const rest = src.slice(i);
    const num = /^\d+(?:\.\d+)?/.exec(rest);
    if (num) {
      const clock = /^(\d{1,2}):(\d{2})(?![\d:])/.exec(rest);
      if (clock) {
        const h = Number(clock[1]);
        const m = Number(clock[2]);
        const at = { start: i, end: i + clock[0].length };
        if (h > 23 || m > 59) throw new FormulaError(`${quote(clock[0])} is not a time of day; write times from 00:00 to 23:59.`, at);
        out.push({ k: "clock", v: h * 60 + m, at });
        i += clock[0].length;
        continue;
      }
      out.push({ k: "num", v: Number(num[0]), at: { start: i, end: i + num[0].length } });
      i += num[0].length;
      continue;
    }
    const id = IDENT.exec(rest);
    if (id) {
      out.push({ k: "id", s: id[0], at: { start: i, end: i + id[0].length } });
      i += id[0].length;
      continue;
    }
    if (c === "[") {
      const close = src.indexOf("]", i + 1);
      const nl = src.indexOf("\n", i + 1);
      if (close < 0 || (nl >= 0 && nl < close)) throw new FormulaError("A “[” has no matching “]”.", { start: i, end: i + 1 });
      const name = src.slice(i + 1, close).trim();
      if (!name) throw new FormulaError("Square brackets need a column name between them, for example [log.sleep-quality].", { start: i, end: close + 1 });
      out.push({ k: "col", s: name, at: { start: i, end: close + 1 } });
      i = close + 1;
      continue;
    }
    const op = OPS.find(([s]) => rest.startsWith(s));
    if (op) {
      out.push({ k: "op", s: op[1], at: { start: i, end: i + op[0].length } });
      i += op[0].length;
      continue;
    }
    const ch = String.fromCodePoint(src.codePointAt(i)!);
    throw new FormulaError(`Meridian does not understand the character ${quote(ch)} at position ${i + 1}.`, { start: i, end: i + ch.length });
  }
  out.push({ k: "end", at: { start: src.length, end: src.length } });
  return out;
}

// ───────────────────────────────────────────────────────────── parser

const isWord = (t: Tok, w: string) => t.k === "id" && t.s.toLowerCase() === w;

/** Parses a formula; throws `FormulaError` with the place of the first problem. */
export function parse(src: string): Parsed {
  if (typeof src !== "string" || !src.trim()) throw new FormulaError("Write a formula, for example “exercise.min - workout.min”.", null);
  if (src.length > MAX_FORMULA) throw new FormulaError(`A formula is at most ${MAX_FORMULA} characters; this one has ${src.length}.`, null);
  const toks = lex(src);
  let p = 0;
  let depth = 0;
  const peek = (k = 0) => toks[Math.min(p + k, toks.length - 1)]!;
  const next = () => toks[p++]!;
  const isOp = (t: Tok, s: string) => t.k === "op" && t.s === s;
  const span = (a: Span, b: Span): Span => ({ start: a.start, end: b.end });
  const shown = (t: Tok) => (t.k === "end" ? "the end" : quote(src.slice(t.at.start, t.at.end)));
  const expect = (s: string, what: string) => {
    const t = peek();
    if (!isOp(t, s)) throw new FormulaError(`Expected ${what} before ${shown(t)}.`, t.at);
    return next();
  };
  const deeper = <T>(f: () => T): T => {
    if (++depth > MAX_DEPTH) throw new FormulaError("The formula nests too deeply.", peek().at);
    try {
      return f();
    } finally {
      depth--;
    }
  };

  const or = (): Node =>
    deeper(() => {
      let a = and();
      while (isWord(peek(), "or")) {
        next();
        const b = and();
        a = { t: "or", a, b, at: span(a.at, b.at) };
      }
      return a;
    });
  const and = (): Node => {
    let a = not();
    while (isWord(peek(), "and")) {
      next();
      const b = not();
      a = { t: "and", a, b, at: span(a.at, b.at) };
    }
    return a;
  };
  const not = (): Node =>
    deeper(() => {
      if (isWord(peek(), "not")) {
        const t = next();
        const x = not();
        return { t: "not", x, at: span(t.at, x.at) };
      }
      return compare();
    });
  const CMPS: Cmp[] = ["<", "<=", ">", ">=", "=", "!="];
  const compare = (): Node => {
    const a = sum();
    const t = peek();
    if (t.k !== "op" || !CMPS.includes(t.s as Cmp)) return a;
    next();
    const b = sum();
    const after = peek();
    if (after.k === "op" && CMPS.includes(after.s as Cmp)) throw new FormulaError("Comparisons cannot be chained; write “a < b and b < c”.", after.at);
    return { t: "cmp", op: t.s as Cmp, a, b, at: span(a.at, b.at) };
  };
  const sum = (): Node => {
    let a = product();
    while (isOp(peek(), "+") || isOp(peek(), "-")) {
      const op = next() as { s: "+" | "-" };
      const b = product();
      a = { t: "bin", op: op.s, a, b, at: span(a.at, b.at) };
    }
    return a;
  };
  const product = (): Node => {
    let a = unary();
    while (isOp(peek(), "*") || isOp(peek(), "/")) {
      const op = next() as { s: "*" | "/" };
      const b = unary();
      a = { t: "bin", op: op.s, a, b, at: span(a.at, b.at) };
    }
    return a;
  };
  const unary = (): Node =>
    deeper(() => {
      if (isOp(peek(), "-")) {
        const t = next();
        const x = unary();
        return { t: "neg", x, at: span(t.at, x.at) };
      }
      return primary();
    });
  const unitWord = (k: number): U.Unit | null => {
    const t = peek(k);
    if (t.k !== "id" || !Object.hasOwn(U.UNIT_WORDS, t.s) || isOp(peek(k + 1), "(")) return null;
    return U.UNIT_WORDS[t.s]!;
  };
  const primary = (): Node => {
    const t = peek();
    if (t.k === "num") {
      next();
      let unit: U.Unit | null = null;
      let end = t.at;
      if (isOp(peek(), "%")) {
        unit = U.unitOf("%");
        end = next().at;
      } else if (unitWord(0)) {
        unit = unitWord(0);
        end = next().at;
        while (isOp(peek(), "/") && unitWord(1)) {
          next();
          unit = U.div(unit!, unitWord(0)!);
          end = next().at;
        }
      }
      return { t: "num", v: t.v, unit, at: span(t.at, end) };
    }
    if (t.k === "clock") {
      next();
      // Times on the night scale of the day table's clock columns (NOTES D3): noon to noon.
      return { t: "clock", v: t.v < 720 ? t.v + 1440 : t.v, at: t.at };
    }
    if (t.k === "col") {
      next();
      return { t: "col", id: t.s, at: t.at };
    }
    if (t.k === "id") {
      const lower = t.s.toLowerCase();
      if (FNS.includes(lower as Fn) && isOp(peek(1), "(")) {
        next();
        next();
        const args: Node[] = [or()];
        while (isOp(peek(), ",")) {
          next();
          args.push(or());
        }
        const close = expect(")", "“)” to close the brackets of " + quote(t.s));
        const fn = lower as Fn;
        const at = span(t.at, close.at);
        const arity = fn === "abs" || fn === "has" ? [1, 1] : fn === "if" ? [3, 3] : [2, 20];
        if (args.length < arity[0]! || args.length > arity[1]!) {
          const want = fn === "if" ? "three values: a condition, the value when it holds and the value when it does not" : fn === "abs" || fn === "has" ? "one value" : "at least two values";
          throw new FormulaError(`${quote(t.s)} takes ${want}.`, at);
        }
        return { t: "call", fn, args, at };
      }
      if (KEYWORDS.includes(lower)) throw new FormulaError(`Expected a number, a column or “(” before ${shown(t)}.`, t.at);
      if (Object.hasOwn(U.UNIT_WORDS, t.s) && !isOp(peek(1), "(")) throw new FormulaError(`${quote(t.s)} is a unit; write it after a number, for example “30 ${t.s}”.`, t.at);
      next();
      return { t: "col", id: t.s, at: t.at };
    }
    if (isOp(t, "(")) {
      next();
      const x = or();
      expect(")", "“)”");
      return x;
    }
    if (t.k === "end") throw new FormulaError("The formula ends too soon.", t.at);
    throw new FormulaError(`Expected a number, a column or “(” before ${shown(t)}.`, t.at);
  };

  const value = or();
  let when: Node | null = null;
  if (isWord(peek(), "when")) {
    next();
    when = or();
  }
  const t = peek();
  if (t.k !== "end") {
    if (isWord(t, "when")) throw new FormulaError("A formula has at most one “when”; join conditions with “and” or “or”.", t.at);
    throw new FormulaError(`Meridian did not expect ${shown(t)} here.`, t.at);
  }
  return { value, when };
}

/** Every column a parsed formula reads, in the order they first appear. */
export function columnsOf(p: Parsed): string[] {
  const out: string[] = [];
  const walk = (n: Node) => {
    switch (n.t) {
      case "col":
        if (!out.includes(n.id)) out.push(n.id);
        return;
      case "neg":
      case "not":
        return walk(n.x);
      case "bin":
      case "cmp":
      case "and":
      case "or":
        walk(n.a);
        return walk(n.b);
      case "call":
        return n.args.forEach(walk);
      default:
        return;
    }
  };
  walk(p.value);
  if (p.when) walk(p.when);
  return out;
}

/** The formula with column `from` replaced by `to` wherever it is read, keeping the rest of the text as written. */
export function renameColumn(src: string, from: string, to: string): string {
  const p = parse(src);
  const spans: Span[] = [];
  const walk = (n: Node) => {
    if (n.t === "col") {
      if (n.id === from) spans.push(n.at);
    } else if (n.t === "neg" || n.t === "not") walk(n.x);
    else if (n.t === "bin" || n.t === "cmp" || n.t === "and" || n.t === "or") {
      walk(n.a);
      walk(n.b);
    } else if (n.t === "call") n.args.forEach(walk);
  };
  walk(p.value);
  if (p.when) walk(p.when);
  const written = IDENT.test(to) && IDENT.exec(to)![0] === to ? to : `[${to}]`;
  let out = src;
  for (const s of spans.sort((a, b) => b.start - a.start)) out = out.slice(0, s.start) + written + out.slice(s.end);
  return out;
}

// ───────────────────────────────────────────────────────────── checking and compiling

/** What the checker needs to know of a column. */
export interface ColumnType {
  unit: U.Unit;
  label: string;
  /** A tag column from the log (a count of the day's tags): conditions read "you tagged …". */
  tag?: boolean;
}

/** One day's evaluation context: the columns by id, and what went wrong on that day. */
export interface EvalContext {
  cols: Record<string, ArrayLike<number>>;
  /** Columns that had no value where the result needed one. */
  missing: Set<string>;
  /** The first operation with no answer (a division by zero), as words. */
  undefinedAt: string | null;
}

type Ev = (r: number, cx: EvalContext) => number;

type Ty = { k: "q"; unit: U.Unit; plain: boolean; f: Ev; constant: number | null } | { k: "b"; f: Ev };

export interface Compiled {
  /** The value on row r: NaN when it cannot be computed (see `whyNot`). The `when` condition is not applied. */
  value: Ev;
  /** The condition on row r: 1, 0, or NaN for unknown; always 1 without a `when`. */
  when: Ev;
  /** The result's unit, as the formula computes it. */
  unit: U.Unit;
}

export interface CheckResult {
  ok: boolean;
  problems: { message: string; at: Span | null }[];
  parsed: Parsed | null;
  english: string | null;
  /** The condition alone in words, or null. */
  conditionWords: string | null;
  compiled: Compiled | null;
  /** The columns read, in order, known or not. */
  columns: string[];
}

const PREC: Record<string, number> = { or: 1, and: 2, not: 3, cmp: 4, "+": 5, "-": 5, "*": 6, "/": 6, neg: 7 };

function precOf(n: Node): number {
  switch (n.t) {
    case "or":
    case "and":
    case "not":
    case "cmp":
    case "neg":
      return PREC[n.t]!;
    case "bin":
      return PREC[n.op]!;
    default:
      return 9;
  }
}

function fmtNumber(v: number): string {
  return Number.isInteger(v) ? v.toLocaleString("en-AU") : String(v);
}

function clockWords(v: number): string {
  const m = ((v % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  const mm = String(m % 60).padStart(2, "0");
  if (h === 0 && m % 60 === 0) return "midnight";
  if (h === 12 && m % 60 === 0) return "noon";
  return `${h % 12 === 0 ? 12 : h % 12}:${mm} ${h < 12 ? "am" : "pm"}`;
}

/** A label as it reads inside a sentence: "Exercise minutes" → "exercise minutes", "REM sleep" stays. */
export function inSentence(label: string): string {
  return label.length > 1 && /[a-z]/.test(label[1]!) ? `${label[0]!.toLowerCase()}${label.slice(1)}` : label;
}

/** The unit as a short phrase for messages: "minutes", "count/min", "no unit". */
export function unitPhrase(u: U.Unit): string {
  const w = U.words(u);
  if (w && !w.startsWith("per ")) return w;
  return U.text(u) || "no unit";
}

/**
 * Checks a parsed formula against the columns `lookup` knows, and compiles it. Problems are
 * sentences that say why, quoting the formula's own text. `declared` is the unit the person said
 * the result is in.
 */
export function check(src: string, lookup: (id: string) => ColumnType | null, o: { known?: string[]; declared?: U.Unit | null } = {}): CheckResult {
  let parsed: Parsed;
  try {
    parsed = parse(src);
  } catch (e) {
    if (e instanceof FormulaError) return { ok: false, problems: [{ message: e.message, at: e.at }], parsed: null, english: null, conditionWords: null, compiled: null, columns: [] };
    throw e;
  }
  const problems: { message: string; at: Span | null }[] = [];
  const say = (message: string, at: Span | null) => {
    if (!problems.some((p) => p.message === message)) problems.push({ message, at });
  };
  const textOf = (n: Node) => quote(src.slice(n.at.start, n.at.end).trim());
  const labelOf = (id: string) => lookup(id)?.label ?? id;

  // ── words

  const tagKey = (n: Node): string | null => {
    if (n.t !== "col") return null;
    const c = lookup(n.id);
    return c?.tag && n.id.startsWith("log.") ? n.id.slice(4) : null;
  };
  const isZero = (n: Node) => n.t === "num" && n.v === 0;
  const isOne = (n: Node) => n.t === "num" && n.v === 1 && (n.unit === null || U.sameUnit(n.unit, U.unitOf("count")));
  const isClock = (n: Node): boolean => n.t === "clock" || (n.t === "col" && !!lookup(n.id) && U.affine(lookup(n.id)!.unit) === "clock");

  const en = (n: Node, parent = 0, right = false): string => {
    const p = precOf(n);
    const s = enBare(n);
    return p < parent || (right && p === parent && p >= 5) ? `(${s})` : s;
  };
  const enBare = (n: Node): string => {
    switch (n.t) {
      case "num": {
        if (!n.unit) return fmtNumber(n.v);
        if (U.sameUnit(n.unit, U.unitOf("%"))) return `${fmtNumber(n.v)}%`;
        const w = U.words(n.unit, n.v);
        return w ? `${fmtNumber(n.v)} ${w}` : fmtNumber(n.v);
      }
      case "clock":
        return clockWords(n.v);
      case "col":
        return inSentence(labelOf(n.id));
      case "neg":
        return `minus ${en(n.x, 7)}`;
      case "bin": {
        const word = n.op === "+" ? "plus" : n.op === "-" ? "minus" : n.op === "*" ? "times" : "divided by";
        return `${en(n.a, PREC[n.op]!)} ${word} ${en(n.b, PREC[n.op]!, true)}`;
      }
      case "cmp": {
        const tag = tagKey(n.a);
        if (tag !== null && ((n.op === ">" && isZero(n.b)) || (n.op === ">=" && isOne(n.b)) || (n.op === "!=" && isZero(n.b)))) return `you tagged ${quote(tag)}`;
        if (tag !== null && (n.op === "=" || n.op === "<=") && isZero(n.b)) return `you logged something but did not tag ${quote(tag)}`;
        const clock = isClock(n.a) || isClock(n.b);
        const words: Record<Cmp, string> = clock
          ? { ">": "is later than", ">=": "is at or after", "<": "is earlier than", "<=": "is at or before", "=": "is", "!=": "is not" }
          : { ">": "is more than", ">=": "is at least", "<": "is less than", "<=": "is at most", "=": "is", "!=": "is not" };
        return `${en(n.a, 5)} ${words[n.op]} ${en(n.b, 5)}`;
      }
      case "and":
      case "or":
        return `${cond(n.a, PREC[n.t]!)} ${n.t} ${cond(n.b, PREC[n.t]!)}`;
      case "not": {
        const x = n.x;
        if (x.t === "call" && x.fn === "has") return `${en(x.args[0]!)} was not recorded`;
        const tag = tagKey(x);
        if (tag !== null) return `you logged something but did not tag ${quote(tag)}`;
        return `it is not the case that ${cond(x, 3)}`;
      }
      case "call": {
        const a = n.args;
        const list = (xs: Node[]) => (xs.length === 2 ? `${en(xs[0]!)} and ${en(xs[1]!)}` : `${xs.slice(0, -1).map((x) => en(x)).join(", ")} and ${en(xs.at(-1)!)}`);
        switch (n.fn) {
          case "min":
            return `the ${a.length === 2 ? "smaller" : "smallest"} of ${list(a)}`;
          case "max":
            return `the ${a.length === 2 ? "larger" : "largest"} of ${list(a)}`;
          case "abs":
            return `the size of ${en(a[0]!)} ignoring its sign`;
          case "if":
            return `${en(a[1]!)} when ${cond(a[0]!)}, otherwise ${en(a[2]!)}`;
          case "has":
            return `${en(a[0]!)} was recorded`;
        }
      }
    }
  };
  /** A node used as a condition: a bare tag reads "you tagged …", a bare count "… is more than 0". */
  const cond = (n: Node, parent = 0): string => {
    if (n.t === "col") {
      const tag = tagKey(n);
      if (tag !== null) return `you tagged ${quote(tag)}`;
      return `${en(n)} is more than 0`;
    }
    return en(n, parent);
  };

  // ── types and closures

  const ERR = null;
  type T = Ty | null;
  const constantOf = (t: Ty): number | null => (t.k === "q" ? t.constant : null);
  const q = (unit: U.Unit, plain: boolean, f: Ev, constant: number | null = null): Ty => ({ k: "q", unit, plain, f: constant !== null ? () => constant : f, constant });
  const conv = (t: Ty & { k: "q" }, to: U.Unit): Ev => {
    const r = U.ratio(t.unit, to);
    if (r.n === 1 && r.d === 1) return t.f;
    const f = t.f;
    return (row, cx) => U.apply(f(row, cx), r);
  };
  const convConst = (t: Ty & { k: "q" }, to: U.Unit): number | null => (t.constant === null ? null : U.apply(t.constant, U.ratio(t.unit, to)));
  const describe = (n: Node, t: Ty & { k: "q" }) => `${textOf(n)} is ${U.kindWords(t.unit)} (in ${unitPhrase(t.unit)})`;
  const notCondition = (n: Node, t: Ty) => {
    if (t.k !== "q") return;
    say(`${textOf(n)} is ${t.plain ? "a plain number" : U.kindWords(t.unit)}, not a condition; compare it with something, for example ${quote("sleep.asleep > 7 h")}.`, n.at);
  };

  /** A plain number next to a quantity of unit `u`: allowed for plain ratios, counts and scores, and for 0 with any amount. */
  const plainFits = (n: Node, u: U.Unit) => {
    if (U.affine(u)) return false;
    const d = U.dims(u);
    const keys = Object.keys(d);
    if (keys.length === 0) return true;
    if (keys.length === 1 && (d.count === 1 || d.score === 1) && U.ratio(u, keys[0] === "count" ? U.unitOf("count") : U.unitOf("score")).n === 1 && U.ratio(u, keys[0] === "count" ? U.unitOf("count") : U.unitOf("score")).d === 1) return true;
    return isZero(n) || (n.t === "neg" && isZero(n.x));
  };
  const plainProblem = (plainNode: Node, other: Node, ot: Ty & { k: "q" }) => {
    const a = U.affine(ot.unit);
    if (a === "clock") return `${textOf(plainNode)} has no unit; write a time of day like ${quote("23:30")}, or a duration like ${quote("30 min")}.`;
    if (a) return `${textOf(plainNode)} has no unit; write it with one, for example ${quote(`2 ${a === "degC" ? "degC" : "dB"}`)}.`;
    const example = U.dims(ot.unit).s === 1 && Object.keys(U.dims(ot.unit)).length === 1 ? ` for example ${quote(`${src.slice(plainNode.at.start, plainNode.at.end).trim()} h`)} or ${quote(`${src.slice(plainNode.at.start, plainNode.at.end).trim()} min`)}` : "";
    return `${textOf(plainNode)} has no unit, so Meridian cannot tell how much it is next to ${textOf(other)}, which is ${U.kindWords(ot.unit)} in ${unitPhrase(ot.unit)}; write it with a unit,${example ? example : " for example the same unit"}.`;
  };

  /**
   * The common unit of two quantities that are added, subtracted, compared or put side by side
   * (min, max, if): with conversions to it, or a problem. A constant is converted to the other
   * side's unit (so "85 %" becomes exactly 0.85 next to a share); otherwise both go to the finer unit.
   */
  const unify = (verb: string, na: Node, ta: Ty & { k: "q" }, nb: Node, tb: Ty & { k: "q" }, mode: "add" | "sub" | "side"): { unit: U.Unit; fa: Ev; fb: Ev; plain: boolean; result: U.Unit } | null => {
    if (ta.plain && tb.plain) return { unit: U.NONE, fa: ta.f, fb: tb.f, plain: true, result: U.NONE };
    if (ta.plain || tb.plain) {
      const [pn, pt, on, ot] = ta.plain ? [na, ta, nb, tb] : [nb, tb, na, ta];
      if (!plainFits(pn, ot.unit)) {
        say(plainProblem(pn, on, ot), pn.at);
        return null;
      }
      // the plain number is read in the other side's unit
      return { unit: ot.unit, fa: ta.plain ? pt.f : ot.f, fb: tb.plain ? pt.f : ot.f, plain: false, result: ot.unit };
    }
    const aa = U.affine(ta.unit);
    const ab = U.affine(tb.unit);
    const kind = (a: string) => (a === "clock" ? "times of day" : a === "degC" ? "temperatures" : "sound levels");
    if (aa && ab) {
      if (aa !== ab) {
        say(`Meridian cannot ${verb} ${describe(na, ta)} and ${describe(nb, tb)}.`, { start: na.at.start, end: nb.at.end });
        return null;
      }
      if (mode === "add") {
        say(`Two ${kind(aa)} cannot be added: ${textOf(na)} and ${textOf(nb)} are both ${U.kindWords(ta.unit)}. Subtract one from the other to get ${aa === "clock" ? "a duration" : "a difference"}.`, { start: na.at.start, end: nb.at.end });
        return null;
      }
      return { unit: ta.unit, fa: ta.f, fb: tb.f, plain: false, result: mode === "sub" ? U.deltaOf(ta.unit) : ta.unit };
    }
    if (aa || ab) {
      const [pn, pt, dn, dt] = aa ? [na, ta, nb, tb] : [nb, tb, na, ta];
      const delta = U.deltaOf(pt.unit);
      const fits = U.sameDims(dt.unit, delta) && !U.hasAffine(dt.unit);
      if (mode === "side" || !fits || (mode === "sub" && !aa)) {
        if (fits && mode === "sub") say(`${textOf(nb)} is ${U.kindWords(tb.unit)}, so it cannot be taken from ${textOf(na)}, which is ${U.kindWords(ta.unit)}.`, { start: na.at.start, end: nb.at.end });
        else if (fits) say(`Meridian cannot ${verb} ${describe(na, ta)} and ${describe(nb, tb)}: one is a point on a scale and the other an amount.`, { start: na.at.start, end: nb.at.end });
        else say(`Meridian cannot ${verb} ${describe(pn, pt)} and ${describe(dn, dt)}: only ${unitPhrase(delta)} can move ${U.kindWords(pt.unit)}.`, { start: na.at.start, end: nb.at.end });
        return null;
      }
      const toDelta = dt.constant !== null ? (() => {
        const c = convConst(dt, delta)!;
        return () => c;
      })() : conv(dt, delta);
      return aa ? { unit: pt.unit, fa: ta.f, fb: toDelta, plain: false, result: pt.unit } : { unit: pt.unit, fa: toDelta, fb: tb.f, plain: false, result: pt.unit };
    }
    if (!U.sameDims(ta.unit, tb.unit)) {
      say(`Meridian cannot ${verb} ${describe(na, ta)} and ${describe(nb, tb)}: ${U.kindWords(ta.unit)} and ${U.kindWords(tb.unit)} are different kinds of quantity.`, { start: na.at.start, end: nb.at.end });
      return null;
    }
    const target = ta.constant !== null && tb.constant === null ? tb.unit : tb.constant !== null && ta.constant === null ? ta.unit : U.finer(ta.unit, tb.unit);
    const side = (t: Ty & { k: "q" }): Ev => {
      if (t.constant !== null) {
        const c = convConst(t, target)!;
        return () => c;
      }
      return conv(t, target);
    };
    return { unit: target, fa: side(ta), fb: side(tb), plain: false, result: target };
  };

  const asCondition = (n: Node, t: Ty): Ev | null => {
    if (t.k === "b") return t.f;
    const d = U.dims(t.unit);
    const keys = Object.keys(d);
    const countLike = !t.plain && !U.affine(t.unit) && (keys.length === 0 || (keys.length === 1 && d.count === 1));
    if (!countLike) {
      notCondition(n, t);
      return null;
    }
    const f = t.f;
    return (r, cx) => {
      const v = f(r, cx);
      return v === v ? (v > 0 ? 1 : 0) : NaN;
    };
  };
  const asQuantity = (n: Node, t: Ty): (Ty & { k: "q" }) | null => {
    if (t.k === "q") return t;
    say(`${textOf(n)} is a condition (true or false), not a number; use it after “when” or inside “if(…)”.`, n.at);
    return null;
  };

  /** Runs `f` with a fresh set of missing columns and gives back the value and the set. */
  const isolated = (f: Ev, r: number, cx: EvalContext): [number, Set<string>] => {
    const saved = cx.missing;
    cx.missing = new Set();
    const v = f(r, cx);
    const m = cx.missing;
    cx.missing = saved;
    return [v, m];
  };
  const addAll = (cx: EvalContext, m: Set<string>) => {
    for (const x of m) cx.missing.add(x);
  };

  const walk = (n: Node): T => {
    switch (n.t) {
      case "num":
        return q(n.unit ?? U.NONE, n.unit === null, () => n.v, n.v);
      case "clock":
        return q(U.unitOf("clock"), false, () => n.v, n.v);
      case "col": {
        const c = lookup(n.id);
        if (!c) {
          say(unknownColumn(n.id, o.known ?? []), n.at);
          return ERR;
        }
        const id = n.id;
        return q(c.unit, false, (r, cx) => {
          const col = cx.cols[id];
          const v = col && r >= 0 && r < col.length ? col[r]! : NaN;
          if (!(v === v)) cx.missing.add(id);
          return v;
        });
      }
      case "neg": {
        const t0 = walk(n.x);
        const t = t0 && asQuantity(n.x, t0);
        if (!t) return ERR;
        if (U.affine(t.unit)) {
          say(`${textOf(n.x)} is ${U.kindWords(t.unit)}, which cannot be negative; subtract it from another one instead.`, n.at);
          return ERR;
        }
        const f = t.f;
        return q(t.unit, t.plain, (r, cx) => -f(r, cx), t.constant === null ? null : -t.constant);
      }
      case "bin": {
        const a0 = walk(n.a);
        const b0 = walk(n.b);
        const ta = a0 && asQuantity(n.a, a0);
        const tb = b0 && asQuantity(n.b, b0);
        if (!ta || !tb) return ERR;
        if (n.op === "+" || n.op === "-") {
          const u = unify(n.op === "+" ? "add" : "subtract", n.a, ta, n.b, tb, n.op === "+" ? "add" : "sub");
          if (!u) return ERR;
          const { fa, fb } = u;
          const f: Ev = n.op === "+" ? (r, cx) => fa(r, cx) + fb(r, cx) : (r, cx) => fa(r, cx) - fb(r, cx);
          const c = constantOf(ta) !== null && constantOf(tb) !== null ? f(0, { cols: {}, missing: new Set(), undefinedAt: null }) : null;
          return q(u.result, u.plain, f, c);
        }
        for (const [nn, t] of [
          [n.a, ta],
          [n.b, tb],
        ] as const) {
          if (U.hasAffine(t.unit)) {
            say(`${textOf(nn)} is ${U.kindWords(t.unit)}, which cannot be multiplied or divided; subtract another one from it first to get ${U.affine(t.unit) === "clock" ? "a duration" : "a difference"}.`, nn.at);
            return ERR;
          }
        }
        const fa = ta.f;
        const fb = tb.f;
        const plain = ta.plain && tb.plain;
        if (n.op === "*") {
          const c = ta.constant !== null && tb.constant !== null ? ta.constant * tb.constant : null;
          return q(U.mul(ta.unit, tb.unit), plain, (r, cx) => fa(r, cx) * fb(r, cx), c);
        }
        if (tb.constant === 0) {
          say(`${textOf(n.b)} is zero, and nothing can be divided by zero.`, n.b.at);
          return ERR;
        }
        const divisor = en(n.b);
        const c = ta.constant !== null && tb.constant !== null ? ta.constant / tb.constant : null;
        return q(U.div(ta.unit, tb.unit), plain, (r, cx) => {
          const x = fa(r, cx);
          const y = fb(r, cx);
          if (y === 0 && x === x) {
            cx.undefinedAt ??= `dividing by ${divisor}, which was 0`;
            return NaN;
          }
          return x / y;
        }, c);
      }
      case "cmp": {
        const a0 = walk(n.a);
        const b0 = walk(n.b);
        const ta = a0 && asQuantity(n.a, a0);
        const tb = b0 && asQuantity(n.b, b0);
        if (!ta || !tb) return ERR;
        const u = unify("compare", n.a, ta, n.b, tb, "side");
        if (!u) return ERR;
        const { fa, fb } = u;
        const test: Record<Cmp, (x: number, y: number) => boolean> = { "<": (x, y) => x < y, "<=": (x, y) => x <= y, ">": (x, y) => x > y, ">=": (x, y) => x >= y, "=": (x, y) => x === y, "!=": (x, y) => x !== y };
        const t = test[n.op];
        return {
          k: "b",
          f: (r, cx) => {
            const x = fa(r, cx);
            const y = fb(r, cx);
            return x === x && y === y ? (t(x, y) ? 1 : 0) : NaN;
          },
        };
      }
      case "and":
      case "or": {
        const a0 = walk(n.a);
        const b0 = walk(n.b);
        const fa = a0 && asCondition(n.a, a0);
        const fb = b0 && asCondition(n.b, b0);
        if (!fa || !fb) return ERR;
        const decisive = n.t === "and" ? 0 : 1;
        return {
          k: "b",
          f: (r, cx) => {
            const [x, mx] = isolated(fa, r, cx);
            if (x === decisive) return decisive;
            const [y, my] = isolated(fb, r, cx);
            if (y === decisive) return decisive;
            if (x === x && y === y) return 1 - decisive;
            if (!(x === x)) addAll(cx, mx);
            if (!(y === y)) addAll(cx, my);
            return NaN;
          },
        };
      }
      case "not": {
        const x0 = walk(n.x);
        const f = x0 && asCondition(n.x, x0);
        if (!f) return ERR;
        return { k: "b", f: (r, cx) => 1 - f(r, cx) };
      }
      case "call": {
        if (n.fn === "has") {
          const a = n.args[0]!;
          if (a.t !== "col") {
            say(`${quote("has")} takes a column, for example ${quote("has(hrv.night)")}.`, a.at);
            return ERR;
          }
          if (!lookup(a.id)) {
            say(unknownColumn(a.id, o.known ?? []), a.at);
            return ERR;
          }
          const id = a.id;
          return {
            k: "b",
            f: (r, cx) => {
              const col = cx.cols[id];
              const v = col && r >= 0 && r < col.length ? col[r]! : NaN;
              return v === v ? 1 : 0;
            },
          };
        }
        if (n.fn === "if") {
          const [c0, a0, b0] = n.args.map(walk);
          const fc = c0 && asCondition(n.args[0]!, c0);
          const ta = a0 && asQuantity(n.args[1]!, a0);
          const tb = b0 && asQuantity(n.args[2]!, b0);
          if (!fc || !ta || !tb) return ERR;
          const u = unify("choose between", n.args[1]!, ta, n.args[2]!, tb, "side");
          if (!u) return ERR;
          const { fa, fb } = u;
          return q(u.result, u.plain, (r, cx) => {
            const [c, mc] = isolated(fc, r, cx);
            if (c === 1) return fa(r, cx);
            if (c === 0) return fb(r, cx);
            addAll(cx, mc);
            return NaN;
          });
        }
        const ts: (Ty & { k: "q" })[] = [];
        let bad = false;
        for (const a of n.args) {
          const t0 = walk(a);
          const t = t0 && asQuantity(a, t0);
          if (!t) bad = true;
          else ts.push(t);
        }
        if (bad) return ERR;
        if (n.fn === "abs") {
          const t = ts[0]!;
          if (U.affine(t.unit)) {
            say(`${textOf(n.args[0]!)} is ${U.kindWords(t.unit)}, which has no size apart from its sign.`, n.at);
            return ERR;
          }
          const f = t.f;
          return q(t.unit, t.plain, (r, cx) => Math.abs(f(r, cx)), t.constant === null ? null : Math.abs(t.constant));
        }
        // min and max: every value goes to the unit the first non-plain value unifies to
        let acc: Ty & { k: "q" } = ts[0]!;
        let accNode = n.args[0]!;
        const fs: Ev[] = [];
        let unit = acc.unit;
        let plain = acc.plain;
        for (let i = 1; i < ts.length; i++) {
          const u = unify(`take the ${n.fn === "min" ? "smaller" : "larger"} of`, accNode, acc, n.args[i]!, ts[i]!, "side");
          if (!u) return ERR;
          unit = u.result;
          plain = u.plain;
          acc = { k: "q", unit, plain, f: u.fa, constant: null };
          accNode = n.args[i]!;
        }
        for (let i = 0; i < ts.length; i++) {
          const t = ts[i]!;
          if (t.plain && !plain) fs.push(t.f);
          else if (t.constant !== null) {
            const c = convConst(t, unit)!;
            fs.push(() => c);
          } else fs.push(conv(t, unit));
        }
        const pick = n.fn === "min" ? Math.min : Math.max;
        return q(unit, plain, (r, cx) => {
          let out = fs[0]!(r, cx);
          for (let i = 1; i < fs.length; i++) out = pick(out, fs[i]!(r, cx));
          return out;
        });
      }
    }
  };

  const tv = walk(parsed.value);
  const tw = parsed.when ? walk(parsed.when) : null;
  let value: (Ty & { k: "q" }) | null = null;
  if (tv) {
    if (tv.k === "b") say(`The formula gives a condition, not a value. To keep only some days, write the value first and the condition after “when”, for example ${quote("steps when log.campus")}.`, parsed.value.at);
    else if (tv.plain || tv.constant !== null) say("The formula reads no column, so it would be the same number every day.", parsed.value.at);
    else value = tv;
  }
  let when: Ev | null = null;
  if (parsed.when && tw) when = asCondition(parsed.when, tw);
  let resultUnit: U.Unit | null = value ? value.unit : null;
  if (value && o.declared) {
    const d = o.declared;
    const ok = U.sameDims(value.unit, d) && U.affine(value.unit) === U.affine(d) && !(U.hasAffine(value.unit) && !U.affine(value.unit));
    if (!ok) say(`The formula gives ${U.kindWords(value.unit)} in ${unitPhrase(value.unit)}, but you said the result is in ${unitPhrase(d)} (${U.kindWords(d)}).`, parsed.value.at);
    else resultUnit = d;
  }
  if (value && !o.declared && U.hasAffine(value.unit) && !U.affine(value.unit)) say(`The formula's result mixes ${U.kindWords(value.unit)} with other units, which has no meaning.`, parsed.value.at);

  let english: string | null = null;
  let conditionWords: string | null = null;
  try {
    const v = en(parsed.value);
    conditionWords = parsed.when ? cond(parsed.when) : null;
    english = `${v[0]!.toUpperCase()}${v.slice(1)}${conditionWords ? `, on days when ${conditionWords}` : ""}.`;
  } catch {
    english = null;
  }
  const columns = columnsOf(parsed);
  if (problems.length || !value || !resultUnit || (parsed.when && !when)) return { ok: false, problems, parsed, english, conditionWords, compiled: null, columns };
  const out = resultUnit;
  const vf = U.sameUnit(value.unit, out) ? value.f : conv(value, out);
  return { ok: true, problems: [], parsed, english, conditionWords, compiled: { value: vf, when: when ?? (() => 1), unit: out }, columns };
}

/** "There is no column “stepz”. Did you mean “steps”?" */
function unknownColumn(id: string, known: string[]): string {
  const hyphen = known.find((k) => k.startsWith(`${id}-`) || k.startsWith(`${id} `));
  if (hyphen) return `There is no column ${quote(id)}. A column whose name has a hyphen or a space goes in square brackets: [${hyphen}].`;
  let best: string | null = null;
  let bestD = Infinity;
  for (const k of known) {
    const d = distance(id.toLowerCase(), k.toLowerCase());
    if (d < bestD || (d === bestD && best !== null && k < best)) {
      best = k;
      bestD = d;
    }
  }
  const near = best !== null && bestD <= Math.max(1, Math.floor(id.length / 4));
  return `There is no column ${quote(id)}.${near ? ` Did you mean ${quote(best!)}?` : ""}`;
}

/** Optimal-string-alignment distance: insertions, deletions, substitutions and swaps of neighbours. */
export function distance(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 3) return Math.abs(m - n);
  const d: number[][] = Array.from({ length: m + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[m]![n]!;
}
