/**
 * The frame around every view (PLAN.md 7): a left rail with the destinations, a top bar
 * holding the shared selection and the snapshot indicator, and below 720 px a bottom bar
 * with the five main destinations.
 */
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import type { VaultInfo } from "@/contracts";
import { springs } from "@/design/tokens";
import { spring } from "@/ui/motion/spring";
import { formatInstant, formatRelative, formatWeek } from "@/ui/format";
import { Button, Chip, Icon, IconButton, Mark } from "@/ui/kit";
import { core, useResource } from "../core";
import { destinationById, destinations, go, route, type Destination } from "../routes";
import { NO_WEEK, canStepWeek, crumbs, displayZone, goToCrumb, stepBack, stepWeek, viewSnapshot, week, weeks, setWeek } from "../selection";
import { askOpen, moreOpen, paletteOpen } from "../ui";
import { PortalPill } from "@/ui/portal/Portal";
import { foundExport } from "../downloads";
import { cancelImport, importOpen, importView, openImport } from "../import/state";
import { leaveDemo, onDemo } from "../vaults";
import "./shell.css";

// ───────────────────────────────────────────────────────────── rail

function RailLink(props: { d: Destination; active: boolean }) {
  const { d } = props;
  return (
    <li>
      <a
        class="rail-link"
        href={`#${d.id}`}
        aria-current={props.active ? "page" : undefined}
        aria-label={d.label}
        data-tip={d.label}
        data-keys={d.key}
        data-tip-side="right"
        data-route={d.id}
        onClick={(e) => {
          e.preventDefault();
          go(d.id);
        }}
      >
        <Icon name={d.icon} />
      </a>
    </li>
  );
}

export function Rail() {
  const current = route.value;
  const navRef = useRef<HTMLElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const y = useRef<ReturnType<typeof spring> | null>(null);

  // The glowing marker slides between destinations with the snappy spring.
  useLayoutEffect(() => {
    const nav = navRef.current;
    const pill = pillRef.current;
    if (!nav || !pill) return;
    const link = nav.querySelector<HTMLElement>(`[data-route="${current}"]`);
    if (!link) {
      pill.style.opacity = "0";
      return;
    }
    const top = link.getBoundingClientRect().top - nav.getBoundingClientRect().top + link.offsetHeight / 2;
    pill.style.opacity = "1";
    if (!y.current) {
      y.current = spring(top, springs.snappy, (v) => {
        pill.style.transform = `translate3d(0, ${v.toFixed(2)}px, 0)`;
      });
      y.current.jump(top);
    } else y.current.set(top);
  }, [current]);
  // The lower links sit at the rail's foot, so they move when the rail's height does (the window
  // is resized, or the rail starts lower in the Mac app's own window). The marker goes with them at once.
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => {
      const link = nav.querySelector<HTMLElement>(`[data-route="${route.peek()}"]`);
      if (link) y.current?.jump(link.getBoundingClientRect().top - nav.getBoundingClientRect().top + link.offsetHeight / 2);
    });
    watch.observe(nav);
    return () => watch.disconnect();
  }, []);
  useEffect(() => () => y.current?.dispose(), []);

  const group = (g: Destination["group"]) => destinations.filter((d) => d.group === g);
  return (
    <nav ref={navRef} class="rail surface-glass lit" aria-label="Destinations">
      <span ref={pillRef} class="rail-pill" aria-hidden="true" />
      <a
        class="rail-mark"
        href="#week"
        aria-label="Meridian: this week"
        onClick={(e) => {
          e.preventDefault();
          go("week");
        }}
      >
        <Mark size={28} />
      </a>
      <ul class="rail-group">
        {group("main").map((d) => (
          <RailLink key={d.id} d={d} active={current === d.id} />
        ))}
      </ul>
      <span class="rail-rule" aria-hidden="true" />
      <ul class="rail-group">
        {group("tools").map((d) => (
          <RailLink key={d.id} d={d} active={current === d.id} />
        ))}
      </ul>
      <span class="rail-spacer" />
      <ul class="rail-group">
        <li>
          <button
            type="button"
            class="rail-link"
            aria-label="Ask"
            aria-expanded={askOpen.value}
            data-tip="Ask a question"
            data-keys="/"
            data-tip-side="right"
            onClick={() => (askOpen.value = !askOpen.value)}
          >
            <Icon name="ask" />
          </button>
        </li>
        {group("system").map((d) => (
          <RailLink key={d.id} d={d} active={current === d.id} />
        ))}
      </ul>
    </nav>
  );
}

