import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  projectedSubagentsToRuntime,
  type RuntimeSubagent,
  type RuntimeSubagentStatus,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type {
  AntigravitySwarmMember,
  AntigravitySwarmMemberState,
  AntigravitySwarmMessage,
  AntigravitySwarmPlan,
  AntigravitySwarmSnapshot,
} from "@t3tools/contracts/antigravitySwarm";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { mSource, msg, part, plural, type Msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

export type SwarmBadgeVariant = "success" | "info" | "secondary" | "error" | "warning";

export interface SwarmMemberStateMeta {
  readonly label: string | Msg;
  readonly dotClass: string;
  readonly borderClass: string;
  readonly badgeVariant: SwarmBadgeVariant;
}

export const SWARM_MEMBER_STATE_META: Readonly<
  Record<AntigravitySwarmMemberState, SwarmMemberStateMeta>
> = {
  working: {
    label: msg({ context: "swarm worker status" })`Working`,
    dotClass: "bg-success",
    borderClass: "border-s-success",
    badgeVariant: "success",
  },
  waiting: {
    label: msg({ context: "swarm worker status" })`Waiting`,
    dotClass: "bg-info",
    borderClass: "border-s-info",
    badgeVariant: "info",
  },
  killed: {
    label: msg({ context: "swarm worker status" })`Killed`,
    dotClass: "bg-muted-foreground/40",
    borderClass: "border-s-border",
    badgeVariant: "secondary",
  },
  error: {
    label: msg({ context: "swarm worker status" })`Error`,
    dotClass: "bg-destructive",
    borderClass: "border-s-destructive",
    badgeVariant: "error",
  },
  quota: {
    label: msg({ context: "swarm worker status" })`Quota`,
    dotClass: "bg-warning",
    borderClass: "border-s-warning",
    badgeVariant: "warning",
  },
  stuck: {
    label: msg({ context: "swarm worker status" })`Stuck`,
    dotClass: "bg-warning",
    borderClass: "border-s-warning",
    badgeVariant: "warning",
  },
};

export const SUBAGENT_STATE_META: Readonly<Record<RuntimeSubagentStatus, SwarmMemberStateMeta>> = {
  running: {
    label: msg({ context: "subagent status" })`Running`,
    dotClass: "bg-success",
    borderClass: "border-s-success",
    badgeVariant: "success",
  },
  pending: {
    label: msg({ context: "subagent status" })`Starting`,
    dotClass: "bg-info",
    borderClass: "border-s-info",
    badgeVariant: "info",
  },
  waiting: {
    label: msg({ context: "subagent status" })`Waiting`,
    dotClass: "bg-info",
    borderClass: "border-s-info",
    badgeVariant: "info",
  },
  idle: {
    label: msg({ context: "subagent status" })`Idle`,
    dotClass: "bg-muted-foreground/50",
    borderClass: "border-s-border",
    badgeVariant: "secondary",
  },
  completed: {
    label: msg({ context: "subagent status" })`Completed`,
    dotClass: "bg-success/70",
    borderClass: "border-s-success/60",
    badgeVariant: "secondary",
  },
  failed: {
    label: msg({ context: "subagent status" })`Failed`,
    dotClass: "bg-destructive",
    borderClass: "border-s-destructive",
    badgeVariant: "error",
  },
  cancelled: {
    label: msg({ context: "subagent status" })`Cancelled`,
    dotClass: "bg-muted-foreground/40",
    borderClass: "border-s-border",
    badgeVariant: "secondary",
  },
  interrupted: {
    label: msg({ context: "subagent status" })`Interrupted`,
    dotClass: "bg-warning",
    borderClass: "border-s-warning",
    badgeVariant: "warning",
  },
};

export interface SwarmMemberCounts {
  readonly total: number;
  readonly working: number;
  readonly waiting: number;
  readonly killed: number;
  readonly error: number;
  readonly quota: number;
  readonly stuck: number;
  readonly attention: number;
  readonly hasActiveWork: boolean;
}

export function summarizeSwarmMembers(
  members: readonly AntigravitySwarmMember[],
): SwarmMemberCounts {
  let working = 0;
  let waiting = 0;
  let killed = 0;
  let error = 0;
  let quota = 0;
  let stuck = 0;

  for (const member of members) {
    switch (member.state) {
      case "working":
        working += 1;
        break;
      case "waiting":
        waiting += 1;
        break;
      case "killed":
        killed += 1;
        break;
      case "error":
        error += 1;
        break;
      case "quota":
        quota += 1;
        break;
      case "stuck":
        stuck += 1;
        break;
    }
  }

  return {
    total: members.length,
    working,
    waiting,
    killed,
    error,
    quota,
    stuck,
    attention: error + quota + stuck,
    hasActiveWork: working > 0,
  };
}

export function isSwarmActive(swarm: AntigravitySwarmSnapshot | null): boolean {
  return (
    swarm !== null &&
    swarm.members.some(
      (member) =>
        member.state === "working" || (member.state === "waiting" && member.unreadCount > 0),
    )
  );
}

export function swarmSummaryDotClass(counts: SwarmMemberCounts): string {
  if (counts.working > 0) return SWARM_MEMBER_STATE_META.working.dotClass;
  if (counts.error > 0) return SWARM_MEMBER_STATE_META.error.dotClass;
  if (counts.quota > 0 || counts.stuck > 0) return SWARM_MEMBER_STATE_META.quota.dotClass;
  if (counts.waiting > 0) return SWARM_MEMBER_STATE_META.waiting.dotClass;
  return SWARM_MEMBER_STATE_META.killed.dotClass;
}

export function formatSwarmMemberSummary(
  counts: SwarmMemberCounts,
  resolve: MessageResolver = mSource,
): string {
  const parts: string[] = [];
  if (counts.working > 0) {
    parts.push(
      resolve(
        msg({
          context: "swarm active worker count",
        })`${plural({ count: counts.working }, { one: part`${{ count: counts.working }} working`, other: part`${{ count: counts.working }} working` })}`,
      ),
    );
  }
  if (counts.waiting > 0) {
    parts.push(
      resolve(
        msg({
          context: "swarm waiting worker count",
        })`${plural({ count: counts.waiting }, { one: part`${{ count: counts.waiting }} waiting`, other: part`${{ count: counts.waiting }} waiting` })}`,
      ),
    );
  }
  if (counts.attention > 0) {
    parts.push(
      resolve(
        msg({
          context: "swarm error or quota worker count",
        })`${plural({ count: counts.attention }, { one: part`${{ count: counts.attention }} needs attention`, other: part`${{ count: counts.attention }} need attention` })}`,
      ),
    );
  }
  if (counts.killed > 0) {
    parts.push(
      resolve(
        msg({
          context: "swarm killed worker count",
        })`${plural({ count: counts.killed }, { one: part`${{ count: counts.killed }} killed`, other: part`${{ count: counts.killed }} killed` })}`,
      ),
    );
  }
  if (parts.length > 0) {
    return parts.join(" · ");
  }
  return resolve(msg("No workers"));
}

export function isSwarmBoardSlashCommand(text: string): boolean {
  return /^\/swarm\s+board$/i.test(text.trim());
}

export interface SwarmMessageTags {
  readonly mentions: readonly string[];
  readonly isBrief: boolean;
  readonly isDone: boolean;
  readonly isStall: boolean;
}

const MENTION_PATTERN = /(^|[\s(])@([a-z0-9][a-z0-9_-]*)/gi;
const DONE_TAG_PATTERN = /(^|\s)\[done\](?=\s|$|[.,:;!?])/i;
const STALL_TAG_PATTERN = /(^|\s)\[stall\](?=\s|$|[.,:;!?])/i;

export function parseSwarmMessageTags(
  message: Pick<AntigravitySwarmMessage, "text" | "kind" | "isControl">,
): SwarmMessageTags {
  const seen = new Set<string>();
  const mentions: string[] = [];
  MENTION_PATTERN.lastIndex = 0;
  for (const match of message.text.matchAll(MENTION_PATTERN)) {
    const handle = match[2];
    if (!handle) continue;
    const key = handle.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    mentions.push(handle);
  }

  return {
    mentions,
    isBrief: message.kind === "brief",
    isDone: DONE_TAG_PATTERN.test(message.text),
    isStall: STALL_TAG_PATTERN.test(message.text),
  };
}

export interface SwarmMessageFilter {
  readonly channel: string | null;
  readonly agent: string | null;
  readonly includeControl?: boolean;
}

export function filterSwarmMessages(
  messages: readonly AntigravitySwarmMessage[],
  filter: SwarmMessageFilter,
): AntigravitySwarmMessage[] {
  const includeControl = filter.includeControl ?? true;
  return messages.filter((message) => {
    if (!includeControl && message.isControl) return false;
    if (filter.channel !== null && message.channel !== filter.channel) return false;
    if (filter.agent !== null && message.agent !== filter.agent) return false;
    return true;
  });
}

export interface SwarmChannelSummary {
  readonly name: string;
  readonly topic: string | null;
  readonly archived: boolean;
  readonly messageCount: number;
}

export function collectSwarmBoardChannels(
  snapshot: Pick<AntigravitySwarmSnapshot, "channels" | "messages">,
): SwarmChannelSummary[] {
  const countsByChannel = new Map<string, number>();
  for (const message of snapshot.messages) {
    countsByChannel.set(message.channel, (countsByChannel.get(message.channel) ?? 0) + 1);
  }

  const byName = new Map<string, SwarmChannelSummary>();
  for (const channel of snapshot.channels) {
    byName.set(channel.name, {
      name: channel.name,
      topic: channel.topic,
      archived: channel.archived,
      messageCount: countsByChannel.get(channel.name) ?? 0,
    });
  }
  for (const [name, messageCount] of countsByChannel) {
    if (!byName.has(name)) {
      byName.set(name, {
        name,
        topic: null,
        archived: false,
        messageCount,
      });
    }
  }

  return [...byName.values()].toSorted((left, right) => {
    if (left.name === "main" && right.name !== "main") return -1;
    if (right.name === "main" && left.name !== "main") return 1;
    return left.name.localeCompare(right.name);
  });
}

export function collectSwarmBoardAgents(
  snapshot: Pick<AntigravitySwarmSnapshot, "members" | "messages">,
): string[] {
  const messageAgents = new Set(snapshot.messages.map((message) => message.agent));
  const ordered: string[] = [];
  const seen = new Set<string>();

  for (const member of snapshot.members) {
    if (!messageAgents.has(member.name) || seen.has(member.name)) continue;
    seen.add(member.name);
    ordered.push(member.name);
  }
  for (const message of snapshot.messages) {
    if (seen.has(message.agent)) continue;
    seen.add(message.agent);
    ordered.push(message.agent);
  }
  return ordered;
}

export interface SwarmWorkstreamTaskView {
  readonly name: string;
  readonly description: string | null;
  readonly member: AntigravitySwarmMember | null;
}

export interface SwarmWorkstreamView {
  readonly key: string;
  readonly id: string | null;
  readonly title: string;
  readonly goal: string | null;
  readonly tasks: readonly SwarmWorkstreamTaskView[];
}

export interface SwarmPlanGrouping {
  readonly workstreams: readonly SwarmWorkstreamView[];
  readonly ungroupedMembers: readonly AntigravitySwarmMember[];
}

export function groupSwarmPlanWorkstreams(
  plan: AntigravitySwarmPlan | null,
  members: readonly AntigravitySwarmMember[],
): SwarmPlanGrouping {
  if (plan === null) {
    return {
      workstreams: [],
      ungroupedMembers: [...members],
    };
  }

  const membersByName = new Map(members.map((member) => [member.name, member]));
  const groupedNames = new Set<string>();

  const workstreams: SwarmWorkstreamView[] = plan.threads.map((thread, index) => {
    const tasks: SwarmWorkstreamTaskView[] = thread.tasks.map((taskName) => {
      groupedNames.add(taskName);
      return {
        name: taskName,
        description: plan.tasks[taskName] ?? null,
        member: membersByName.get(taskName) ?? null,
      };
    });
    return {
      key: thread.id ?? `${thread.title}:${index}`,
      id: thread.id,
      title: thread.title,
      goal: thread.goal,
      tasks,
    };
  });

  const ungroupedMembers = members.filter((member) => !groupedNames.has(member.name));
  return { workstreams, ungroupedMembers };
}

const SWARM_TOOL_NAME_PATTERN = /(swarm|post_message|read_board)/i;
const SWARM_USER_COMMAND_PATTERN = /^\/swarm(?:\s|$)/i;

/**
 * Lightweight signature of swarm-related timeline items on an Antigravity thread.
 * Changes only when `/swarm` or a swarm tool call is added or updated, letting the UI
 * re-check swarm state without idle polling on non-swarm threads.
 */
export function swarmTurnActivitySignature(turnItems: ThreadStructure["turnItems"]): string | null {
  let count = 0;
  let latestId = "";
  let latestStatus = "";

  for (const item of turnItems) {
    if (
      item.type === "dynamic_tool" &&
      item.toolName !== null &&
      SWARM_TOOL_NAME_PATTERN.test(item.toolName)
    ) {
      count += 1;
      latestId = item.id;
      latestStatus = item.status;
    } else if (item.type === "user_message" && SWARM_USER_COMMAND_PATTERN.test(item.text.trim())) {
      count += 1;
      latestId = item.id;
      latestStatus = item.status;
    }
  }

  return count === 0 ? null : `${count}:${latestId}:${latestStatus}`;
}

const AGENT_ACCENT_STYLES = [
  "border-info/30 bg-info/12 text-info-foreground",
  "border-success/30 bg-success/12 text-success-foreground",
  "border-warning/30 bg-warning/12 text-warning-foreground",
  "border-primary/30 bg-primary/12 text-primary",
  "border-purple-500/30 bg-purple-500/12 text-purple-700 dark:text-purple-300",
  "border-cyan-500/30 bg-cyan-500/12 text-cyan-700 dark:text-cyan-300",
] as const;

export function agentAccentClass(name: string): string {
  let hash = 0;
  const normalized = name.trim().toLowerCase();
  for (let index = 0; index < normalized.length; index += 1) {
    hash = (hash * 31 + normalized.charCodeAt(index)) >>> 0;
  }
  return AGENT_ACCENT_STYLES[hash % AGENT_ACCENT_STYLES.length]!;
}

export function agentMonogram(name: string): string {
  const cleaned = name.replace(/^@+/, "").trim();
  if (cleaned.length === 0) return "?";
  const parts = cleaned.split(/[-_\s/]+/).filter((part) => part.length > 0);
  if (parts.length >= 2) {
    return `${parts[0]![0]!}${parts[1]![0]!}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

const RICH_MARKDOWN_PATTERN =
  /```|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)|^\s{0,3}(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s)/m;

export function hasRichMarkdownContent(text: string): boolean {
  return RICH_MARKDOWN_PATTERN.test(text);
}

export type SwarmTextToken =
  | { readonly kind: "text"; readonly offset: number; readonly value: string }
  | {
      readonly kind: "mention";
      readonly offset: number;
      readonly handle: string;
      readonly raw: string;
    }
  | {
      readonly kind: "channel";
      readonly offset: number;
      readonly channel: string;
      readonly raw: string;
    }
  | { readonly kind: "code"; readonly offset: number; readonly value: string };

const BOARD_INLINE_TOKEN_PATTERN =
  /`([^`\n]+)`|(?<![A-Za-z0-9_-])@#([A-Za-z0-9_-]+)|(?<![A-Za-z0-9_-])@([A-Za-z0-9][A-Za-z0-9_-]*)/g;

export function tokenizeSwarmMessage(text: string): SwarmTextToken[] {
  const tokens: SwarmTextToken[] = [];
  let cursor = 0;
  BOARD_INLINE_TOKEN_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(BOARD_INLINE_TOKEN_PATTERN)) {
    const start = match.index ?? 0;
    if (start > cursor) {
      tokens.push({ kind: "text", offset: cursor, value: text.slice(cursor, start) });
    }
    if (match[1] !== undefined) {
      tokens.push({ kind: "code", offset: start, value: match[1] });
    } else if (match[2] !== undefined) {
      tokens.push({ kind: "channel", offset: start, channel: match[2], raw: match[0] });
    } else if (match[3] !== undefined) {
      tokens.push({ kind: "mention", offset: start, handle: match[3], raw: match[0] });
    }
    cursor = start + match[0].length;
  }
  if (cursor < text.length) {
    tokens.push({ kind: "text", offset: cursor, value: text.slice(cursor) });
  }
  return tokens;
}

export interface SwarmExtractedArtifact {
  readonly id: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly alt: string;
  readonly src: string;
  readonly markdown: string;
}

const MARKDOWN_IMAGE_PATTERN = /!\[([^\]]*)\]\(([^)\s]+(?:\s+"[^"]*")?)\)/g;
const MAX_EXTRACTED_ARTIFACTS = 12;

export function extractMarkdownImages(
  sources: ReadonlyArray<{
    readonly sourceId: string;
    readonly label: string;
    readonly text: string;
  }>,
): SwarmExtractedArtifact[] {
  const artifacts: SwarmExtractedArtifact[] = [];
  const seenSrc = new Set<string>();
  for (const source of sources) {
    MARKDOWN_IMAGE_PATTERN.lastIndex = 0;
    for (const match of source.text.matchAll(MARKDOWN_IMAGE_PATTERN)) {
      const rawAlt = (match[1] ?? "").trim();
      const rawTarget = (match[2] ?? "").trim();
      const src = rawTarget.replace(/\s+"[^"]*"$/, "").trim();
      if (!src || seenSrc.has(src)) continue;
      seenSrc.add(src);
      artifacts.push({
        id: `${source.sourceId}:${src}`,
        sourceId: source.sourceId,
        sourceLabel: source.label,
        alt: rawAlt || source.label,
        src,
        markdown: `![${rawAlt || source.label}](${src})`,
      });
      if (artifacts.length >= MAX_EXTRACTED_ARTIFACTS) {
        return artifacts;
      }
    }
  }
  return artifacts;
}

export function latestBoardMessageByAgent(
  messages: readonly AntigravitySwarmMessage[],
): ReadonlyMap<string, AntigravitySwarmMessage> {
  const byAgent = new Map<string, AntigravitySwarmMessage>();
  for (const message of messages) {
    if (message.isControl) continue;
    const trimmed = message.text.trim();
    if (!trimmed) continue;
    byAgent.set(message.agent, message);
  }
  return byAgent;
}

export function concreteRuntimeSubagents(
  subagents: readonly OrchestrationV2Subagent[],
): RuntimeSubagent[] {
  return projectedSubagentsToRuntime(subagents).filter((agent) => agent.kind !== "workflow");
}

export function hasMultiAgentActivity(subagents: readonly OrchestrationV2Subagent[]): boolean {
  return concreteRuntimeSubagents(subagents).length >= 2;
}

export interface SubagentRosterCounts {
  readonly total: number;
  readonly running: number;
  readonly waiting: number;
  readonly completed: number;
  readonly failed: number;
  readonly stopped: number;
  readonly hasActiveWork: boolean;
  readonly totalTokens: number;
  readonly totalToolUses: number;
}

export function summarizeRuntimeSubagents(
  agents: readonly RuntimeSubagent[],
): SubagentRosterCounts {
  let running = 0;
  let waiting = 0;
  let completed = 0;
  let failed = 0;
  let stopped = 0;
  let totalTokens = 0;
  let totalToolUses = 0;

  for (const agent of agents) {
    switch (agent.status) {
      case "running":
      case "pending":
        running += 1;
        break;
      case "waiting":
      case "idle":
        waiting += 1;
        break;
      case "completed":
        completed += 1;
        break;
      case "failed":
        failed += 1;
        break;
      case "cancelled":
      case "interrupted":
        stopped += 1;
        break;
    }
    if (agent.usage) {
      totalTokens += agent.usage.totalTokens;
      totalToolUses += agent.usage.toolUses ?? 0;
    }
  }

  return {
    total: agents.length,
    running,
    waiting,
    completed,
    failed,
    stopped,
    hasActiveWork: running > 0,
    totalTokens,
    totalToolUses,
  };
}

function subagentSortRank(status: RuntimeSubagentStatus): number {
  switch (status) {
    case "running":
      return 0;
    case "pending":
      return 1;
    case "waiting":
      return 2;
    case "failed":
      return 3;
    case "interrupted":
      return 4;
    case "idle":
      return 5;
    case "completed":
      return 6;
    case "cancelled":
      return 7;
  }
}

export function sortRuntimeSubagents(agents: readonly RuntimeSubagent[]): RuntimeSubagent[] {
  return [...agents].toSorted(
    (left, right) =>
      subagentSortRank(left.status) - subagentSortRank(right.status) ||
      right.updatedAt.localeCompare(left.updatedAt) ||
      left.title.localeCompare(right.title),
  );
}

export interface SubagentActivityFeedEntry {
  readonly id: string;
  readonly agentId: string;
  readonly agentTitle: string;
  readonly status: RuntimeSubagentStatus;
  readonly at: string;
  readonly summary: string;
}

export function collectRecentSubagentActivity(
  agents: readonly RuntimeSubagent[],
  limit = 12,
): SubagentActivityFeedEntry[] {
  const entries: SubagentActivityFeedEntry[] = [];
  for (const agent of agents) {
    for (let index = 0; index < agent.recentActivity.length; index += 1) {
      const activity = agent.recentActivity[index]!;
      const summary = activity.summary.trim();
      if (!summary) continue;
      entries.push({
        id: `${agent.id}:${activity.at}:${index}`,
        agentId: agent.id,
        agentTitle: agent.title,
        status: agent.status,
        at: activity.at,
        summary,
      });
    }
  }
  entries.sort((left, right) => right.at.localeCompare(left.at));
  return entries.slice(0, limit);
}

export function formatCompactTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  return `${Math.max(0, Math.round(tokens))}`;
}

export function formatCompactDuration(durationMs: number): string {
  if (durationMs < 1_000) {
    return `${Math.max(0, Math.round(durationMs))}ms`;
  }
  const totalSeconds = Math.round(durationMs / 1_000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}
