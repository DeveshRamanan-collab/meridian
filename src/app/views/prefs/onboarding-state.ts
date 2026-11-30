/**
 * First run, as signals: whether the setup layer is open and which step it is on.
 *
 * Whether setup was already seen is remembered on this device, not in the vault, because
 * it is about this window rather than about the data. Where storage is unavailable the
 * setup is simply offered again to an empty vault, and one click skips it.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import { onVaultSwitch } from "../../core";
import { announce } from "../../ui";
import { isOnboardingStep, type OnboardingStep } from "./prefs-rules";

const KEY = "meridian.onboarded";
const openSignal = signal(false);
const stepSignal = signal<OnboardingStep>("welcome");

export const onboardingOpen: ReadonlySignal<boolean> = openSignal;
export const onboardingStep: ReadonlySignal<OnboardingStep> = stepSignal;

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

// The setup shows one vault's place and settings, so it closes when another vault takes over.
// Whether it opens again is decided from the vault that arrives.
onVaultSwitch(() => closeOnboarding(false));
