/**
 * First run, as signals: whether the setup layer is open and which step it is on.
 *
 * Whether setup was already seen is remembered on this device, not in the vault, because
 * it is about this window rather than about the data. Where storage is unavailable the
 * setup is simply offered again to an empty vault, and one click skips it.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import { announce } from "../../ui";
import { isOnboardingStep, type OnboardingStep } from "./prefs-rules";

const KEY = "meridian.onboarded";
const openSignal = signal(false);
const stepSignal = signal<OnboardingStep>("welcome");

export const onboardingOpen: ReadonlySignal<boolean> = openSignal;
export const onboardingStep: ReadonlySignal<OnboardingStep> = stepSignal;

/**
 * Loads a demo vault of invented data, when something can: the preview swaps in the mock
 * core, and the platform layer can do the same on the Mac. While this is null the setup
 * does not offer demo data.
 */
export const demoVault = signal<null | (() => void | Promise<void>)>(null);

export function wasOnboarded(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function remember(): void {
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    // No storage: the setup is offered again next time the vault is still empty.
  }
}

export function openOnboarding(step: OnboardingStep = "welcome"): void {
  stepSignal.value = isOnboardingStep(step) ? step : "welcome";
  openSignal.value = true;
}

export function goToStep(step: OnboardingStep): void {
  stepSignal.value = step;
}

/** Closes the setup. `finished` is false only when the person chose to look at demo data first. */
export function closeOnboarding(finished = true): void {
  if (!openSignal.peek()) return;
  openSignal.value = false;
  if (finished) {
    remember();
    announce("Setup closed. You can run it again from Settings.");
  }
}
