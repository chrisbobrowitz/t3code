import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  deriveWorkflowGroups,
  projectedSubagentsToRuntime,
  type RuntimeSubagent,
  type SubagentWorkflowGroup,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2GetNativeChildWorkResult,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ActivityIcon,
  ArrowLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  CpuIcon,
  LayersIcon,
  NetworkIcon,
  PanelRightOpenIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  AgentAvatar,
  SwarmArtifactsStrip,
  SwarmRichText,
  SwarmStatusDistributionBar,
  SwarmStepTimeline,
} from "./SwarmRichContent";
import {
  collectRecentSubagentActivity,
  extractMarkdownImages,
  formatCompactDuration,
  formatCompactTokenCount,
  sortRuntimeSubagents,
  SUBAGENT_STATE_META,
  summarizeRuntimeSubagents,
} from "./swarmPresentation.logic";

type MultiAgentView = "overview" | "agents";

interface SwarmSubagentsViewProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly visible: boolean;
  readonly cwd?: string | undefined;
  readonly subagents: readonly OrchestrationV2Subagent[];
  readonly onOpenSubagentThread?: ((childThreadId: ThreadId) => void) | undefined;
}

/**
 * Multi-provider subagent and workflow view rendered inside the Swarm right-panel surface
 * when a thread runs multiple delegated or provider-native subagents outside Antigravity `/swarm`.
 */
