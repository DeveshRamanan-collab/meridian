/**
 * Reading CSV text (src/ingest/csv.ts, NOTES S32): records, quotes, line ends, the delimiter,
 * the cell readers and column types.
 */
import { describe, expect, it } from "vitest";
import { decodeCsv, describeColumns, detectDecimal, detectDelimiter, parseCsv, readClock, readDate, readDateTime, readNumber, unitOfHeader } from "@/ingest/csv";
import { createRng } from "@/util/random";
import { AIR_CSV, RATINGS_CSV, STRENGTH_CSV } from "../helpers/csv";

/** Writes records as CSV the way a spreadsheet does: quote a field only when it needs it. */
function writeCsv(records: string[][], d: string, eol: string): string {
  const q = (f: string) => (f.includes(d) || f.includes('"') || f.includes("\n") || f.includes("\r") || f === "" ? `"${f.replace(/"/g, '""')}"` : f);
  return records.map((r) => r.map(q).join(d)).join(eol) + eol;
}

describe("parseCsv", () => {
  it("reads quoted fields with delimiters, doubled quotes and line breaks", () => {
    const text = 'a,b,c\n1,"two, three","say ""hi"""\n"x\ny",,z\n';
    expect(parseCsv(text, ",").records).toEqual([
      ["a", "b", "c"],
      ["1", "two, three", 'say "hi"'],
      ["x\ny", "", "z"],
    ]);
    expect(parseCsv(text, ",").lines).toEqual([1, 2, 3]);
  });

  it("reads CRLF, LF and CR line ends, leaves out blank lines and numbers each record's first line", () => {
    const { records, lines } = parseCsv('h1,h2\r\n1,2\r\n\r\n"a\r\nb",3\r4,5', ",");
    expect(records).toEqual([
      ["h1", "h2"],
      ["1", "2"],
      ["a\r\nb", "3"],
      ["4", "5"],
    ]);
    expect(lines).toEqual([1, 2, 4, 6]);
  });

  it("keeps a last record without a line end and a quote inside an unquoted field", () => {
    expect(parseCsv('a,b\n5" tall,x', ",").records).toEqual([
      ["a", "b"],
      ['5" tall', "x"],
    ]);
  });

  it("round-trips random records through a writer, for each delimiter and line end", () => {
    const r = createRng(20261204);
    const alphabet = ['a', 'Z', '7', ' ', ',', ';', '\t', '"', '\n', '\r\n', 'é', '°', '.', '-'];
    for (let trial = 0; trial < 300; trial++) {
      const d = [",", ";", "\t"][r.int(3)]!;
      const eol = ["\n", "\r\n"][r.int(2)]!;
      const width = 1 + r.int(5);
      const records = Array.from({ length: 1 + r.int(6) }, () =>
        Array.from({ length: width }, () => Array.from({ length: r.int(7) }, () => alphabet[r.int(alphabet.length)]!).join("")),
      );
      // a record of one empty field is a blank line, which the reader leaves out (the writer quotes it, so it survives)
      expect(parseCsv(writeCsv(records, d, eol), d).records).toEqual(records);
    }
  });
});

