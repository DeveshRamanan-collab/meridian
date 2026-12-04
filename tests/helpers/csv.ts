/**
 * Invented CSV files for the CSV import tests (PLAN.md 23.3). Every value, name and date here is
 * made up; each file reproduces the shape of a kind of export, not anyone's data.
 */

/** An indoor air sensor's export: one date-time column with offsets, four measurements, comma, LF. */
export const AIR_CSV = [
  "Timestamp,PM2.5 (µg/m³),Temperature (°C),Humidity (%),CO2 (ppm)",
  "2026-11-20T08:00:00+11:00,4.2,21.5,48,612",
  "2026-11-20T08:05:00+11:00,4.6,21.6,48,640",
  "2026-11-20T08:10:00+11:00,,21.7,49,655",
  "2026-11-20T08:15:00+11:00,5.1,21.7,49,671",
  "",
].join("\n");

/** A spreadsheet of daily ratings: byte-order mark, semicolons, day-month-year dates, CRLF, a quoted note with a semicolon and a bad row. */
export const RATINGS_CSV =
  "﻿Date;Energy;Mood;Notes\r\n" +
  '21/11/2026;6;7;"Slept badly; long day"\r\n' +
  "22/11/2026;7;8;\r\n" +
  "23/11/2026;5;12;Mood written on the wrong scale\r\n" +
  "31/11/2026;6;6;Not a real date\r\n" +
  "24/11/2026;8;7;\r\n";

/** A strength app's sets: tabs, date and time in separate columns, one row per exercise, a note with a line break in quotes. */
export const STRENGTH_CSV =
  "Date\tTime\tExercise\tWeight (kg)\tNotes\n" +
  "2026-11-18\t18:30\tBack squat\t80\t\"Felt heavy\nlast set slow\"\n" +
  "2026-11-18\t18:45\tBench press\t60\t\n" +
  "2026-11-21\t07:10\tBack squat\t82.5\t\n" +
  "2026-11-21\t07:25\tBench press\t60\t\n";
