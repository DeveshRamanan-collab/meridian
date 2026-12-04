/**
 * Week (PLAN.md 10.1): "What happened, and what should I do about it?"
 *
 * A headline, then three columns: what changed enough to investigate, what held up from
 * earlier weeks, and what is worth measuring next. Below them: the latest import in brief
 * and the questions only the user can answer.
 *
 * The computed briefing, which the core builds from facts with templates, is always there
 * and is on screen first. When Claude has written the same week from the same snapshot, its
 * briefing is shown in place of it, and either can be read (ClaudeBar). Every number in
 * both is a fact with a receipt: the small round marks in the text open the evidence drawer.
 */
import { useMemo } from "preact/hooks";
import type { AiStatus, Briefing, BriefingItem, BriefingReaction, Fact, ImportReceipt, IsoDate, IsoWeek, VaultInfo } from "@/contracts";
import { formatDay, formatInstant, formatWeek } from "@/ui/format";
import { Button, Chip, Delta, EmptyState, Icon, MaturityBadge, Panel, RollingNumber, Skeleton, toneStyle, type IconName, type Tone } from "@/ui/kit";
import { ReceiptSummary } from "@/ui/portal/Portal";
import { isoDate, localDayOf } from "@/util/tz";
import { MetricChart } from "../../charts/DayChart";
import { core, invalidateResources, useResource } from "../../core";
import { Cited, stripCitations, type FactMap } from "../../evidence/Cited";
import { sampleLabel } from "../../evidence/EvidenceDrawer";
import { windowWords } from "../../evidence/text";
import { openImport, openReceipt } from "../../import/state";
import { go } from "../../routes";
import { displayZone, propose, viewSnapshot, week, weekRange, weeks } from "../../selection";
import { TodayTrial } from "../experiments/TodayTrial";
import { useMetricName, useTones } from "../../tones";
import { openEvidence } from "../../ui";
import { openEvidenceSection } from "../evidence/state";
import { ClaudeBar } from "./ClaudeBar";
import { Reactions } from "./Reactions";
import { authorWords, claudeOffer, pickBriefing, reactionOf, usable } from "./fable-rules";
import { briefingChoice, fableDraft, fableWritten } from "./fable-state";
import { latestByItem, reactionKey } from "./reaction-rules";
import "./week.css";

// ───────────────────────────────────────────────────────────── data

/** Every fact the briefing cites, by id: the week's facts in one call, then any it missed. */
function useFacts(b: Briefing | undefined): FactMap {
  const c = core.value;
  const ids = useMemo(() => {
    if (!b) return [];
    const all = new Set<string>();
    const add = (list: string[]) => list.forEach((id) => id.startsWith("f:") && all.add(id));
    b.changed.forEach((i) => (add(i.ids), i.contraryExample && add(i.contraryExample.ids)));
    b.heldUp.forEach((h) => add(h.ids));
    if (b.planVsActual) add(b.planVsActual.ids);
    b.measureNext.forEach((m) => add(m.ids));
    return [...all].sort();
  }, [b]);
  const res = useResource<Fact[]>(c && b ? `weekfacts:${b.snapshot}:${b.week}:${ids.join(",")}` : null, async () => {
    const list = await c!.evidence.facts({ week: b!.week, snapshot: b!.snapshot });
    const have = new Set(list.map((f) => f.id));
    const missing = ids.filter((id) => !have.has(id));
    const extra = await Promise.allSettled(missing.map((id) => c!.evidence.fact(id, b!.snapshot)));
    return [...list, ...extra.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []))];
  });
  return useMemo(() => new Map((res.data ?? []).map((f) => [f.id, f])), [res.data]);
}

// ───────────────────────────────────────────────────────────── column 1: changed

const confidenceWords = { low: "Low confidence", medium: "Medium confidence", high: "High confidence" } as const;
const confidenceTips = {
  low: "Few days, thin recording or a pattern that could easily be chance. Treat it as a question.",
  medium: "Enough days to take seriously, with something still uncertain.",
  high: "Well recorded and well clear of your usual range.",
} as const;

function Confidence(props: { level: BriefingItem["confidence"] }) {
  const filled = props.level === "high" ? 3 : props.level === "medium" ? 2 : 1;
  return (
    <span class="confidence" data-tip={confidenceTips[props.level]}>
      <span class="confidence-dots" aria-hidden="true">
        {[1, 2, 3].map((i) => (
          <i key={i} class={i <= filled ? "is-on" : undefined} />
        ))}
      </span>
      <span class="t-12 c-3">{confidenceWords[props.level]}</span>
    </span>
  );
}