export function SwarmSubagentsView(props: SwarmSubagentsViewProps) {
  const gt = useGT();
  const messages = useMessages();
  const [activeView, setActiveView] = useState<MultiAgentView>("overview");
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);

  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const allRuntime = projectedSubagentsToRuntime(props.subagents);
  const workflowGroups = deriveWorkflowGroups(allRuntime, messages);
  const concreteAgents = sortRuntimeSubagents(
    allRuntime.filter((agent) => agent.kind !== "workflow"),
  );
  const rawById = new Map<string, OrchestrationV2Subagent>(
    props.subagents.map((subagent) => [subagent.id, subagent]),
  );

  const selectedAgent =
    selectedAgentId === null
      ? null
      : (concreteAgents.find((agent) => agent.id === selectedAgentId) ?? null);

  if (selectedAgent !== null) {
    const rawSubagent =
      rawById.get(selectedAgent.id) ??
      (selectedAgent.parentAgentId ? rawById.get(selectedAgent.parentAgentId) : undefined) ??
      null;
    return (
      <SubagentDetailView
        environmentId={props.environmentId}
        threadRef={threadRef}
        visible={props.visible}
        cwd={props.cwd}
        agent={selectedAgent}
        rawSubagent={rawSubagent}
        onBack={() => setSelectedAgentId(null)}
        onOpenSubagentThread={props.onOpenSubagentThread}
      />
    );
  }

  const counts = summarizeRuntimeSubagents(concreteAgents);
  const singleWorkflowTitle =
    workflowGroups.length === 1 ? workflowGroups[0]!.workflow.title.trim() : "";
  const title = singleWorkflowTitle || gt`Subagents`;
  const recentActivity = collectRecentSubagentActivity(concreteAgents);
  const artifacts = extractMarkdownImages(
    concreteAgents.flatMap((agent) =>
      agent.result ? [{ sourceId: agent.id, label: agent.title, text: agent.result }] : [],
    ),
  );

  const headerStatusBadge = counts.hasActiveWork
    ? { label: gt`Active`, variant: "success" as const }
    : counts.failed > 0
      ? { label: gt`Attention`, variant: "error" as const }
      : { label: gt`Settled`, variant: "secondary" as const };

  return (
    <div className="@container/swarm flex min-h-0 flex-1 flex-col" data-swarm-subagents-panel>
      <div className="flex shrink-0 flex-col gap-3 border-b border-border/60 bg-card/30 px-4 py-3">
        <div className="flex min-w-0 items-start justify-between gap-2.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <span
              aria-hidden
              className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-primary/25 bg-primary/10 text-primary"
            >
              <NetworkIcon className="size-3.5" />
            </span>
            <div className="flex min-w-0 flex-col gap-1">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <h2 className="min-w-0 truncate text-sm font-semibold text-foreground">{title}</h2>
                <Badge size="sm" variant={headerStatusBadge.variant}>
                  {headerStatusBadge.label}
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                {counts.running > 0 ? (
                  <MetricDot
                    dotClass={SUBAGENT_STATE_META.running.dotClass}
                    label={gt({
                      context: "subagent running count",
                    })`${plural({ count: counts.running }, { one: part`${{ count: counts.running }} running`, other: part`${{ count: counts.running }} running` })}`}
                  />
                ) : null}
                {counts.waiting > 0 ? (
                  <MetricDot
                    dotClass={SUBAGENT_STATE_META.waiting.dotClass}
                    label={gt({
                      context: "subagent waiting count",
                    })`${plural({ count: counts.waiting }, { one: part`${{ count: counts.waiting }} waiting`, other: part`${{ count: counts.waiting }} waiting` })}`}
                  />
                ) : null}
                {counts.completed > 0 ? (
                  <MetricDot
                    dotClass={SUBAGENT_STATE_META.completed.dotClass}
                    label={gt({
                      context: "subagent completed count",
                    })`${plural({ count: counts.completed }, { one: part`${{ count: counts.completed }} done`, other: part`${{ count: counts.completed }} done` })}`}
                  />
                ) : null}
                {counts.failed > 0 ? (
                  <Badge size="sm" variant="error">
                    <TriangleAlertIcon />
                    {gt({
                      context: "subagent failed count",
                    })`${plural({ count: counts.failed }, { one: part`${{ count: counts.failed }} failed`, other: part`${{ count: counts.failed }} failed` })}`}
                  </Badge>
                ) : null}
                {counts.totalTokens > 0 ? (
                  <span className="font-mono text-2xs">
                    {gt`${{ tokens: formatCompactTokenCount(counts.totalTokens) }} tokens`}
                  </span>
                ) : null}
                {counts.totalToolUses > 0 ? (
                  <span className="font-mono text-2xs">
                    {gt`${plural({ count: counts.totalToolUses }, { one: part`${{ count: counts.totalToolUses }} tool`, other: part`${{ count: counts.totalToolUses }} tools` })}`}
                  </span>
                ) : null}
              </div>
            </div>
          </div>
        </div>

        <SwarmStatusDistributionBar
          segments={[
            {
              key: "running",
              count: counts.running,
              barClass: "bg-success",
              ariaLabel: gt({
                context: "subagent running count",
              })`${plural({ count: counts.running }, { one: part`${{ count: counts.running }} running`, other: part`${{ count: counts.running }} running` })}`,
            },
            {
              key: "waiting",
              count: counts.waiting,
              barClass: "bg-info",
              ariaLabel: gt({
                context: "subagent waiting count",
              })`${plural({ count: counts.waiting }, { one: part`${{ count: counts.waiting }} waiting`, other: part`${{ count: counts.waiting }} waiting` })}`,
            },
            {
              key: "failed",
              count: counts.failed,
              barClass: "bg-destructive",
              ariaLabel: gt({
                context: "subagent failed count",
              })`${plural({ count: counts.failed }, { one: part`${{ count: counts.failed }} failed`, other: part`${{ count: counts.failed }} failed` })}`,
            },
            {
              key: "completed",
              count: counts.completed,
              barClass: "bg-primary/60",
              ariaLabel: gt({
                context: "subagent completed count",
              })`${plural({ count: counts.completed }, { one: part`${{ count: counts.completed }} done`, other: part`${{ count: counts.completed }} done` })}`,
            },
            {
              key: "stopped",
              count: counts.stopped,
              barClass: "bg-muted-foreground/35",
              ariaLabel: gt({
                context: "subagent stopped count",
              })`${plural({ count: counts.stopped }, { one: part`${{ count: counts.stopped }} stopped`, other: part`${{ count: counts.stopped }} stopped` })}`,
            },
          ]}
        />

        <div className="flex min-w-0 items-center justify-between gap-2">
          <ToggleGroup
            size="segmented"
            variant="segmented"
            value={[activeView]}
            onValueChange={(next) => {
              const selected = next[0];
              if (selected === "overview" || selected === "agents") {
                setActiveView(selected);
              }
            }}
          >
            <Toggle value="overview">
              <T context="swarm panel tab">Overview</T>
            </Toggle>
            <Toggle value="agents">
              <T context="swarm panel tab">
                Agents (<Var>{concreteAgents.length}</Var>)
              </T>
            </Toggle>
          </ToggleGroup>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div className="flex min-w-0 flex-col gap-4 p-4">
          {activeView === "overview" ? (
            <SubagentsOverviewSection
              workflowGroups={workflowGroups}
              agents={concreteAgents}
              rawById={rawById}
              recentActivity={recentActivity}
              artifacts={artifacts}
              threadRef={threadRef}
              environmentId={props.environmentId}
              cwd={props.cwd}
              onSelectAgent={setSelectedAgentId}
              onOpenAllAgents={() => setActiveView("agents")}
            />
          ) : (
            <SubagentsRosterSection
              agents={concreteAgents}
              rawById={rawById}
              onSelectAgent={setSelectedAgentId}
              onOpenSubagentThread={props.onOpenSubagentThread}
            />
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function MetricDot(props: { readonly dotClass: string; readonly label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", props.dotClass)} />
      <span>{props.label}</span>
    </span>
  );
}

function SubagentsOverviewSection(props: {
  readonly workflowGroups: readonly SubagentWorkflowGroup[];
  readonly agents: readonly RuntimeSubagent[];
  readonly rawById: ReadonlyMap<string, OrchestrationV2Subagent>;
  readonly recentActivity: ReturnType<typeof collectRecentSubagentActivity>;
  readonly artifacts: ReturnType<typeof extractMarkdownImages>;
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly cwd?: string | undefined;
  readonly onSelectAgent: (agentId: string) => void;
  readonly onOpenAllAgents: () => void;
}) {
  const messages = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const groupedAgentIds = new Set(
    props.workflowGroups.flatMap((group) => [
      ...group.phases.flatMap((phase) => phase.members.map((member) => member.id)),
      ...group.unphasedMembers.map((member) => member.id),
    ]),
  );
  const standaloneAgents = props.agents.filter((agent) => !groupedAgentIds.has(agent.id));

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {props.workflowGroups.length > 0 ? (
        <section className="flex flex-col gap-2.5">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <LayersIcon className="size-3.5 shrink-0" />
            <T>Workflows</T>
          </h3>
          {props.workflowGroups.map((group) => (
            <div
              key={group.workflow.id}
              className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border/60 bg-card/45 p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <h4 className="min-w-0 truncate text-sm font-semibold text-foreground">
                  {group.workflow.title}
                </h4>
                <Badge size="sm" variant={SUBAGENT_STATE_META[group.workflow.status].badgeVariant}>
                  {messages(SUBAGENT_STATE_META[group.workflow.status].label)}
                </Badge>
              </div>
              {group.phases.map((phase) => (
                <div
                  key={`${group.workflow.id}:${phase.index}`}
                  className="flex flex-col gap-1.5 rounded-md border border-border/50 bg-muted/25 p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-xs font-medium text-foreground">
                      {phase.title}
                    </span>
                    <Badge
                      size="sm"
                      variant={
                        phase.state === "running"
                          ? "success"
                          : phase.state === "done"
                            ? "secondary"
                            : "outline"
                      }
                    >
                      {`${phase.settledCount}/${phase.members.length}`}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {phase.members.map((member) => (
                      <SubagentCompactChip
                        key={member.id}
                        agent={member}
                        onSelect={props.onSelectAgent}
                      />
                    ))}
                  </div>
                </div>
              ))}
              {group.unphasedMembers.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {group.unphasedMembers.map((member) => (
                    <SubagentCompactChip
                      key={member.id}
                      agent={member}
                      onSelect={props.onSelectAgent}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </section>
      ) : null}

      {standaloneAgents.length > 0 ? (
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">
              <T>Active & recent agents</T>
            </h3>
            <InlineButton onClick={props.onOpenAllAgents}>
              <T>View all</T>
            </InlineButton>
          </div>
          <div className="grid grid-cols-1 gap-2 @sm/swarm:grid-cols-2">
            {standaloneAgents.map((agent) => {
              const meta = SUBAGENT_STATE_META[agent.status];
              const raw = props.rawById.get(agent.id);
              const stateLabel = messages(meta.label);
              const snippet = agent.error ?? agent.progress ?? agent.lastToolName ?? agent.result;
              return (
                <button
                  key={agent.id}
                  type="button"
                  aria-label={`${agent.title} (${stateLabel})`}
                  onClick={() => props.onSelectAgent(agent.id)}
                  className={cn(
                    "flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-lg border border-border/60 border-s-2 bg-card/50 p-2.5 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    meta.borderClass,
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <AgentAvatar name={agent.title} size="xs" statusDotClass={meta.dotClass} />
                    <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                      {agent.title}
                    </span>
                    <Badge size="sm" variant={meta.badgeVariant}>
                      {stateLabel}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                    {agent.model ? <span className="truncate font-mono">{agent.model}</span> : null}
                    {raw?.driver ? (
                      <Badge size="sm" variant="outline">
                        {raw.driver}
                      </Badge>
                    ) : null}
                  </div>
                  {snippet ? (
                    <p className="m-0 line-clamp-2 break-words text-2xs leading-relaxed text-muted-foreground">
                      {snippet}
                    </p>
                  ) : null}
                </button>
              );
            })}
          </div>
        </section>
      ) : null}

      <SwarmArtifactsStrip
        artifacts={props.artifacts}
        threadRef={props.threadRef}
        environmentId={props.environmentId}
        cwd={props.cwd}
      />

      {props.recentActivity.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <ActivityIcon className="size-3.5 shrink-0" />
            <T>Recent agent activity</T>
          </h3>
          <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
            {props.recentActivity.map((entry) => {
              const formattedTime =
                formatDayAwareTimestamp(
                  entry.at,
                  timestampFormat,
                  undefined,
                  undefined,
                  messages,
                ) || entry.at;
              return (
                <li
                  key={entry.id}
                  className="flex min-w-0 items-start gap-2 rounded-lg border border-border/50 bg-card/35 px-2.5 py-2"
                >
                  <AgentAvatar
                    name={entry.agentTitle}
                    size="xs"
                    statusDotClass={SUBAGENT_STATE_META[entry.status].dotClass}
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <InlineButton onClick={() => props.onSelectAgent(entry.agentId)}>
                        {entry.agentTitle}
                      </InlineButton>
                      <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                        {formattedTime}
                      </span>
                    </div>
                    <p className="m-0 line-clamp-2 break-words text-xs text-muted-foreground">
                      {entry.summary}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}
    </div>
  );
}

function SubagentCompactChip(props: {
  readonly agent: RuntimeSubagent;
  readonly onSelect: (agentId: string) => void;
}) {
  const messages = useMessages();
  const meta = SUBAGENT_STATE_META[props.agent.status];
  const stateLabel = messages(meta.label);
  return (
    <button
      type="button"
      onClick={() => props.onSelect(props.agent.id)}
      aria-label={`${props.agent.title} (${stateLabel})`}
      className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-border/70 bg-card px-2 py-1 text-left text-xs transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", meta.dotClass)} />
      <span className="truncate font-medium text-foreground">{props.agent.title}</span>
      {props.agent.model ? (
        <span className="truncate font-mono text-2xs text-muted-foreground">
          {props.agent.model}
        </span>
      ) : null}
    </button>
  );
}

function SubagentsRosterSection(props: {
  readonly agents: readonly RuntimeSubagent[];
  readonly rawById: ReadonlyMap<string, OrchestrationV2Subagent>;
  readonly onSelectAgent: (agentId: string) => void;
  readonly onOpenSubagentThread?: ((childThreadId: ThreadId) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const openThreadLabel = gt`Open thread tab`;

  return (
    <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
      {props.agents.map((agent) => {
        const meta = SUBAGENT_STATE_META[agent.status];
        const stateLabel = messages(meta.label);
        const raw =
          props.rawById.get(agent.id) ??
          (agent.parentAgentId ? props.rawById.get(agent.parentAgentId) : undefined);
        const childThreadId = (agent.childThreadId ??
          raw?.childThreadId ??
          null) as ThreadId | null;
        const previewText = agent.error ?? agent.progress ?? agent.result ?? raw?.prompt ?? null;

        return (
          <li
            key={agent.id}
            className={cn(
              "flex min-w-0 flex-col gap-2 rounded-lg border border-border/60 border-s-2 bg-card/45 p-3 transition-colors hover:bg-accent/35",
              meta.borderClass,
            )}
          >
            <div className="flex min-w-0 items-start gap-2">
              <button
                type="button"
                aria-label={`${agent.title} (${stateLabel})`}
                onClick={() => props.onSelectAgent(agent.id)}
                className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span className="flex w-full min-w-0 items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <AgentAvatar name={agent.title} size="sm" statusDotClass={meta.dotClass} />
                    <span className="min-w-0 truncate text-sm font-medium text-foreground">
                      {agent.title}
                    </span>
                    {agent.role && agent.role !== agent.title ? (
                      <Badge size="sm" variant="secondary">
                        {agent.role}
                      </Badge>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    <Badge size="sm" variant={meta.badgeVariant}>
                      {stateLabel}
                    </Badge>
                    <ChevronRightIcon className="size-3.5 text-muted-foreground" />
                  </span>
                </span>

                <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                  {raw?.driver ? (
                    <Badge size="sm" variant="outline">
                      {raw.driver}
                    </Badge>
                  ) : null}
                  {agent.model ? (
                    <span className="inline-flex items-center gap-1 font-mono text-2xs">
                      <CpuIcon className="size-3" />
                      {agent.model}
                    </span>
                  ) : null}
                  {agent.usage?.durationMs !== undefined ? (
                    <span className="inline-flex items-center gap-1 font-mono text-2xs">
                      <ClockIcon className="size-3" />
                      {formatCompactDuration(agent.usage.durationMs)}
                    </span>
                  ) : null}
                  {agent.usage?.totalTokens ? (
                    <span className="font-mono text-2xs">
                      {formatCompactTokenCount(agent.usage.totalTokens)}
                    </span>
                  ) : null}
                  {agent.usage?.toolUses ? (
                    <span className="inline-flex items-center gap-1 font-mono text-2xs">
                      <WrenchIcon className="size-3" />
                      {agent.usage.toolUses}
                    </span>
                  ) : null}
                </span>

                {previewText ? (
                  <span
                    className={cn(
                      "line-clamp-2 break-words text-xs leading-relaxed",
                      agent.error ? "text-destructive-foreground" : "text-muted-foreground",
                    )}
                  >
                    {previewText}
                  </span>
                ) : null}
              </button>

              {childThreadId !== null && props.onOpenSubagentThread ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={openThreadLabel}
                        onClick={() => props.onOpenSubagentThread?.(childThreadId)}
                      >
                        <PanelRightOpenIcon />
                      </Button>
                    }
                  />
                  <TooltipPopup>{openThreadLabel}</TooltipPopup>
                </Tooltip>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function keyedActivityEntries(
  entries: RuntimeSubagent["recentActivity"],
): ReadonlyArray<{ readonly key: string; readonly at: string; readonly summary: string }> {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const base = `${entry.at}:${entry.summary}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: `${base}#${count}`, at: entry.at, summary: entry.summary };
  });
}

function SubagentDetailView(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
  readonly cwd?: string | undefined;
  readonly agent: RuntimeSubagent;
  readonly rawSubagent: OrchestrationV2Subagent | null;
  readonly onBack: () => void;
  readonly onOpenSubagentThread?: ((childThreadId: ThreadId) => void) | undefined;
}) {
  const { agent, rawSubagent } = props;
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const meta = SUBAGENT_STATE_META[agent.status];
  const childThreadId = (agent.childThreadId ??
    rawSubagent?.childThreadId ??
    null) as ThreadId | null;
  const canReadNativeChildWork =
    props.visible &&
    rawSubagent?.origin === "provider_native" &&
    rawSubagent.driver === "antigravity" &&
    childThreadId !== null;
  const nativeChildWorkQuery = useEnvironmentQuery<
    OrchestrationV2GetNativeChildWorkResult,
    unknown
  >(
    canReadNativeChildWork
      ? orchestrationEnvironment.nativeChildWork({
          environmentId: props.environmentId,
          input: { threadId: childThreadId },
        })
      : null,
    messages,
  );
  const refreshLabel = gt`Refresh transcript`;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-swarm-subagent-detail>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-card/30 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Button size="xs" variant="ghost" onClick={props.onBack}>
            <ArrowLeftIcon />
            <T context="verb, returns to swarm view">Back</T>
          </Button>
          <AgentAvatar name={agent.title} size="xs" statusDotClass={meta.dotClass} />
          <span className="min-w-0 truncate text-sm font-medium text-foreground">
            {agent.title}
          </span>
          <Badge size="sm" variant={meta.badgeVariant}>
            {messages(meta.label)}
          </Badge>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {childThreadId !== null && props.onOpenSubagentThread ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => props.onOpenSubagentThread?.(childThreadId)}
            >
              <PanelRightOpenIcon />
              <T>Open thread</T>
            </Button>
          ) : null}
          {canReadNativeChildWork ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={refreshLabel}
                    disabled={nativeChildWorkQuery.isPending}
                    onClick={nativeChildWorkQuery.refresh}
                  >
                    <RefreshCwIcon />
                  </Button>
                }
              />
              <TooltipPopup>{refreshLabel}</TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/40 bg-muted/20 px-4 py-2 text-xs text-muted-foreground">
        {rawSubagent?.driver ? (
          <Badge size="sm" variant="outline">
            {rawSubagent.driver}
          </Badge>
        ) : null}
        {rawSubagent?.origin === "app_owned" ? (
          <Badge size="sm" variant="secondary">
            <T>Delegated</T>
          </Badge>
        ) : null}
        {agent.model ? <span className="font-mono text-2xs">{agent.model}</span> : null}
        {agent.effort ? (
          <Badge size="sm" variant="outline">
            {agent.effort}
          </Badge>
        ) : null}
        {agent.usage?.durationMs !== undefined ? (
          <span className="font-mono text-2xs">
            {formatCompactDuration(agent.usage.durationMs)}
          </span>
        ) : null}
        {agent.usage?.totalTokens ? (
          <span className="font-mono text-2xs">
            {gt`${{ tokens: formatCompactTokenCount(agent.usage.totalTokens) }} tokens`}
          </span>
        ) : null}
      </div>

      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div className="flex min-w-0 flex-col gap-4 p-4">
          {agent.error ? (
            <Alert variant="error">
              <TriangleAlertIcon />
              <AlertTitle>
                <T>Agent error</T>
              </AlertTitle>
              <AlertDescription>{agent.error}</AlertDescription>
            </Alert>
          ) : null}

          {agent.progress ? (
            <section className="flex flex-col gap-1 rounded-lg border border-info/30 bg-info/8 p-3">
              <h3 className="text-2xs font-medium text-info-foreground">
                <T>Current progress</T>
              </h3>
              <p className="m-0 whitespace-pre-wrap break-words text-xs text-foreground">
                {agent.progress}
              </p>
            </section>
          ) : null}

          {rawSubagent?.prompt ? (
            <section className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-card/45 p-3">
              <h3 className="text-xs font-medium text-muted-foreground">
                <T>Task prompt</T>
              </h3>
              <SwarmRichText
                text={rawSubagent.prompt}
                threadRef={props.threadRef}
                environmentId={props.environmentId}
                cwd={props.cwd}
              />
            </section>
          ) : null}

          {agent.result ? (
            <section className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-card/45 p-3">
              <h3 className="text-xs font-medium text-muted-foreground">
                <T>Output</T>
              </h3>
              <SwarmRichText
                text={agent.result}
                threadRef={props.threadRef}
                environmentId={props.environmentId}
                cwd={props.cwd}
              />
            </section>
          ) : null}

          {agent.recentActivity.length > 0 ? (
            <section className="flex flex-col gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">
                <T>Activity timeline</T>
              </h3>
              <ol className="m-0 flex list-none flex-col gap-2 border-s border-border/60 ps-3">
                {keyedActivityEntries(agent.recentActivity).map((entry) => {
                  const formattedTime =
                    formatDayAwareTimestamp(
                      entry.at,
                      timestampFormat,
                      undefined,
                      undefined,
                      messages,
                    ) || entry.at;
                  return (
                    <li key={entry.key} className="flex flex-col gap-0.5">
                      <span className="font-mono text-2xs text-muted-foreground">
                        {formattedTime}
                      </span>
                      <span className="break-words text-xs text-foreground/90">
                        {entry.summary}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </section>
          ) : null}

          {canReadNativeChildWork ? (
            <section className="flex flex-col gap-3">
              <h3 className="text-xs font-medium text-muted-foreground">
                <T>Transcript steps</T>
              </h3>
              {nativeChildWorkQuery.error !== null ? (
                <Alert variant="error">
                  <TriangleAlertIcon />
                  <AlertDescription>{nativeChildWorkQuery.error}</AlertDescription>
                </Alert>
              ) : nativeChildWorkQuery.data === null ? (
                <p className="text-xs text-muted-foreground">
                  <T>Loading transcript…</T>
                </p>
              ) : nativeChildWorkQuery.data.children.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No transcript yet.</T>
                </p>
              ) : (
                nativeChildWorkQuery.data.children.map((child) =>
                  child.steps && child.steps.length > 0 ? (
                    <SwarmStepTimeline
                      key={child.conversationId}
                      steps={child.steps}
                      threadRef={props.threadRef}
                      environmentId={props.environmentId}
                      cwd={props.cwd}
                    />
                  ) : null,
                )
              )}
            </section>
          ) : null}
        </div>
      </ScrollArea>
    </div>
  );
}