// ───────────────────────────────────────────────────────────── bottom bar (below 720 px)

export function TabBar() {
  const current = route.value;
  const main = destinations.filter((d) => d.group === "main");
  const inMore = !main.some((d) => d.id === current);
  return (
    <nav class="tabbar surface-glass" aria-label="Destinations">
      {main.map((d) => (
        <a
          key={d.id}
          class="tabbar-link"
          href={`#${d.id}`}
          aria-current={current === d.id ? "page" : undefined}
          onClick={(e) => {
            e.preventDefault();
            go(d.id);
          }}
        >
          <Icon name={d.icon} />
          <span>{d.label}</span>
        </a>
      ))}
      <button type="button" class="tabbar-link" aria-expanded={moreOpen.value} aria-current={inMore ? "page" : undefined} onClick={() => (moreOpen.value = !moreOpen.value)}>
        <Icon name="more" />
        <span>More</span>
      </button>
    </nav>
  );
}

/** The sheet behind "More" on narrow screens: the tools, Ask and Settings. */
export function MoreSheet() {
  const open = moreOpen.value;
  const rest = destinations.filter((d) => d.group !== "main");
  return (
    <div class="more-sheet surface-float" data-open={open ? "1" : "0"} {...(open ? {} : { inert: true })} role="dialog" aria-label="More destinations">
      <ul>
        {rest.map((d) => (
          <li key={d.id}>
            <a
              href={`#${d.id}`}
              class="more-link"
              aria-current={route.value === d.id ? "page" : undefined}
              onClick={(e) => {
                e.preventDefault();
                moreOpen.value = false;
                go(d.id);
              }}
            >
              <Icon name={d.icon} />
              <span class="t-13 w-500">{d.label}</span>
              <span class="t-12 c-3 truncate">{d.purpose}</span>
            </a>
          </li>
        ))}
        <li>
          <button
            type="button"
            class="more-link"
            onClick={() => {
              moreOpen.value = false;
              askOpen.value = true;
            }}
          >
            <Icon name="ask" />
            <span class="t-13 w-500">Ask</span>
            <span class="t-12 c-3 truncate">Questions in plain English</span>
          </button>
        </li>
      </ul>
    </div>
  );
}

// ───────────────────────────────────────────────────────────── top bar

