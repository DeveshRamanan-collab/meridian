/**
 * The questions the Ask panel offers before anything has been asked. No DOM, so it is tested directly.
 */

const ALWAYS = ["How did I sleep this week?", "Did my resting heart rate change?", "How does this week's training compare with my usual?"];

const FOG = "Was my afternoon fog different this week?";
const STEPS = "Were my steps different this week?";

/**
 * Four questions the engine can answer on this vault. The one about afternoon fog is about a rating a person gives, so it is
 * offered only where the vault holds that rating: on a new vault it was answered "there is not enough data", on the first tap.
 * A vault without the rating is offered a question about steps, which every export has.
 */
export function askExamples(columns: { has(id: string): boolean }): string[] {
  return [...ALWAYS, columns.has("log.fog") ? FOG : STEPS];
}
