import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  AntigravitySwarmMember,
  AntigravitySwarmMessage,
  AntigravitySwarmSnapshot,
  OrchestrationV2GetAntigravitySwarmResult,
  OrchestrationV2GetAntigravitySwarmWorkerTranscriptResult,
} from "@t3tools/contracts/antigravitySwarm";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  CpuIcon,
  GitBranchIcon,
  HashIcon,
  InfoIcon,
  LayersIcon,
  MessageSquareTextIcon,
  NetworkIcon,
  RefreshCwIcon,
  TargetIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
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
import { SwarmSubagentsView } from "./SwarmSubagentsView";
import {
  collectSwarmBoardAgents,
  collectSwarmBoardChannels,
  concreteRuntimeSubagents,
  extractMarkdownImages,
  filterSwarmMessages,
  groupSwarmPlanWorkstreams,
  isSwarmActive,
  latestBoardMessageByAgent,
  parseSwarmMessageTags,
  summarizeSwarmMembers,
  SWARM_MEMBER_STATE_META,
} from "./swarmPresentation.logic";

type SwarmView = "overview" | "board" | "workers";

const RECENT_BOARD_SUMMARY_LIMIT = 5;
const EMPTY_SUBAGENTS: readonly OrchestrationV2Subagent[] = [];

export interface SwarmPanelProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly visible: boolean;
  /** True when the thread runs Antigravity (enables native `/swarm` polling). Defaults to true. */
  readonly isAntigravityThread?: boolean | undefined;
  /** Workspace root used to resolve relative links and local screenshots in Markdown. */
  readonly cwd?: string | undefined;
  /** Thread subagents from the active projection, used for multi-subagent runs on any provider. */
  readonly subagents?: readonly OrchestrationV2Subagent[] | undefined;
  /** Opens a delegated child thread in its own right-panel tab. */
  readonly onOpenSubagentThread?: ((childThreadId: ThreadId) => void) | undefined;
}