function Breadcrumbs() {
  const list = crumbs.value;
  if (list.length <= 1) return null;
  return (
    <nav class="crumbs" aria-label="Selection path">
      <IconButton icon="chevronLeft" label="Back one step" keys="⌫" size="sm" onClick={() => stepBack()} />
      <ol>
        {list.map((c, i) => {
          const last = i === list.length - 1;
          return (
            <li key={i} class={last ? "is-current" : undefined}>
              {i > 0 ? <Icon name="chevronRight" size={16} class="crumb-sep" /> : null}
              {last ? (
                <span class="crumb" aria-current="location">
                  {c.label}
                </span>
              ) : (
                <button type="button" class="crumb" onClick={() => goToCrumb(i)} data-tip={i === 0 ? "Back to the whole week" : undefined} data-keys={i === 0 ? "⇧ ⌫" : undefined}>
                  {c.label}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function WeekStepper() {
  const w = week.value;
  const list = weeks.value;
  const latest = list[list.length - 1];
  // No vault has answered yet (or none could be opened): there is no week to name.
  if (w === NO_WEEK) return null;
  return (
    <div class="week-stepper" role="group" aria-label="Week">
      <IconButton icon="chevronLeft" label="Previous week" keys="[" size="sm" disabled={!canStepWeek(-1)} onClick={() => stepWeek(-1)} />
      <span class="week-label t-13 w-500" aria-live="polite">
        {formatWeek(w, { dates: true, beside: latest })}
      </span>
      <IconButton icon="chevronRight" label="Next week" keys="]" size="sm" disabled={!canStepWeek(1)} onClick={() => stepWeek(1)} />
      {latest && latest !== w ? (
        <Button size="sm" variant="ghost" onClick={() => setWeek(latest)}>
          Latest
        </Button>
      ) : null}
    </div>
  );
}

function SnapshotIndicator(props: { vault: VaultInfo | undefined }) {
  const c = core.value;
  const v = props.vault;
  const viewing = viewSnapshot.value;
  if (!c || !v) return null;
  const head = v.snapshots.find((s) => s.id === v.head);
  const shown = v.snapshots.find((s) => s.id === viewing) ?? head;
  const demo = c.mode === "mock";
  if (!shown) {
    // Inside the same wrapper as the snapshot chips, so a narrow top bar makes room for the week and the search button the same way.
    return (
      <span class="snapshot">
        <Chip icon="import" tip="Nothing has been imported yet">
          No data yet
        </Chip>
      </span>
    );
  }
  const old = head && shown.id !== head.id;
  const now = Math.floor(Date.now() / 1000);
  const when = formatInstant(shown.importedAt, displayZone.value);
  return (
    <span class="snapshot">
      {demo ? (
        <Chip tone="plan" tip="This is invented sample data, not your health records">
          Demo data
        </Chip>
      ) : null}
      <Chip
        icon={old ? "history" : "shield"}
        tone={old ? "watch" : undefined}
        dot={false}
        tip={old ? `You are looking at an older snapshot, imported ${when}` : `Snapshot imported ${when}. Nothing changes until the next import is published.`}
      >
        {old ? `Snapshot from ${formatRelative(shown.importedAt, now)}` : demo ? "Snapshot" : `Imported ${formatRelative(shown.importedAt, now)}`}
      </Chip>
      {onDemo.value ? (
        <Button size="sm" variant="ghost" class="hud-leave" icon="undo" onClick={() => void leaveDemo()}>
          Leave demo
        </Button>
      ) : null}
    </span>
  );
}

export function Hud() {
  const d = destinationById.get(route.value);
  const c = core.value;
  const vault = useResource<VaultInfo>(c ? "vault.info" : null, () => c!.vault.info());
  const importing = importView.value.state === "importing";
  return (
    <header class="hud surface-glass lit">
      <div class="hud-left">
        <h1 class="hud-title t-15 w-600">{d?.label ?? "Meridian"}</h1>
        <Breadcrumbs />
      </div>
      <div class="hud-right">
        {importing && !importOpen.value ? <PortalPill progress={importView.value.progress} onCancel={cancelImport} onOpen={openImport} /> : null}
        {foundExport.value?.state === "new" && !importing && !importOpen.value ? (
          <Button size="sm" icon="import" class="hud-found" aria-label="New export in Downloads. Open the import screen." data-tip="A new Health export is in Downloads" onClick={openImport}>
            New export
          </Button>
        ) : null}
        {/* What if? plans a week of its own, named beside its calendar, and a trial runs over its own dates; the week being read elsewhere stays as it is and is not shown on either. */}
        {route.value === "whatif" || route.value === "experiments" ? null : <WeekStepper />}
        <SnapshotIndicator vault={vault.data} />
        <button type="button" class="hud-search" onClick={() => (paletteOpen.value = true)} aria-label="Search and commands" aria-keyshortcuts="Meta+K" data-tip="Search everything" data-keys="⌘ K">
          <Icon name="search" size={16} />
          <span class="t-12">Search</span>
          <kbd aria-hidden="true" data-cap="⌘K" />
        </button>
      </div>
    </header>
  );
}
