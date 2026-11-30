/**
 * First run (PLAN.md 8, "First run"): a layer over the empty app that says what Meridian
 * is, where the vault lives and what protects it, how time is counted, what you want from
 * it and what Claude receives, and ends at the first import.
 *
 * Every step uses the same controls as Settings, so a choice made here is the saved
 * setting, and nothing here is required: each step has a working default and the whole
 * layer can be skipped. It can be run again from Settings.
 */
import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import type { VaultInfo } from "@/contracts";
import { formatBytes } from "@/ui/format";
import { Button, Chip, Icon, IconButton, Mark, Skeleton, type IconName } from "@/ui/kit";
import { core, invalidateResources, useResource } from "../../core";
import { importView, openImport } from "../../import/state";
import { announce } from "../../ui";
import { hasDemo, offersDemo, openDemoVault } from "../../vaults";
import { ClaudeControl, GoalCards, GoalsText, Row, TimeControls, useSettings } from "./Prefs";
import { closeOnboarding, goToStep, onboardingOpen, onboardingStep } from "./onboarding-state";
import { ONBOARDING_STEPS, placeWords, protectionWords, stepFrom, stepWords } from "./prefs-rules";
import "./onboarding.css";

function Point(props: { icon: IconName; title: string; children: ComponentChildren }) {
  return (
    <li class="ob-point">
      <span class="ob-point-icon" aria-hidden="true">
        <Icon name={props.icon} size={20} />
      </span>
      <div>
        <p class="t-13 w-600">{props.title}</p>
        <p class="t-12 c-3">{props.children}</p>
      </div>
    </li>
  );
}