export function SwarmPanel(props: SwarmPanelProps) {
  const gt = useGT();
  const messages = useMessages();
  const [activeView, setActiveView] = useState<SwarmView>("overview");
  const [selectedWorkerName, setSelectedWorkerName] = useState<string | null>(null);
  const [channelFilter, setChannelFilter] = useState<string | null>(null);
  const [agentFilter, setAgentFilter] = useState<string | null>(null);
  const [showControlMessages, setShowControlMessages] = useState(true);

  const isAntigravityThread = props.isAntigravityThread ?? true;
  const subagents = props.subagents ?? EMPTY_SUBAGENTS;
  const hasSubagents = concreteRuntimeSubagents(subagents).length > 0;
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);

  const queryTarget = {
    environmentId: props.environmentId,
    input: { threadId: props.threadId },
  };
  const baseQuery = useEnvironmentQuery<OrchestrationV2GetAntigravitySwarmResult, unknown>(
    props.visible && isAntigravityThread
      ? orchestrationEnvironment.antigravitySwarm(queryTarget)
      : null,
    messages,
  );
  const baseSwarm = baseQuery.data?.swarm ?? null;
  const baseSwarmActive = isSwarmActive(baseSwarm);

  // Live 2.5s polling mounts only while the tab is visible and the swarm is active.
  const liveQuery = useEnvironmentQuery<OrchestrationV2GetAntigravitySwarmResult, unknown>(
    props.visible && isAntigravityThread && baseSwarmActive
      ? orchestrationEnvironment.antigravitySwarmLive(queryTarget)
      : null,
    messages,
  );
  const liveSwarm = liveQuery.data?.swarm ?? null;
  const refreshBase = baseQuery.refresh;

  const previousVisibleRef = useRef(props.visible);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the cached base snapshot when the user switches back to the Swarm tab
  useEffect(() => {
    const becameVisible = props.visible && !previousVisibleRef.current;
    previousVisibleRef.current = props.visible;
    if (becameVisible && isAntigravityThread) {
      refreshBase();
    }
  }, [isAntigravityThread, props.visible, refreshBase]);

  const liveSettled =
    props.visible &&
    isAntigravityThread &&
    baseSwarmActive &&
    liveQuery.isSuccess &&
    !isSwarmActive(liveSwarm);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs the settled snapshot into the base query so the 2.5s poller unmounts immediately
  useEffect(() => {
    if (liveSettled) {
      refreshBase();
    }
  }, [liveSettled, refreshBase]);

  if (!isAntigravityThread) {
    if (hasSubagents) {
      return (
        <SwarmSubagentsView
          environmentId={props.environmentId}
          threadId={props.threadId}
          visible={props.visible}
          cwd={props.cwd}
          subagents={subagents}
          onOpenSubagentThread={props.onOpenSubagentThread}
        />
      );
    }
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <Empty size="compact">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <NetworkIcon />
            </EmptyMedia>
            <EmptyTitle>
              <T>No active agents</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>
                Multiple subagents or delegated tasks on this thread appear here while they work.
              </T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  const data = baseSwarmActive ? (liveQuery.data ?? baseQuery.data) : baseQuery.data;
  const swarm = data?.swarm ?? null;
  const error = baseSwarmActive ? (liveQuery.error ?? baseQuery.error) : baseQuery.error;
  const isPending = baseSwarmActive ? liveQuery.isPending : baseQuery.isPending;
  const refreshAll = () => {
    baseQuery.refresh();
    if (baseSwarmActive) {
      liveQuery.refresh();
    }
  };

  if (error !== null && swarm === null) {
    if (hasSubagents) {
      return (
        <SwarmSubagentsView
          environmentId={props.environmentId}
          threadId={props.threadId}
          visible={props.visible}
          cwd={props.cwd}
          subagents={subagents}
          onOpenSubagentThread={props.onOpenSubagentThread}
        />
      );
    }
    return (
      <div className="flex min-h-0 flex-1 flex-col p-4">
        <Alert variant="error">
          <TriangleAlertIcon />
          <AlertTitle>
            <T>Unable to load swarm</T>
          </AlertTitle>
          <AlertDescription>{error}</AlertDescription>
          <AlertAction>
            <Button size="xs" variant="outline" disabled={isPending} onClick={refreshAll}>
              <T>Retry</T>
            </Button>
          </AlertAction>
        </Alert>
      </div>
    );
  }

  if (data === null) {
    if (hasSubagents) {
      return (
        <SwarmSubagentsView
          environmentId={props.environmentId}
          threadId={props.threadId}
          visible={props.visible}
          cwd={props.cwd}
          subagents={subagents}
          onOpenSubagentThread={props.onOpenSubagentThread}
        />
      );
    }
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <p className="text-sm text-muted-foreground">
          <T>Loading swarm…</T>
        </p>
      </div>
    );
  }

  if (swarm === null) {
    if (hasSubagents) {
      return (
        <SwarmSubagentsView
          environmentId={props.environmentId}
          threadId={props.threadId}
          visible={props.visible}
          cwd={props.cwd}
          subagents={subagents}
          onOpenSubagentThread={props.onOpenSubagentThread}
        />
      );
    }
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <Empty size="compact">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <NetworkIcon />
            </EmptyMedia>
            <EmptyTitle>
              <T>No active swarm</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>
                Start a swarm on an Antigravity thread by sending{" "}
                <code className="font-mono text-xs text-foreground">
                  <Var>{"/swarm <task>"}</Var>
                </code>{" "}
                in the composer.
              </T>
            </EmptyDescription>
          </EmptyHeader>
          <Button size="xs" variant="outline" disabled={isPending} onClick={refreshAll}>
            <RefreshCwIcon />
            <T>Refresh</T>
          </Button>
        </Empty>
      </div>
    );
  }

  if (selectedWorkerName !== null) {
    const selectedMember =
      swarm.members.find((member) => member.name === selectedWorkerName) ?? null;
    return (
      <SwarmWorkerTranscriptView
        environmentId={props.environmentId}
        threadId={props.threadId}
        threadRef={threadRef}
        cwd={props.cwd}
        visible={props.visible}
        workerName={selectedWorkerName}
        member={selectedMember}
        onBack={() => setSelectedWorkerName(null)}
      />
    );
  }

  const counts = summarizeSwarmMembers(swarm.members);
  const title = swarm.title?.trim() || gt`Swarm`;
  const channels = collectSwarmBoardChannels(swarm);
  const agents = collectSwarmBoardAgents(swarm);
  const effectiveChannelFilter =
    channelFilter !== null && channels.some((channel) => channel.name === channelFilter)
      ? channelFilter
      : null;
  const effectiveAgentFilter =
    agentFilter !== null && agents.includes(agentFilter) ? agentFilter : null;
  const refreshLabel = gt`Refresh swarm`;
  const hasControlMessages = swarm.messages.some((message) => message.isControl);
  const latestPostByAgent = latestBoardMessageByAgent(swarm.messages);
  const headerStateBadge =
    counts.working > 0
      ? { label: gt`Active`, variant: "success" as const }
      : counts.error > 0
        ? { label: gt`Error`, variant: "error" as const }
        : counts.attention > 0
          ? { label: gt`Attention`, variant: "warning" as const }
          : counts.waiting > 0
            ? { label: gt`Waiting`, variant: "info" as const }
            : { label: gt`Idle`, variant: "secondary" as const };

  const handleSelectChannelFromMessage = (channel: string) => {
    setChannelFilter(channel);
    setActiveView("board");
  };

  return (
    <div className="@container/swarm flex min-h-0 flex-1 flex-col" data-swarm-panel>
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
                {swarm.backend === "spanner" ? (
                  <Badge size="sm" variant="info">
                    spanner
                  </Badge>
                ) : (
                  <Badge size="sm" variant={headerStateBadge.variant}>
                    {headerStateBadge.label}
                  </Badge>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                <StatusCountPill
                  dotClass={SWARM_MEMBER_STATE_META.working.dotClass}
                  label={gt({
                    context: "swarm active worker count",
                  })`${plural({ count: counts.working }, { one: part`${{ count: counts.working }} working`, other: part`${{ count: counts.working }} working` })}`}
                />
                <StatusCountPill
                  dotClass={SWARM_MEMBER_STATE_META.waiting.dotClass}
                  label={gt({
                    context: "swarm waiting worker count",
                  })`${plural({ count: counts.waiting }, { one: part`${{ count: counts.waiting }} waiting`, other: part`${{ count: counts.waiting }} waiting` })}`}
                />
                {counts.killed > 0 ? (
                  <StatusCountPill
                    dotClass={SWARM_MEMBER_STATE_META.killed.dotClass}
                    label={gt({
                      context: "swarm killed worker count",
                    })`${plural({ count: counts.killed }, { one: part`${{ count: counts.killed }} killed`, other: part`${{ count: counts.killed }} killed` })}`}
                  />
                ) : null}
                {counts.attention > 0 ? (
                  <Badge size="sm" variant={counts.error > 0 ? "error" : "warning"}>
                    <TriangleAlertIcon />
                    {gt({
                      context: "swarm error or quota warning count",
                    })`${plural({ count: counts.attention }, { one: part`${{ count: counts.attention }} warning`, other: part`${{ count: counts.attention }} warnings` })}`}
                  </Badge>
                ) : null}
                {channels.length > 1 ? (
                  <span className="inline-flex items-center gap-1 font-mono text-2xs">
                    <HashIcon className="size-3" />
                    {channels.length}
                  </span>
                ) : null}
              </div>
            </div>
          </div>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={refreshLabel}
                  disabled={isPending}
                  onClick={refreshAll}
                >
                  <RefreshCwIcon />
                </Button>
              }
            />
            <TooltipPopup>{refreshLabel}</TooltipPopup>
          </Tooltip>
        </div>

        <SwarmStatusDistributionBar
          segments={[
            {
              key: "working",
              count: counts.working,
              barClass: "bg-success",
              ariaLabel: gt({
                context: "swarm active worker count",
              })`${plural({ count: counts.working }, { one: part`${{ count: counts.working }} working`, other: part`${{ count: counts.working }} working` })}`,
            },
            {
              key: "waiting",
              count: counts.waiting,
              barClass: "bg-info",
              ariaLabel: gt({
                context: "swarm waiting worker count",
              })`${plural({ count: counts.waiting }, { one: part`${{ count: counts.waiting }} waiting`, other: part`${{ count: counts.waiting }} waiting` })}`,
            },
            {
              key: "error",
              count: counts.error,
              barClass: "bg-destructive",
              ariaLabel: gt({
                context: "swarm error worker count",
              })`${plural({ count: counts.error }, { one: part`${{ count: counts.error }} error`, other: part`${{ count: counts.error }} errors` })}`,
            },
            {
              key: "warning",
              count: counts.quota + counts.stuck,
              barClass: "bg-warning",
              ariaLabel: gt({
                context: "swarm error or quota warning count",
              })`${plural({ count: counts.quota + counts.stuck }, { one: part`${{ count: counts.quota + counts.stuck }} warning`, other: part`${{ count: counts.quota + counts.stuck }} warnings` })}`,
            },
            {
              key: "killed",
              count: counts.killed,
              barClass: "bg-muted-foreground/35",
              ariaLabel: gt({
                context: "swarm killed worker count",
              })`${plural({ count: counts.killed }, { one: part`${{ count: counts.killed }} killed`, other: part`${{ count: counts.killed }} killed` })}`,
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
              if (selected === "overview" || selected === "board" || selected === "workers") {
                setActiveView(selected);
              }
            }}
          >
            <Toggle value="overview">
              <T context="swarm panel tab">Overview</T>
            </Toggle>
            <Toggle value="board">
              <T context="swarm panel tab">
                Board (<Var>{swarm.totalMessages}</Var>)
              </T>
            </Toggle>
            <Toggle value="workers">
              <T context="swarm panel tab">
                Workers (<Var>{swarm.members.length}</Var>)
              </T>
            </Toggle>
          </ToggleGroup>
        </div>
      </div>

      {error !== null ? (
        <div className="shrink-0 px-4 pt-3">
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        </div>
      ) : null}

      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div className="flex min-w-0 flex-col gap-4 p-4">
          {swarm.backend === "spanner" ? (
            <Alert variant="info">
              <InfoIcon />
              <AlertTitle>
                <T>Remote swarm backend</T>
              </AlertTitle>
              <AlertDescription>
                <T>
                  This swarm uses the remote Spanner backend, so local board messages and worker
                  transcripts are not stored on disk here.
                </T>
              </AlertDescription>
            </Alert>
          ) : null}

          {activeView === "overview" ? (
            <SwarmOverviewSection
              swarm={swarm}
              threadRef={threadRef}
              environmentId={props.environmentId}
              cwd={props.cwd}
              latestPostByAgent={latestPostByAgent}
              onSelectWorker={setSelectedWorkerName}
              onSelectChannel={handleSelectChannelFromMessage}
              onOpenBoard={() => setActiveView("board")}
            />
          ) : activeView === "board" ? (
            <SwarmBoardSection
              swarm={swarm}
              threadRef={threadRef}
              environmentId={props.environmentId}
              cwd={props.cwd}
              channels={channels}
              agents={agents}
              channelFilter={effectiveChannelFilter}
              agentFilter={effectiveAgentFilter}
              hasControlMessages={hasControlMessages}
              showControlMessages={showControlMessages}
              onChannelFilterChange={setChannelFilter}
              onAgentFilterChange={setAgentFilter}
              onToggleControlMessages={() => setShowControlMessages((current) => !current)}
              onSelectWorker={setSelectedWorkerName}
            />
          ) : (
            <SwarmWorkersSection
              members={swarm.members}
              latestPostByAgent={latestPostByAgent}
              onSelectWorker={setSelectedWorkerName}
            />
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function StatusCountPill(props: { readonly dotClass: string; readonly label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", props.dotClass)} />
      <span>{props.label}</span>
    </span>
  );
}

function WorkerChip(props: {
  readonly member: AntigravitySwarmMember;
  readonly onSelect: (workerName: string) => void;
}) {
  const messages = useMessages();
  const meta = SWARM_MEMBER_STATE_META[props.member.state];
  const stateLabel = messages(meta.label);
  return (
    <button
      type="button"
      onClick={() => props.onSelect(props.member.name)}
      aria-label={`${props.member.name} (${stateLabel})`}
      className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-border/70 bg-card px-2 py-1 text-left text-xs transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <AgentAvatar name={props.member.name} size="xs" statusDotClass={meta.dotClass} />
      <span className="truncate font-medium text-foreground">{props.member.name}</span>
      {props.member.model ? (
        <span className="truncate font-mono text-2xs text-muted-foreground">
          {props.member.model}
        </span>
      ) : null}
    </button>
  );
}

function OverviewRosterCard(props: {
  readonly member: AntigravitySwarmMember;
  readonly latestPost: AntigravitySwarmMessage | undefined;
  readonly onSelect: (workerName: string) => void;
}) {
  const { member, latestPost, onSelect } = props;
  const messages = useMessages();
  const meta = SWARM_MEMBER_STATE_META[member.state];
  const stateLabel = messages(meta.label);
  return (
    <button
      type="button"
      aria-label={`${member.name} (${stateLabel})`}
      onClick={() => onSelect(member.name)}
      className={cn(
        "flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-lg border border-border/60 border-s-2 bg-card/50 p-2.5 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        meta.borderClass,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <AgentAvatar name={member.name} size="xs" statusDotClass={meta.dotClass} />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {member.name}
        </span>
        <Badge size="sm" variant={meta.badgeVariant}>
          {stateLabel}
        </Badge>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
        {member.model ? <span className="truncate font-mono">{member.model}</span> : null}
        {member.unreadCount > 0 ? (
          <Badge size="sm" variant="info">
            <T>
              <Var>{member.unreadCount}</Var> unread
            </T>
          </Badge>
        ) : null}
      </div>
      {member.statusDetail ? (
        <p className="m-0 line-clamp-2 break-words text-2xs text-warning-foreground">
          {member.statusDetail}
        </p>
      ) : latestPost ? (
        <p className="m-0 line-clamp-2 break-words text-2xs text-muted-foreground">
          {latestPost.text}
        </p>
      ) : null}
    </button>
  );
}

function SwarmOverviewSection(props: {
  readonly swarm: AntigravitySwarmSnapshot;
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly cwd?: string | undefined;
  readonly latestPostByAgent: ReadonlyMap<string, AntigravitySwarmMessage>;
  readonly onSelectWorker: (workerName: string) => void;
  readonly onSelectChannel: (channel: string) => void;
  readonly onOpenBoard: () => void;
}) {
  const {
    swarm,
    threadRef,
    environmentId,
    cwd,
    latestPostByAgent,
    onSelectWorker,
    onSelectChannel,
    onOpenBoard,
  } = props;
  const gt = useGT();
  const messages = useMessages();
  const { workstreams, ungroupedMembers } = groupSwarmPlanWorkstreams(swarm.plan, swarm.members);
  const memberNames = new Set(swarm.members.map((member) => member.name));
  const recentMessages = swarm.messages.slice(-RECENT_BOARD_SUMMARY_LIMIT).toReversed();
  const artifacts = extractMarkdownImages(
    swarm.messages
      .slice(-40)
      .toReversed()
      .map((entry) => ({
        sourceId: `seq:${entry.seq}`,
        label: `@${entry.agent} #${entry.seq}`,
        text: entry.text,
      })),
  );

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {swarm.plan !== null && (swarm.plan.goalTitle || swarm.plan.goalLine) ? (
        <section className="flex flex-col gap-1.5 rounded-lg border border-border/60 border-s-2 border-s-primary bg-card/60 p-3.5">
          <div className="flex items-center gap-1.5 text-2xs font-medium uppercase tracking-wide text-primary">
            <TargetIcon className="size-3 shrink-0" />
            <T>Goal</T>
          </div>
          {swarm.plan.goalTitle ? (
            <h3 className="text-sm font-semibold text-foreground">{swarm.plan.goalTitle}</h3>
          ) : null}
          {swarm.plan.goalLine ? (
            <p className="m-0 text-xs leading-relaxed text-muted-foreground">
              {swarm.plan.goalLine}
            </p>
          ) : null}
        </section>
      ) : null}

      {swarm.plan !== null && workstreams.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <LayersIcon className="size-3.5 shrink-0" />
            <T>Workstreams</T>
          </h3>
          <div className="flex flex-col gap-2.5">
            {workstreams.map((workstream) => {
              const workingCount = workstream.tasks.filter(
                (task) => task.member?.state === "working",
              ).length;
              const attentionCount = workstream.tasks.filter(
                (task) =>
                  task.member?.state === "error" ||
                  task.member?.state === "quota" ||
                  task.member?.state === "stuck",
              ).length;
              return (
                <div
                  key={workstream.key}
                  className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border/60 bg-card/45 p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <h4 className="text-sm font-semibold text-foreground">{workstream.title}</h4>
                      {workstream.goal ? (
                        <p className="m-0 text-xs text-muted-foreground">{workstream.goal}</p>
                      ) : null}
                    </div>
                    <Badge
                      size="sm"
                      variant={
                        attentionCount > 0 ? "warning" : workingCount > 0 ? "success" : "secondary"
                      }
                    >
                      {workingCount > 0
                        ? gt`${{ working: workingCount }}/${{ total: workstream.tasks.length }} working`
                        : gt`${plural({ count: workstream.tasks.length }, { one: part`${{ count: workstream.tasks.length }} task`, other: part`${{ count: workstream.tasks.length }} tasks` })}`}
                    </Badge>
                  </div>
                  <ul className="m-0 flex list-none flex-col gap-2 p-0">
                    {workstream.tasks.map((task) => {
                      const memberMeta = task.member
                        ? SWARM_MEMBER_STATE_META[task.member.state]
                        : null;
                      return (
                        <li
                          key={task.name}
                          className={cn(
                            "flex min-w-0 flex-col gap-1.5 rounded-md border border-border/50 bg-muted/25 p-2.5",
                            memberMeta && `border-s-2 ${memberMeta.borderClass}`,
                          )}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            {task.member ? (
                              <WorkerChip member={task.member} onSelect={onSelectWorker} />
                            ) : (
                              <span className="font-mono text-xs font-medium text-foreground">
                                {task.name}
                              </span>
                            )}
                            {memberMeta ? (
                              <Badge size="sm" variant={memberMeta.badgeVariant}>
                                {messages(memberMeta.label)}
                              </Badge>
                            ) : null}
                          </div>
                          {task.description ? (
                            <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                              {task.description}
                            </p>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {swarm.plan !== null ? (
        ungroupedMembers.length > 0 ? (
          <section className="flex flex-col gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">
              <T>Other members</T>
            </h3>
            <div className="grid grid-cols-1 gap-2 @sm/swarm:grid-cols-2">
              {ungroupedMembers.map((member) => (
                <OverviewRosterCard
                  key={member.name}
                  member={member}
                  latestPost={latestPostByAgent.get(member.name)}
                  onSelect={onSelectWorker}
                />
              ))}
            </div>
          </section>
        ) : null
      ) : (
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">
            <T>Roster</T>
          </h3>
          {swarm.members.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No workers have joined this swarm yet.</T>
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 @sm/swarm:grid-cols-2">
              {swarm.members.map((member) => (
                <OverviewRosterCard
                  key={member.name}
                  member={member}
                  latestPost={latestPostByAgent.get(member.name)}
                  onSelect={onSelectWorker}
                />
              ))}
            </div>
          )}
        </section>
      )}

      <SwarmArtifactsStrip
        artifacts={artifacts}
        threadRef={threadRef}
        environmentId={environmentId}
        cwd={cwd}
      />

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <MessageSquareTextIcon className="size-3.5 shrink-0" />
            <T>Recent board activity</T>
          </h3>
          {swarm.totalMessages > 0 ? (
            <InlineButton onClick={onOpenBoard}>
              <T>View all</T>
            </InlineButton>
          ) : null}
        </div>
        {recentMessages.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No messages on the board yet.</T>
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {recentMessages.map((entry) => (
              <SwarmBoardMessageCard
                key={entry.seq}
                seq={entry.seq}
                agent={entry.agent}
                text={entry.text}
                time={entry.time}
                kind={entry.kind}
                channel={entry.channel}
                isControl={entry.isControl}
                memberNames={memberNames}
                threadRef={threadRef}
                environmentId={environmentId}
                cwd={cwd}
                onSelectWorker={onSelectWorker}
                onSelectChannel={onSelectChannel}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function SwarmBoardSection(props: {
  readonly swarm: AntigravitySwarmSnapshot;
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly cwd?: string | undefined;
  readonly channels: ReturnType<typeof collectSwarmBoardChannels>;
  readonly agents: readonly string[];
  readonly channelFilter: string | null;
  readonly agentFilter: string | null;
  readonly hasControlMessages: boolean;
  readonly showControlMessages: boolean;
  readonly onChannelFilterChange: (channel: string | null) => void;
  readonly onAgentFilterChange: (agent: string | null) => void;
  readonly onToggleControlMessages: () => void;
  readonly onSelectWorker: (workerName: string) => void;
}) {
  const {
    swarm,
    threadRef,
    environmentId,
    cwd,
    channels,
    agents,
    channelFilter,
    agentFilter,
    hasControlMessages,
    showControlMessages,
    onChannelFilterChange,
    onAgentFilterChange,
    onToggleControlMessages,
    onSelectWorker,
  } = props;
  const filteredMessages = filterSwarmMessages(swarm.messages, {
    channel: channelFilter,
    agent: agentFilter,
    includeControl: showControlMessages,
  });
  const memberNames = new Set(swarm.members.map((member) => member.name));
  const hasFilters = channelFilter !== null || agentFilter !== null || !showControlMessages;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {channels.length > 1 || agents.length > 1 || hasControlMessages ? (
        <div className="flex flex-col gap-2 rounded-lg border border-border/50 bg-muted/20 p-2.5">
          {channels.length > 1 ? (
            <div className="flex flex-wrap items-center gap-1">
              <Button
                size="xs"
                variant={channelFilter === null ? "secondary" : "ghost-muted"}
                aria-pressed={channelFilter === null}
                onClick={() => onChannelFilterChange(null)}
              >
                <T context="swarm board channel filter">All channels</T>
              </Button>
              {channels.map((channel) => (
                <Button
                  key={channel.name}
                  size="xs"
                  variant={channelFilter === channel.name ? "secondary" : "ghost-muted"}
                  aria-pressed={channelFilter === channel.name}
                  onClick={() =>
                    onChannelFilterChange(channelFilter === channel.name ? null : channel.name)
                  }
                >
                  {`#${channel.name}`}
                  {channel.messageCount > 0 ? ` (${channel.messageCount})` : ""}
                </Button>
              ))}
            </div>
          ) : null}

          {agents.length > 1 || hasControlMessages ? (
            <div className="flex flex-wrap items-center gap-1">
              {agents.length > 1 ? (
                <>
                  <Button
                    size="xs"
                    variant={agentFilter === null ? "secondary" : "ghost-muted"}
                    aria-pressed={agentFilter === null}
                    onClick={() => onAgentFilterChange(null)}
                  >
                    <T context="swarm board agent filter">All agents</T>
                  </Button>
                  {agents.map((agent) => (
                    <Button
                      key={agent}
                      size="xs"
                      variant={agentFilter === agent ? "secondary" : "ghost-muted"}
                      aria-pressed={agentFilter === agent}
                      onClick={() => onAgentFilterChange(agentFilter === agent ? null : agent)}
                    >
                      {`@${agent}`}
                    </Button>
                  ))}
                </>
              ) : null}
              {hasControlMessages ? (
                <Button
                  size="xs"
                  variant={showControlMessages ? "ghost-muted" : "secondary"}
                  aria-pressed={!showControlMessages}
                  onClick={onToggleControlMessages}
                >
                  {showControlMessages ? (
                    <T context="swarm board filter">Hide control</T>
                  ) : (
                    <T context="swarm board filter">Control hidden</T>
                  )}
                </Button>
              ) : null}
              {hasFilters ? (
                <InlineButton
                  onClick={() => {
                    onChannelFilterChange(null);
                    onAgentFilterChange(null);
                    if (!showControlMessages) onToggleControlMessages();
                  }}
                >
                  <T>Clear filters</T>
                </InlineButton>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {swarm.messagesTruncated ? (
        <Alert variant="default">
          <InfoIcon />
          <AlertDescription>
            <T>
              Showing the latest <Var>{swarm.messages.length}</Var> of{" "}
              <Var>{swarm.totalMessages}</Var> board messages.
            </T>
          </AlertDescription>
        </Alert>
      ) : null}

      {filteredMessages.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {swarm.messages.length === 0 ? (
            <T>No messages on the board yet.</T>
          ) : (
            <T>No board messages match the active filters.</T>
          )}
        </p>
      ) : (
        <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
          {filteredMessages.map((entry) => (
            <li key={entry.seq}>
              <SwarmBoardMessageCard
                seq={entry.seq}
                agent={entry.agent}
                text={entry.text}
                time={entry.time}
                kind={entry.kind}
                channel={entry.channel}
                isControl={entry.isControl}
                memberNames={memberNames}
                threadRef={threadRef}
                environmentId={environmentId}
                cwd={cwd}
                onSelectWorker={onSelectWorker}
                onSelectChannel={onChannelFilterChange}
              />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function SwarmBoardMessageCard(props: {
  readonly seq: number;
  readonly agent: string;
  readonly text: string;
  readonly time: string;
  readonly kind: string | null;
  readonly channel: string;
  readonly isControl: boolean;
  readonly memberNames: ReadonlySet<string>;
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly cwd?: string | undefined;
  readonly onSelectWorker: (workerName: string) => void;
  readonly onSelectChannel: (channel: string) => void;
}) {
  const {
    seq,
    agent,
    text,
    time,
    kind,
    channel,
    isControl,
    memberNames,
    threadRef,
    environmentId,
    cwd,
    onSelectWorker,
    onSelectChannel,
  } = props;
  const messages = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const tags = parseSwarmMessageTags({ text, kind, isControl });
  const canOpenWorker = memberNames.has(agent);
  const formattedTime =
    formatDayAwareTimestamp(time, timestampFormat, undefined, undefined, messages) || time;
  const accentBorderClass = tags.isStall
    ? "border-s-warning"
    : tags.isDone
      ? "border-s-success"
      : tags.isBrief
        ? "border-s-info"
        : isControl
          ? "border-s-border/80 bg-muted/20"
          : "border-s-border";

  return (
    <article
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-lg border border-border/60 border-s-2 bg-card/45 p-3",
        accentBorderClass,
      )}
    >
      <header className="flex flex-wrap items-center gap-1.5 text-xs">
        <AgentAvatar name={agent} size="xs" />
        {canOpenWorker ? (
          <InlineButton onClick={() => onSelectWorker(agent)}>{`@${agent}`}</InlineButton>
        ) : (
          <span className="font-medium text-foreground">{`@${agent}`}</span>
        )}
        {channel !== "main" ? (
          <Badge size="sm" variant="outline">
            {`#${channel}`}
          </Badge>
        ) : null}
        {tags.isBrief ? (
          <Badge size="sm" variant="info">
            <T context="swarm board message kind">brief</T>
          </Badge>
        ) : null}
        {tags.isDone ? (
          <Badge size="sm" variant="success">
            <T context="swarm board message tag">done</T>
          </Badge>
        ) : null}
        {tags.isStall ? (
          <Badge size="sm" variant="warning">
            <T context="swarm board message tag">stall</T>
          </Badge>
        ) : null}
        {isControl ? (
          <Badge size="sm" variant="secondary">
            <T context="swarm board message kind">control</T>
          </Badge>
        ) : null}
        <span className="ms-auto flex shrink-0 items-center gap-1.5 font-mono text-2xs text-muted-foreground">
          <span>{`#${seq}`}</span>
          <span>{formattedTime}</span>
        </span>
      </header>
      <SwarmRichText
        text={text}
        threadRef={threadRef}
        environmentId={environmentId}
        cwd={cwd}
        memberNames={memberNames}
        onSelectMember={onSelectWorker}
        onSelectChannel={onSelectChannel}
      />
    </article>
  );
}

function SwarmWorkersSection(props: {
  readonly members: readonly AntigravitySwarmMember[];
  readonly latestPostByAgent: ReadonlyMap<string, AntigravitySwarmMessage>;
  readonly onSelectWorker: (workerName: string) => void;
}) {
  const { members, latestPostByAgent, onSelectWorker } = props;
  const messages = useMessages();

  if (members.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>No workers have joined this swarm yet.</T>
      </p>
    );
  }

  return (
    <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
      {members.map((member) => {
        const meta = SWARM_MEMBER_STATE_META[member.state];
        const stateLabel = messages(meta.label);
        const showRole = member.role.trim().length > 0 && member.role !== member.name;
        const latestPost = latestPostByAgent.get(member.name);
        return (
          <li key={member.name}>
            <button
              type="button"
              aria-label={`${member.name} (${stateLabel})`}
              onClick={() => onSelectWorker(member.name)}
              className={cn(
                "flex w-full min-w-0 cursor-pointer flex-col gap-2 rounded-lg border border-border/60 border-s-2 bg-card/45 p-3 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                meta.borderClass,
              )}
            >
              <span className="flex w-full min-w-0 items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <AgentAvatar name={member.name} size="sm" statusDotClass={meta.dotClass} />
                  <span className="truncate text-sm font-medium text-foreground">
                    {member.name}
                  </span>
                  {showRole ? (
                    <Badge size="sm" variant="secondary">
                      {member.role}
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
                {member.model ? (
                  <span className="inline-flex items-center gap-1 font-mono text-2xs">
                    <CpuIcon className="size-3" />
                    {member.model}
                  </span>
                ) : null}
                {member.workspaceMode ? (
                  <Badge size="sm" variant="outline">
                    <GitBranchIcon />
                    {member.workspaceMode}
                  </Badge>
                ) : null}
                {member.channels
                  .filter((channel) => channel !== "main")
                  .slice(0, 3)
                  .map((channel) => (
                    <Badge key={channel} size="sm" variant="outline">
                      {`#${channel}`}
                    </Badge>
                  ))}
                {member.unreadCount > 0 ? (
                  <Badge size="sm" variant="info">
                    <T>
                      <Var>{member.unreadCount}</Var> unread
                    </T>
                  </Badge>
                ) : null}
                {member.lastPostSeq !== null ? (
                  <span className="font-mono text-2xs">
                    <T>
                      Last post <Var>{`#${member.lastPostSeq}`}</Var>
                    </T>
                  </span>
                ) : null}
              </span>

              {member.statusDetail ? (
                <span className="block rounded-md border border-warning/30 bg-warning/10 px-2 py-1 break-words text-xs text-warning-foreground">
                  {member.statusDetail}
                </span>
              ) : latestPost ? (
                <span className="line-clamp-2 break-words text-xs leading-relaxed text-muted-foreground">
                  {latestPost.text}
                </span>
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function SwarmWorkerTranscriptView(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadRef: ScopedThreadRef;
  readonly cwd?: string | undefined;
  readonly visible: boolean;
  readonly workerName: string;
  readonly member: AntigravitySwarmMember | null;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const shouldPoll = props.visible && props.member?.state === "working";
  const target = {
    environmentId: props.environmentId,
    input: { threadId: props.threadId, workerName: props.workerName },
  };
  const query = useEnvironmentQuery<
    OrchestrationV2GetAntigravitySwarmWorkerTranscriptResult,
    unknown
  >(
    props.visible
      ? shouldPoll
        ? orchestrationEnvironment.antigravitySwarmWorkerTranscriptLive(target)
        : orchestrationEnvironment.antigravitySwarmWorkerTranscript(target)
      : null,
    messages,
  );
  const transcript = query.data;
  const resolvedState = transcript?.state ?? props.member?.state ?? null;
  const resolvedModel = transcript?.model ?? props.member?.model ?? null;
  const stateMeta = resolvedState ? SWARM_MEMBER_STATE_META[resolvedState] : null;
  const refreshLabel = gt`Refresh transcript`;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-swarm-worker-transcript>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-card/30 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Button size="xs" variant="ghost" onClick={props.onBack}>
            <ArrowLeftIcon />
            <T context="verb, returns to swarm view">Back</T>
          </Button>
          <div className="flex min-w-0 items-center gap-1.5">
            <AgentAvatar name={props.workerName} size="xs" statusDotClass={stateMeta?.dotClass} />
            <span className="truncate text-sm font-medium text-foreground">{props.workerName}</span>
            {stateMeta ? (
              <Badge size="sm" variant={stateMeta.badgeVariant}>
                {messages(stateMeta.label)}
              </Badge>
            ) : null}
          </div>
        </div>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={refreshLabel}
                disabled={query.isPending}
                onClick={query.refresh}
              >
                <RefreshCwIcon />
              </Button>
            }
          />
          <TooltipPopup>{refreshLabel}</TooltipPopup>
        </Tooltip>
      </div>

      {resolvedModel ||
      props.member?.workspaceMode ||
      props.member?.role ||
      props.member?.statusDetail ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/40 bg-muted/20 px-4 py-2 text-xs text-muted-foreground">
          {props.member?.role && props.member.role !== props.workerName ? (
            <Badge size="sm" variant="secondary">
              {props.member.role}
            </Badge>
          ) : null}
          {resolvedModel ? (
            <span className="inline-flex items-center gap-1 font-mono text-2xs">
              <CpuIcon className="size-3" />
              {resolvedModel}
            </span>
          ) : null}
          {props.member?.workspaceMode ? (
            <Badge size="sm" variant="outline">
              <GitBranchIcon />
              {props.member.workspaceMode}
            </Badge>
          ) : null}
          {props.member?.channels.map((channel) => (
            <Badge key={channel} size="sm" variant="outline">
              {`#${channel}`}
            </Badge>
          ))}
          {props.member?.statusDetail ? (
            <span className="w-full break-words text-xs text-warning-foreground">
              {props.member.statusDetail}
            </span>
          ) : null}
        </div>
      ) : null}

      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div className="flex min-w-0 flex-col gap-3 p-4">
          {query.error !== null ? (
            <Alert variant="error">
              <TriangleAlertIcon />
              <AlertDescription>{query.error}</AlertDescription>
            </Alert>
          ) : transcript === null ? (
            <p className="text-xs text-muted-foreground">
              <T>Loading transcript…</T>
            </p>
          ) : (
            <>
              {transcript.truncated ? (
                <p className="text-xs text-muted-foreground">
                  <T>Earlier steps are not shown.</T>
                </p>
              ) : null}
              {transcript.steps === null || transcript.steps.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No transcript yet.</T>
                </p>
              ) : (
                <SwarmStepTimeline
                  steps={transcript.steps}
                  threadRef={props.threadRef}
                  environmentId={props.environmentId}
                  cwd={props.cwd}
                />
              )}
            </>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