function ClaimCard(props: { item: BriefingItem; facts: FactMap; tone: (metric: string | undefined) => Tone | undefined; index: number; days: { from: IsoDate; to: IsoDate }; week: IsoWeek; reactionItem: string; origin: "deterministic" | "fable"; reaction: BriefingReaction | undefined }) {
  const { item, facts } = props;
  const nameOf = useMetricName();
  const primary = item.ids.map((id) => facts.get(id)).find((f): f is Fact => !!f);
  const metric = primary?.metric ?? item.chart?.metric;
  const tone = props.tone(metric);
  const samples = primary ? sampleLabel(primary.n) : null;
  const thin = primary?.coverage != null && primary.coverage < 0.75;
  const claim = stripCitations(item.body);
  const open = () => openEvidence({ fact: primary?.id, receipt: primary?.receipt ?? item.ids.find((id) => id.startsWith("r:")), claim });
  const toTimeline = () => {
    if (metric) propose({ metrics: [metric] }, { view: "week", gesture: "link" }, primary?.label ?? item.title);
    go("timeline");
  };
  return (
    <article class="claim surface-glass lit" style={{ ...toneStyle(tone), "--i": props.index }}>
      <header class="claim-head">
        <h3 class="t-15 w-600">
          <button
            type="button"
            class="claim-open"
            onClick={open}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                toTimeline();
              }
            }}
            aria-describedby={`claim-${props.index}`}
          >
            {item.title}
          </button>
        </h3>
        <MaturityBadge kind={item.maturity} short />
      </header>
      {primary ? (
        <div class="claim-figure">
          <RollingNumber value={primary.value} class={"claim-number num" + (primary.kind === "exact_arithmetic" ? " mono" : "")} countUp />
          <div class="claim-compare">
            {primary.comparison?.delta && primary.direction ? <Delta direction={primary.direction}>{primary.comparison.delta}</Delta> : null}
            {primary.comparison ? (
              <span class="t-12 c-3">
                than your usual {primary.comparison.baseline}, {windowWords(primary.comparison.window)}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
      {item.chart ? (
        <div class="claim-chart">
          <MetricChart
            metric={item.chart.metric}
            from={item.chart.from}
            to={item.chart.to}
            step={item.chart.step}
            maturity={item.maturity}
            label={primary?.label ?? item.title}
            color={tone ?? "text2"}
            // The usual value is drawn only when it covers the same span as one bar or point.
            usual={item.chart.overlay === "baseline" && (primary?.comparison?.per ?? "day") === item.chart.step ? primary?.comparison?.baselineRaw : null}
            usualUnit={primary?.unit}
            focus={{ ...props.days, label: "this week" }}
            height={128}
            gutter={primary?.unit === "clock" ? 58 : 40}
            ariaLabel={`${primary?.label ?? item.title}, ${item.chart.step === "week" ? "week by week" : "day by day"}, ${formatDay(item.chart.from)} to ${formatDay(item.chart.to)}`}
            onPointClick={open}
          />
        </div>
      ) : null}
      <Cited text={item.body} facts={facts} class="claim-body t-13 c-2" />
      <span id={`claim-${props.index}`} hidden>
        {claim}
      </span>
      {item.contraryExample ? (
        <div class="claim-contrary">
          <Icon name="compare" size={16} />
          <div>
            <p class="t-12 w-500">The strongest example against it, {formatDay(item.contraryExample.date)}</p>
            <Cited text={item.contraryExample.body} facts={facts} class="t-12 c-2" />
          </div>
        </div>
      ) : null}
      <footer class="claim-foot">
        {samples ? (
          <Chip icon="calendar" dot={false} tone={thin ? "watch" : undefined} tip={thin ? "Some of this period was not recorded" : "Distinct days or nights behind this number"}>
            {samples}
          </Chip>
        ) : null}
        <Confidence level={item.confidence} />
        <span class="claim-go">
          <Button size="sm" variant="ghost" iconRight="arrowRight" onClick={toTimeline} disabled={!metric}>
            Timeline
          </Button>
        </span>
      </footer>
      <Reactions target={{ week: props.week, item: props.reactionItem, origin: props.origin, title: item.title, metric, weekEnd: props.days.to }} current={props.reaction} subject={item.title} metricName={metric ? nameOf(metric) : undefined} />
    </article>
  );
}

// ───────────────────────────────────────────────────────────── column 2: held up

const held: Record<Briefing["heldUp"][number]["status"], { label: string; icon: IconName; tone?: Tone; tip: string }> = {
  supported: { label: "Supported", icon: "check", tone: "good", tip: "This week's data agrees with it" },
  replicated: { label: "Seen again", icon: "layers", tone: "good", tip: "The same pattern appeared in a fresh stretch of data" },
  weakened: { label: "Weakened", icon: "arrowDown", tone: "watch", tip: "This week's data points the other way" },
  retired: { label: "Retired", icon: "close", tip: "No longer supported, so it has been dropped" },
};

function HeldUp(props: { b: Briefing; facts: FactMap; weekEnd: IsoDate; reacted: Map<string, BriefingReaction> }) {
  const { b, facts } = props;
  if (b.heldUp.length === 0 && !b.planVsActual) {
    return (
      <EmptyState compact icon="history" title="Nothing to check against yet">
        Insights from earlier weeks appear here once there are some, with whether this week supported them.
      </EmptyState>
    );
  }
  return (
    <>
      {b.heldUp.length > 0 ? (
        <ul class="held surface-glass lit">
          {b.heldUp.map((h) => {
            const s = held[h.status];
            return (
              <li key={h.insightId}>
                <Chip tone={s.tone} icon={s.icon} dot={false} tip={s.tip}>
                  {s.label}
                </Chip>
                <Cited text={h.body} facts={facts} class="t-13 c-2" />
                <Reactions target={{ week: b.week, item: `heldUp:${h.insightId}`, weekEnd: props.weekEnd }} current={props.reacted.get(reactionKey(`heldUp:${h.insightId}`))} subject={stripCitations(h.body)} />
              </li>
            );
          })}
        </ul>
      ) : null}
      {b.planVsActual ? (
        <Panel eyebrow="Last week's plan" title="Plan against what happened" class="plan-actual">
          <Cited text={b.planVsActual.body} facts={facts} class="t-13 c-2" />
          <div>
            <Button size="sm" variant="ghost" icon="whatif" onClick={() => go("whatif")}>
              Open the plan
            </Button>
          </div>
        </Panel>
      ) : null}
    </>
  );
}

// ───────────────────────────────────────────────────────────── column 3: measure next

function MeasureNext(props: { b: Briefing; facts: FactMap }) {
  const { b } = props;
  const nameOf = useMetricName();
  if (b.measureNext.length === 0 && !b.experimentSuggestion) {
    return (
      <EmptyState compact icon="target" title="Nothing is blocked on more data">
        When one small input would answer an open question, it is suggested here.
      </EmptyState>
    );
  }
  return (
    <>
      {b.measureNext.map((m) => (
        <article class="next surface-glass lit" key={m.question}>
          <h3 class="t-15 w-600">{stripCitations(m.question)}</h3>
          <p class="next-step t-13">
            <Icon name="target" size={16} />
            <span>{stripCitations(m.smallestInput)}</span>
          </p>
          <Cited text={m.why} facts={props.facts} class="t-12 c-2" />
          <div>
            <Button size="sm" icon="log" onClick={() => go("log")}>
              Open Log
            </Button>
          </div>
        </article>
      ))}
      {b.experimentSuggestion ? (
        <article class="next next-experiment surface-glass lit">
          <p class="eyebrow">An experiment you could run</p>
          <h3 class="t-15 w-600">{b.experimentSuggestion.question}</h3>
          <ol class="next-arms">
            {b.experimentSuggestion.conditions.map((cnd, i) => (
              <li key={cnd}>
                <span class="next-arm mono">{String.fromCharCode(65 + i)}</span>
                <span class="t-13">{cnd}</span>
              </li>
            ))}
          </ol>
          <p class="t-12 c-2">
            Measured by {nameOf(b.experimentSuggestion.outcome).toLowerCase()}, over {b.experimentSuggestion.durationDays} days.
          </p>
          <div>
            <Button size="sm" icon="experiments" onClick={() => go("experiments")}>
              Design it
            </Button>
          </div>
        </article>
      ) : null}
    </>
  );
}

// ───────────────────────────────────────────────────────────── the screen

function Column(props: { title: string; count?: number; children: preact.ComponentChildren; class?: string }) {
  return (
    <section class={"week-col" + (props.class ? " " + props.class : "")}>
      <header class="week-col-head">
        <h2 class="eyebrow">{props.title}</h2>
        {props.count ? <span class="week-count t-11 num">{props.count}</span> : null}
      </header>
      {props.children}
    </section>
  );
}

function LoadingWeek() {
  return (
    <div class="week" aria-busy="true">
      <header class="week-hero">
        <Skeleton shape="text" width={180} label="Loading this week" />
        <Skeleton shape="block" height={96} width="min(760px, 100%)" />
      </header>
      <div class="week-cols">
        {[0, 1, 2].map((i) => (
          <section class="week-col" key={i}>
            <Skeleton shape="block" height={i === 0 ? 260 : 180} />
            <Skeleton shape="block" height={140} />
          </section>
        ))}
      </div>
    </div>
  );
}

export function Week() {
  const c = core.value;
  const w = week.value;
  const snapshot = viewSnapshot.value;
  const zone = displayZone.value;
  const vault = useResource<VaultInfo>(c ? "vault.info" : null, () => c!.vault.info());
  const hasData = !!vault.data?.head;
  const briefing = useResource<Briefing>(c && hasData && snapshot ? `briefing:${snapshot}:${w}` : null, () => c!.briefing.deterministic(w, snapshot));
  const receipts = useResource<ImportReceipt[]>(c && hasData ? `receipts:${snapshot}` : null, () => c!.ingest.receipts());
  const status = useResource<AiStatus>(c ? "ai.status" : null, () => c!.ai.status());
  const saved = useResource<Briefing | null>(c && hasData ? `briefing.saved:${w}` : null, () => c!.briefing.saved(w));
  // While another week loads, the previous briefing stays on screen, dimmed.
  const computed = briefing.data;
  const draft = fableDraft.value;
  const written = fableWritten.value;
  const choice = briefingChoice.value;
  // The briefing Claude just finished is used at once; the saved copy takes over when it has been read back.
  const pick = useMemo(() => (computed ? pickBriefing(computed, usable(written, computed) ? written : saved.data, choice, draft) : null), [computed, written, saved.data, choice, draft]);
  const b = pick?.shown;
  const facts = useFacts(b);
  const tone = useTones();
  const days = useMemo(() => {
    const r = weekRange(w, zone);
    return { from: isoDate(localDayOf(zone, r.start)), to: isoDate(localDayOf(zone, r.end - 1)) };
  }, [w, zone]);
  // Your reactions to this week's cards. While another week loads, the previous week's are not shown on its cards.
  const reactions = useResource<BriefingReaction[]>(c && hasData ? `reactions:${w}` : null, () => c!.briefing.reactions(w));
  const reacted = useMemo(() => latestByItem((reactions.data ?? []).filter((r) => r.week === b?.week)), [reactions.data, b?.week]);

  if (!c || (vault.loading && !vault.data)) return <LoadingWeek />;
  if (!hasData) {
    return (
      <div class="week week-empty">
        <EmptyState
          icon="import"
          title="No health data yet"
          action={
            <Button variant="primary" icon="import" onClick={openImport}>
              Import a Health export
            </Button>
          }
        >
          Export your data from the Health app on your iPhone, send the ZIP to this Mac, and import it. Your first week appears here.
        </EmptyState>
      </div>
    );
  }
  if (briefing.error) {
    // The core lists no week it can brief on at all (a first import of only a few days): the other screens still show everything.
    if (weeks.value.length === 0) {
      return (
        <div class="week week-empty">
          <EmptyState
            icon="week"
            title="No weekly briefing yet"
            action={
              <>
                <Button icon="timeline" onClick={() => go("timeline")}>
                  Open the Timeline
                </Button>
                <Button variant="ghost" iconRight="arrowRight" onClick={() => go("evidence")}>
                  See what was imported
                </Button>
              </>
            }
          >
            A weekly briefing needs one complete week with three weeks of data before it, and what has been imported so far does not have that. {briefing.error.message} Everything that was imported is on the Timeline and in Evidence.
          </EmptyState>
        </div>
      );
    }
    return (
      <div class="week week-empty">
        <EmptyState
          icon="warning"
          hatch={false}
          title="This week could not be put together"
          action={
            <Button icon="refresh" onClick={() => invalidateResources("briefing:")}>
              Try again
            </Button>
          }
        >
          {briefing.error.message} Your data is untouched.
        </EmptyState>
      </div>
    );
  }
  if (!b || !pick) return <LoadingWeek />;

  const latest = receipts.data?.find((r) => r.snapshot === snapshot) ?? receipts.data?.reduce<ImportReceipt | undefined>((a, r) => (!a || (r.exportDate ?? 0) > (a.exportDate ?? 0) ? r : a), undefined);
  const imported = vault.data?.snapshots.find((s) => s.id === snapshot);
  const author = authorWords(b, pick.from);
  const offer = claudeOffer({ claude: status.data?.claude, atHead: b.snapshot === vault.data?.head, pick, draft });
  return (
    <div class={"week" + (briefing.stale ? " is-stale" : "")} aria-busy={briefing.stale || pick.from === "writing"}>
      <header class="week-hero">
        <div class="week-kicker">
          <p class="eyebrow">{formatWeek(b.week, { dates: true })}</p>
          <Chip icon={author.claude ? "spark" : "shield"} dot={false} tone={author.claude ? "plan" : undefined} tip={author.tip}>
            {author.label}
          </Chip>
        </div>
        <h1 class="week-headline">{b.headline}</h1>
        <ClaudeBar b={b} pick={pick} offer={offer} draft={draft} />
        {b.coverageNote ? (
          <div class="week-coverage">
            <span class="week-coverage-hatch hatch" aria-hidden="true" />
            <p class="t-13 c-2">{b.coverageNote}</p>
            <Button size="sm" variant="ghost" iconRight="arrowRight" onClick={() => openEvidenceSection("coverage", "sleep.asleep")}>
              See coverage
            </Button>
          </div>
        ) : null}
      </header>

      {/* Today's routine of a running trial belongs to today, so it sits on the newest week and not on an older one being read. */}
      {b.week === weeks.value[weeks.value.length - 1] ? <TodayTrial /> : null}

      <div class="week-cols">
        <Column title="Changed enough to investigate" count={b.changed.length} class="week-col-changed">
          {b.changed.length === 0 ? (
            <EmptyState compact icon="check" hatch={false} title="Nothing moved beyond your usual range">
              Week-to-week wobble is normal. A change appears here only when it clears your own threshold.
            </EmptyState>
          ) : (
            pick.cards.map((card, i) => {
              const kept = reactionOf(card);
              return <ClaimCard key={`${card.from}:${card.item.title}`} item={card.item} facts={facts} tone={tone} index={i} days={days} week={b.week} reactionItem={kept.item} origin={kept.origin} reaction={reacted.get(reactionKey(kept.item, kept.origin))} />;
            })
          )}
        </Column>
        <Column title="Held up" count={b.heldUp.length}>
          <HeldUp b={b} facts={facts} weekEnd={days.to} reacted={reacted} />
        </Column>
        <Column title="Worth measuring next" count={b.measureNext.length + (b.experimentSuggestion ? 1 : 0)}>
          <MeasureNext b={b} facts={facts} />
        </Column>
      </div>

      <div class="week-below">
        {latest ? (
          <Panel
            eyebrow={imported ? `Latest import · ${formatInstant(imported.importedAt, zone)}` : "Latest import"}
            class="week-receipt"
            actions={
              <Button size="sm" variant="ghost" iconRight="arrowRight" onClick={() => openReceipt(latest.importId)}>
                Read the receipt
              </Button>
            }
          >
            <ReceiptSummary receipt={latest} />
          </Panel>
        ) : null}
        {b.questionsForYou.length > 0 ? (
          <Panel eyebrow="Only you can answer" title="Questions for you" class="week-questions">
            <ul>
              {b.questionsForYou.map((q) => (
                <li key={q}>
                  <Icon name="ask" size={16} />
                  <span class="t-13">{q}</span>
                </li>
              ))}
            </ul>
            <div>
              <Button size="sm" icon="log" onClick={() => go("log")}>
                Add a note in Log
              </Button>
            </div>
          </Panel>
        ) : null}
      </div>

      {b.removed.length > 0 ? (
        <details class="week-removed">
          <summary class="t-12 c-3">
            {b.removed.length === 1 ? "1 statement was removed" : `${b.removed.length} statements were removed`} because a number could not be verified
          </summary>
          <ul>
            {b.removed.map((r) => (
              <li key={r.text} class="t-12 c-2">
                <s>{r.text}</s> <span class="c-3">{r.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