function VaultStep(props: { info: VaultInfo | undefined; demo: boolean }) {
  const v = props.info;
  if (!v) return <Skeleton shape="block" height={132} label="Checking where the vault is" />;
  const place = placeWords(v, props.demo);
  const guard = protectionWords(v, props.demo);
  return (
    <div class="ob-rows">
      <Row title={place.where} note={v.path ? <span class="mono">{v.path}</span> : place.note}>
        {v.bytesUsed != null && v.head ? <span class="t-13 num">{formatBytes(v.bytesUsed)}</span> : null}
      </Row>
      <Row title={guard.label} note={guard.note}>
        <Chip tone={guard.ok === true ? "good" : guard.ok === false ? "watch" : undefined} icon={guard.ok === true ? "lock" : guard.ok === false ? "warning" : undefined} dot={false}>
          {guard.chip}
        </Chip>
      </Row>
      {v.location === "desktop" && guard.ok !== true ? (
        <div class="ob-aside">
          <p class="t-12 c-2 prose">Turning on FileVault in System Settings, under Privacy and Security, encrypts this whole disk, including the vault. You can carry on without it and turn it on later.</p>
          <Button size="sm" icon="refresh" onClick={() => invalidateResources("vault.info")}>
            Check again
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Layer() {
  const step = onboardingStep.value;
  const c = core.value;
  const { settings, save, problem } = useSettings();
  const vault = useResource<VaultInfo>(c ? "vault.info" : null, () => c!.vault.info());
  // Opening the demo replaces the vault on screen, so it is offered only when that loses nothing.
  const demo = hasDemo.value && offersDemo(vault.data, importView.value.state === "importing");
  const layer = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const back = document.activeElement;
    // The layer scrolls by itself; the page behind it stays where it was.
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = before;
      if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
    };
  }, []);

  // A new step starts at its top, with its heading read out.
  useEffect(() => {
    layer.current?.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [step]);

  // Tab stays inside the layer while it is open.
  const keepFocus = (e: KeyboardEvent) => {
    if (e.key !== "Tab" || !layer.current) return;
    const stops = [...layer.current.querySelectorAll<HTMLElement>('button:not([disabled]), select, input, a[href], [tabindex="0"]')].filter((el) => el.offsetParent !== null);
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (!first || !last) return;
    const at = document.activeElement;
    if (e.shiftKey && (at === first || !layer.current.contains(at) || at === heading.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && at === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const i = ONBOARDING_STEPS.indexOf(step);
  const words = stepWords[step];
  const next = () => goToStep(stepFrom(step, 1));
  const back = () => goToStep(stepFrom(step, -1));
  const importNow = () => {
    closeOnboarding();
    openImport();
  };
  const lookAround = async () => {
    if (!demo) return;
    closeOnboarding(false);
    if (await openDemoVault()) announce("Demo data loaded. Everything you see is invented.");
  };

  return (
    <div class="ob-layer" role="dialog" aria-modal="true" aria-labelledby="ob-title" ref={layer} onKeyDown={keepFocus}>
      <div class="ob-close">
        <IconButton icon="close" label="Skip setup" onClick={() => closeOnboarding()} />
      </div>
      <div class="ob">
        <aside class="ob-side">
          <p class="ob-brand">
            <Mark size={28} />
            <span class="t-15 w-600">Meridian</span>
          </p>
          <ol class="ob-steps" aria-label="Setup steps">
            {ONBOARDING_STEPS.map((s, k) => (
              <li key={s}>
                <button type="button" class={"ob-step" + (s === step ? " is-on" : k < i ? " is-done" : "")} aria-current={s === step ? "step" : undefined} aria-label={`${k + 1}. ${stepWords[s].short}${k < i ? ", seen" : ""}`} onClick={() => goToStep(s)}>
                  <span class="ob-step-n num" aria-hidden="true">
                    {k < i ? <Icon name="check" size={16} /> : k + 1}
                  </span>
                  <span class="ob-step-name t-13" aria-hidden="true">
                    {stepWords[s].short}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </aside>

        <section class={"ob-panel surface-glass lit ob-panel-" + step} key={step}>
          <header class="ob-head">
            {step === "welcome" ? <Mark size={56} class="ob-mark" /> : null}
            <p class="eyebrow">{step === "welcome" ? "Welcome to Meridian" : `Step ${i + 1} of ${ONBOARDING_STEPS.length}`}</p>
            <h1 id="ob-title" class="ob-title" tabIndex={-1} ref={heading}>
              {words.title}
            </h1>
            <p class="ob-lede c-2 prose">{words.lede}</p>
          </header>

          <div class="ob-body">
            {step === "welcome" ? (
              <ul class="ob-points">
                <Point icon="lock" title="It stays on this device">
                  Your health data is kept in one vault here. Nothing leaves it unless you ask Claude a question or open a briefing Claude wrote.
                </Point>
                <Point icon="check" title="Every number is computed here">
                  Claude writes the explanation. The engine on this device does the counting, and checks every figure before you see it.
                </Point>
                <Point icon="shield" title="It says how sure it is">
                  Each claim is marked as recorded, estimated, calculated or forecast, and opens to the records behind it.
                </Point>
                <Point icon="info" title="Not a medical device">
                  Meridian describes your own records. It does not diagnose, and a flag here is a reason to look, not a finding.
                </Point>
              </ul>
            ) : step === "vault" ? (
              <VaultStep info={vault.data} demo={c?.mode === "mock"} />
            ) : !settings ? (
              step === "ready" ? null : (
                <Skeleton shape="block" height={160} label="Loading your settings" />
              )
            ) : step === "time" ? (
              <div class="ob-rows">
                <TimeControls settings={settings} save={save} />
              </div>
            ) : step === "goals" ? (
              <div class="ob-goals">
                <GoalCards settings={settings} save={save} />
                <GoalsText settings={settings} save={save} />
              </div>
            ) : step === "claude" ? (
              <div class="ob-rows">
                <ClaudeControl settings={settings} save={save} />
              </div>
            ) : null}
            {step === "ready" ? (
              <ol class="ob-how">
                <li>
                  <span class="ob-how-n num" aria-hidden="true">
                    1
                  </span>
                  <div>
                    <p class="t-13 w-600">Export on your iPhone</p>
                    <p class="t-12 c-3">In the Health app, tap your picture, then Export All Health Data. It takes a few minutes.</p>
                  </div>
                </li>
                <li>
                  <span class="ob-how-n num" aria-hidden="true">
                    2
                  </span>
                  <div>
                    <p class="t-13 w-600">Send the ZIP to this Mac</p>
                    <p class="t-12 c-3">AirDrop is the quickest way. The file is called export.zip.</p>
                  </div>
                </li>
                <li>
                  <span class="ob-how-n num" aria-hidden="true">
                    3
                  </span>
                  <div>
                    <p class="t-13 w-600">Give it to Meridian</p>
                    <p class="t-12 c-3">Drop the file on the window or choose it. Meridian reads it here and keeps a receipt of everything it found.</p>
                  </div>
                </li>
              </ol>
            ) : null}
          </div>

          <p class={"ob-status t-12" + (problem ? " is-problem" : " c-3")} role="status" aria-live="polite">
            {problem ?? (step === "time" || step === "goals" || step === "claude" ? "Each choice is saved as you make it." : "")}
          </p>

          <footer class="ob-foot">
            {step === "welcome" ? (
              <Button variant="ghost" onClick={() => closeOnboarding()}>
                Skip setup
              </Button>
            ) : (
              <Button variant="ghost" icon="chevronLeft" onClick={back}>
                Back
              </Button>
            )}
            <span class="ob-foot-gap" />
            {(step === "welcome" || step === "ready") && demo ? (
              <Button onClick={() => void lookAround()}>Look around with demo data</Button>
            ) : null}
            {step === "ready" ? (
              <Button variant="primary" icon="import" onClick={importNow}>
                Import a Health export
              </Button>
            ) : (
              <Button variant="primary" iconRight="arrowRight" onClick={next}>
                {step === "welcome" ? "Set up Meridian" : "Continue"}
              </Button>
            )}
          </footer>
        </section>
      </div>
    </div>
  );
}

export function Onboarding() {
  return onboardingOpen.value ? <Layer /> : null;
}
