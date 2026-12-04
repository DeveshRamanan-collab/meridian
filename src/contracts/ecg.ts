/**
 * The ECG tracing desk (A40, PLAN.md 16.1 and 29.5): Apple's ECG recordings from the export's
 * `electrocardiograms/` folder, each a voltage strip of about 30 seconds at 512 samples a second
 * with the watch's own classification. The core gives the samples at full resolution, the
 * classification exactly as the watch wrote it, measurements between two points (time and
 * voltage, as calipers give them) and the symptoms in your log around each recording.
 *
 * Meridian interprets nothing in a recording: the classification is the device's label, shown as
 * the device's, and no number here is a diagnosis. Everything read from a file (the
 * classification, symptoms, device, lead) is untrusted text: render it with `textContent`.
 * The file's name and date-of-birth lines are dropped when it is read (NOTES.md E14).
 */
import type { LogEntry, SnapshotId, TimeRange, UtcSeconds } from "./types";

/**
 * The watch's classification sorted into a few groups, so a screen can pick an icon or a filter;
 * the words shown are always `classification.text`, Apple's own label.
 */
export type EcgClassKind = "sinus_rhythm" | "atrial_fibrillation" | "high_heart_rate" | "low_heart_rate" | "inconclusive" | "poor_recording" | "not_classified" | "other";

export interface EcgSummary {
  /** `ecg:<UTC seconds of the recording's start>`; stable across exports (NOTES.md E15). */
  id: string;
  snapshot: SnapshotId;
  /** The file's path inside the export, such as `electrocardiograms/ecg_2026-06-02.csv`. Untrusted text. */
  file: string;
  /** Start of the recording (UTC seconds); null when the file's date line could not be read. */
  start: UtcSeconds | null;
  /** start + duration; null with `start`. */
  end: UtcSeconds | null;
  /** Samples a second as the file states it (512 for Apple Watch). */
  sampleRate: number;
  samples: number;
  durationS: number;
  classification: {
    /** The watch's label exactly as the file wrote it ("Sinus Rhythm"), or null when the line is empty or missing. */
    text: string | null;
    kind: EcgClassKind;
  };
  /**
   * One sentence that attributes the label to the device, for example "Your watch’s ECG app
   * labelled this recording “Sinus Rhythm”." Never a diagnosis.
   */
  classificationWords: string;
  /** Symptoms chosen on the watch or phone when the recording was saved (the file's Symptoms line). Untrusted text. */
  appleSymptoms: string[];
  /** The device model as written ("Watch6,18"), or null. Untrusted text. */
  device: string | null;
  softwareVersion: string | null;
  /** "Lead I" for the watch. Untrusted text. */
  lead: string | null;
  /** Symptoms in your log near the recording (see `EcgSymptom`). */
  symptomCount: number;
  /** Lines of the file that were neither a known header nor a sample (left out, counted). */
  skippedLines: number;
}

/** A symptom from your log near a recording. */
export interface EcgSymptom {
  entry: LogEntry;
  /** "during" when the entry's time overlaps the recording (an attached symptom), otherwise before or after it. */
  when: "during" | "before" | "after";
  /** Minutes between the entry and the recording; 0 for "during". */
  minutesApart: number;
}

export interface EcgRecording extends EcgSummary {
  /** Voltage in microvolts, one value per sample at `sampleRate`, exactly as recorded. */
  voltage: Float64Array;
  /** The lowest and highest voltage of the strip, µV, for the drawing's scale. */
  range: { min: number; max: number };
  /** Your log's symptoms from an hour before the recording to an hour after it, oldest first. */
  symptoms: EcgSymptom[];
  /** A fixed sentence for the desk: Meridian shows the device's classification and adds no interpretation. */
  note: string;
}

/** One caliper end: the sample nearest the asked time (or the peak or trough it snapped to). */
export interface EcgPoint {
  sample: number;
  /** Seconds from the start of the recording (sample / sampleRate). */
  t: number;
  /** Voltage at that sample, µV. */
  uv: number;
}

export interface EcgMeasureRequest {
  id: string;
  /** The two caliper ends, in seconds from the start of the recording. */
  a: number;
  b: number;
  /**
   * "none" (default): each end is the nearest sample. "peak" or "trough": each end moves to the
   * highest or lowest sample within `snapMs` of it, as when placing calipers on R waves.
   */
  snap?: "none" | "peak" | "trough";
  /** Half-width of the snapping search, milliseconds; 1 to 200, default 40. */
  snapMs?: number;
  snapshot?: SnapshotId;
}

export interface EcgMeasurement {
  id: string;
  a: EcgPoint;
  b: EcgPoint;
  /** b.t − a.t in milliseconds (negative when b is before a). */
  intervalMs: number;
  /** b.uv − a.uv in microvolts. */
  voltageUv: number;
  /** 60 / |interval| in seconds: the rate per minute if the two ends mark consecutive beats; null for a zero interval. */
  perMinute: number | null;
  /** One plain sentence with the numbers above. */
  words: string;
}

export interface EcgClient {
  /** The recordings in a snapshot's export, oldest first; with `range`, those starting in [start, end). Recordings without a readable date come last. */
  list(q?: { range?: TimeRange; snapshot?: SnapshotId }): Promise<EcgSummary[]>;
  /** One recording at full resolution with its log symptoms. `not_found` for an unknown id. */
  recording(id: string, snapshot?: SnapshotId): Promise<EcgRecording>;
  /** Caliper measurement between two points. `invalid_query` for points outside the strip. */
  measure(q: EcgMeasureRequest): Promise<EcgMeasurement>;
  /**
   * Adds a symptom to your log (kind "symptom") at the recording's time, so it is attached to it
   * and appears everywhere your log does. `value` is an optional 0 to 10 intensity.
   */
  attachSymptom(q: { id: string; key: string; value?: number | null; note?: string; snapshot?: SnapshotId }): Promise<LogEntry>;
}