describe("delimiter, decoding and numbers", () => {
  it("finds comma, semicolon and tab files", () => {
    expect(detectDelimiter(AIR_CSV)).toBe(",");
    expect(detectDelimiter(RATINGS_CSV)).toBe(";");
    expect(detectDelimiter(STRENGTH_CSV)).toBe("\t");
  });

  it("drops a UTF-8 byte-order mark and reads UTF-16 with one", () => {
    const utf8 = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("a,b\n1,2")]);
    expect(decodeCsv(utf8)).toBe("a,b\n1,2");
    const s = "Date\tCO2\n2026-11-20\t600";
    const utf16 = new Uint8Array(2 + s.length * 2);
    utf16.set([0xff, 0xfe]);
    for (let i = 0; i < s.length; i++) utf16[2 + 2 * i] = s.charCodeAt(i);
    expect(decodeCsv(utf16)).toBe(s);
  });

  it("reads numbers as spreadsheets write them, in either decimal mark", () => {
    expect(readNumber("4.2")).toBe(4.2);
    expect(readNumber("-3")).toBe(-3);
    expect(readNumber("1,234.5")).toBe(1234.5);
    expect(readNumber("72 kg")).toBe(72);
    expect(readNumber("45%")).toBe(45);
    expect(readNumber(".5")).toBe(0.5);
    expect(readNumber("12,5", ",")).toBe(12.5);
    expect(readNumber("1.234,5", ",")).toBe(1234.5);
    for (const t of ["", "V4", "1e9", "12,5", "abc", "1.2.3", "=1+1", "0x10"]) expect(readNumber(t), t).toBeNull();
    expect(detectDecimal([["12,5", "3,25"], ["4.0"]], ";")).toBe(",");
    expect(detectDecimal([["12,5"]], ",")).toBe(".");
  });

  it("reads dates, times and date-times, with offsets and in each order", () => {
    expect(readDate("2026-11-29", "ymd")).toEqual({ y: 2026, mo: 11, d: 29, h: 0, mi: 0, s: 0 });
    expect(readDate("29/11/2026", "dmy")).toMatchObject({ y: 2026, mo: 11, d: 29 });
    expect(readDate("11/29/26", "mdy")).toMatchObject({ y: 2026, mo: 11, d: 29 });
    expect(readDate("31/11/2026", "dmy")).toBeNull();
    expect(readDate("29/02/2027", "dmy")).toBeNull();
    expect(readDate("29/02/2028", "dmy")).toMatchObject({ mo: 2, d: 29 });
    expect(readDate("2026-11-29", "dmy")).toBeNull();
    expect(readDateTime("2026-11-20T08:05:00+11:00", "ymd")).toEqual({ y: 2026, mo: 11, d: 20, h: 8, mi: 5, s: 0, offset: 39600 });
    expect(readDateTime("2026-11-20 08:05:00 -0330", "ymd")).toMatchObject({ offset: -12600 });
    expect(readDateTime("2026-11-20T21:05:07.250Z", "ymd")).toMatchObject({ h: 21, mi: 5, s: 7, offset: 0 });
    expect(readDateTime("20/11/2026, 7:05 pm", "dmy")).toEqual({ y: 2026, mo: 11, d: 20, h: 19, mi: 5, s: 0 });
    expect(readDateTime("2026-11-20", "ymd")).toBeNull();
    expect(readClock("07:14")).toEqual({ h: 7, mi: 14, s: 0 });
    expect(readClock("12:30 am")).toEqual({ h: 0, mi: 30, s: 0 });
    expect(readClock("24:00")).toBeNull();
    expect(readClock("13:00 pm")).toBeNull();
  });
});

describe("describeColumns", () => {
  const columnsOf = (text: string) => {
    const d = detectDelimiter(text);
    const { records } = parseCsv(decodeCsv(new TextEncoder().encode(text)), d);
    const rows = records.slice(1);
    return describeColumns(records[0]!, rows, detectDecimal(rows, d));
  };

  it("types a sensor export's columns and reads units from the header", () => {
    const cols = columnsOf(AIR_CSV);
    expect(cols.map((c) => c.type)).toEqual(["datetime", "number", "number", "number", "number"]);
    expect(cols[0]).toMatchObject({ order: "ymd", offsets: true, parses: 1, filled: 1 });
    expect(cols[1]).toMatchObject({ unit: "µg/m³", filled: 0.75, parses: 1 });
    expect(unitOfHeader("Weight (kg)")).toBe("kg");
    expect(unitOfHeader("Exercise")).toBeUndefined();
  });

  it("types day-first dates and gives the share of rows that parse", () => {
    const cols = columnsOf(RATINGS_CSV);
    expect(cols.map((c) => c.type)).toEqual(["date", "number", "number", "text"]);
    // 31/11 is no date, and 21 to 24 are above 12, so the order is certain
    expect(cols[0]).toMatchObject({ order: "dmy", parses: 0.8 });
    expect(cols[0]!.orderAmbiguous).toBeUndefined();
    expect(cols[3]).toMatchObject({ type: "text", distinct: 3, filled: 0.6 });
  });

  it("says when day-month and month-day both fit", () => {
    const cols = describeColumns(["When"], [["01/02/2026"], ["03/04/2026"]], ".");
    expect(cols[0]).toMatchObject({ type: "date", order: "dmy", orderAmbiguous: true });
    const us = describeColumns(["When"], [["01/02/2026"], ["12/25/2026"]], ".");
    expect(us[0]).toMatchObject({ type: "date", order: "mdy" });
  });

  it("types split date and time columns and text categories", () => {
    const cols = columnsOf(STRENGTH_CSV);
    expect(cols.map((c) => c.type)).toEqual(["date", "time", "text", "number", "text"]);
    expect(cols[2]).toMatchObject({ distinct: 2 });
    expect(describeColumns(["Nothing"], [[""], [" "]], ".")[0]).toMatchObject({ type: "empty", filled: 0 });
  });
});
