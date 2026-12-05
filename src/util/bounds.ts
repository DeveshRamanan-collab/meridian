/**
 * What Meridian will not advise on or schedule: medicines and their forms, doses, supplements,
 * alcohol and other drugs, and clinical care (PLAN.md 22.1; NOTES T1, V16). The trial designer
 * refuses a protocol that names one, and offline Ask refuses the advice part of a question.
 * Matched as whole words or word starts.
 */
export const OUT_OF_BOUNDS =
  /\b(medic\w*|medicine\w*|drugs?|dos(e|es|ed|ing|age)|\d+\s*mg|milligrams?|micrograms?|pills?|capsules?|supplement\w*|vitamins?|melatonin|magnesium|creatine|ashwagandha|prescri\w*|antidepress\w*|ssris?|insulin|ibuprofen|paracetamol|acetaminophen|aspirin|antihistamine\w*|steroids?|inhalers?|alcohol\w*|beers?|wine|spirits|vodka|whisk(e)?y|nicotine|vap(e|es|ing)|cigarettes?|cannabis|cbd|thc|clinical\w*|injections?)\b/i;

/** Whether the text names something Meridian will not advise on. */
export function namesOutOfBounds(text: string): boolean {
  return OUT_OF_BOUNDS.test(text);
}
