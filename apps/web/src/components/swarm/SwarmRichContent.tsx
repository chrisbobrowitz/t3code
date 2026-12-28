import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2NativeChildStep } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import {
  BotIcon,
  ClockIcon,
  ImageIcon,
  MessageSquareTextIcon,
  TriangleAlertIcon,
  WrenchIcon,
} from "lucide-react";
import { lazy, Suspense } from "react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import {
  agentAccentClass,
  agentMonogram,
  hasRichMarkdownContent,
  type SwarmExtractedArtifact,
  tokenizeSwarmMessage,
} from "./swarmPresentation.logic";

const ChatMarkdown = lazy(() => import("../ChatMarkdown"));

export interface DistributionSegment {
  readonly key: string;
  readonly count: number;
  readonly barClass: string;
  readonly ariaLabel: string;
}

/** Static proportional status bar with zero repainting animations. */
export function SwarmStatusDistributionBar(props: {
  readonly segments: readonly DistributionSegment[];
}) {
  const nonZero = props.segments.filter((segment) => segment.count > 0);
  if (nonZero.length === 0) return null;
  const total = nonZero.reduce((sum, segment) => sum + segment.count, 0);
  return (
    <div
      className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted/60"
      role="img"
      aria-label={nonZero.map((segment) => segment.ariaLabel).join(", ")}
    >
      {nonZero.map((segment) => (
        <span
          key={segment.key}
          className={cn(
            "h-full first:rounded-s-full last:rounded-e-full",
            segment.barClass,
            nonZero.length > 1 && "border-e border-background/60 last:border-e-0",
          )}
          style={{ width: `${(segment.count / total) * 100}%` }}
        />
      ))}
    </div>
  );
}

export function AgentAvatar(props: {
  readonly name: string;
  readonly size?: "xs" | "sm" | "md";
  readonly statusDotClass?: string | undefined;
}) {
  const size = props.size ?? "sm";
  const sizeClass =
    size === "xs" ? "size-5 text-3xs" : size === "md" ? "size-7 text-2xs" : "size-6 text-3xs";
  return (
    <span className="relative inline-flex shrink-0">
      <span
        aria-hidden
        className={cn(
          "inline-flex items-center justify-center rounded-md border font-mono font-semibold tracking-tight select-none",
          sizeClass,
          agentAccentClass(props.name),
        )}
      >
        {agentMonogram(props.name)}
      </span>
      {props.statusDotClass ? (
        <span
          aria-hidden
          className={cn(
            "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-card",
            props.statusDotClass,
          )}
        />
      ) : null}
    </span>
  );
}

export function SwarmRichText(props: {
  readonly text: string;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly cwd?: string | undefined;
  readonly memberNames?: ReadonlySet<string> | undefined;
  readonly onSelectMember?: ((name: string) => void) | undefined;
  readonly onSelectChannel?: ((channel: string) => void) | undefined;
  readonly compact?: boolean | undefined;
}) {
  const { text, threadRef, environmentId, cwd, memberNames, onSelectMember, onSelectChannel } =
    props;

  if (hasRichMarkdownContent(text)) {
    return (
      <div
        className={cn(
          "min-w-0 text-xs leading-relaxed text-foreground/90 [&_img]:max-h-56 [&_img]:rounded-md [&_img]:border [&_img]:border-border/60",
          props.compact && "max-h-60 overflow-y-auto",
        )}
      >
        <Suspense
          fallback={
            <p className="m-0 whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground/90">
              {text}
            </p>
          }
        >
          <ChatMarkdown
            text={text}
            cwd={cwd}
            threadRef={threadRef}
            environmentId={environmentId}
            headingLevelOffset={2}
          />
        </Suspense>
      </div>
    );
  }

  const tokens = tokenizeSwarmMessage(text);
  return (
    <p className="m-0 whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground/90">
      {tokens.map((token) => {
        const tokenKey = `${token.kind}:${token.offset}`;
        switch (token.kind) {
          case "text":
            return <span key={tokenKey}>{token.value}</span>;
          case "code":
            return (
              <code
                key={tokenKey}
                className="rounded-sm border border-border/50 bg-muted/60 px-1 py-px font-mono text-2xs text-foreground"
              >
                {token.value}
              </code>
            );
          case "mention": {
            const clickable = memberNames?.has(token.handle) && onSelectMember !== undefined;
            if (clickable) {
              return (
                <button
                  key={tokenKey}
                  type="button"
                  onClick={() => onSelectMember(token.handle)}
                  className={cn(
                    "inline cursor-pointer rounded-sm border px-1 py-px font-mono text-2xs font-medium transition-colors hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    agentAccentClass(token.handle),
                  )}
                >
                  {token.raw}
                </button>
              );
            }
            return (
              <span
                key={tokenKey}
                className="rounded-sm bg-muted/70 px-1 py-px font-mono text-2xs font-medium text-foreground"
              >
                {token.raw}
              </span>
            );
          }
          case "channel":
            if (onSelectChannel) {
              return (
                <button
                  key={tokenKey}
                  type="button"
                  onClick={() => onSelectChannel(token.channel)}
                  className="inline cursor-pointer rounded-sm border border-info/30 bg-info/10 px-1 py-px font-mono text-2xs font-medium text-info-foreground transition-colors hover:bg-info/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  {token.raw}
                </button>
              );
            }
            return (
              <span
                key={tokenKey}
                className="rounded-sm bg-info/10 px-1 py-px font-mono text-2xs font-medium text-info-foreground"
              >
                {token.raw}
              </span>
            );
        }
      })}
    </p>
  );
}

/** Visual gallery for screenshots and image artifacts referenced in board posts or subagent outputs. */
export function SwarmArtifactsStrip(props: {
  readonly artifacts: readonly SwarmExtractedArtifact[];
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly cwd?: string | undefined;
}) {
  if (props.artifacts.length === 0) return null;
  return (
    <section className="flex min-w-0 flex-col gap-2" data-swarm-artifacts>
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <ImageIcon className="size-3.5 shrink-0" />
          <T>Screenshots & artifacts</T>
        </h3>
        <Badge size="sm" variant="secondary">
          {props.artifacts.length}
        </Badge>
      </div>
      <div className="grid grid-cols-1 gap-2 @sm/swarm:grid-cols-2">
        {props.artifacts.map((artifact) => (
          <figure
            key={artifact.id}
            className="m-0 flex min-w-0 flex-col overflow-hidden rounded-lg border border-border/60 bg-card/50"
          >
            <div className="flex min-h-24 items-center justify-center overflow-hidden bg-muted/25 p-2 [&_img]:max-h-40 [&_img]:w-full [&_img]:rounded [&_img]:object-contain [&_p]:m-0">
              <Suspense
                fallback={
                  <span className="truncate font-mono text-2xs text-muted-foreground">
                    {artifact.alt}
                  </span>
                }
              >
                <ChatMarkdown
                  text={artifact.markdown}
                  cwd={props.cwd}
                  threadRef={props.threadRef}
                  environmentId={props.environmentId}
                />
              </Suspense>
            </div>
            <figcaption className="flex items-center justify-between gap-2 border-t border-border/50 px-2.5 py-1.5 text-2xs">
              <span className="min-w-0 truncate font-medium text-foreground">{artifact.alt}</span>
              <span className="shrink-0 font-mono text-muted-foreground">
                {artifact.sourceLabel}
              </span>
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}

function formatStepLabel(type: string): string {
  const words = type.toLowerCase().replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function stepVisualKind(step: OrchestrationV2NativeChildStep): {
  readonly icon: typeof BotIcon;
  readonly nodeClass: string;
  readonly badgeVariant: "error" | "info" | "secondary" | "warning";
} {
  const upperType = step.type.toUpperCase();
  const upperStatus = (step.status ?? "").toUpperCase();
  if (upperType.includes("ERROR") || upperStatus === "ERROR") {
    return {
      icon: TriangleAlertIcon,
      nodeClass: "border-destructive/40 bg-destructive/12 text-destructive-foreground",
      badgeVariant: "error",
    };
  }
  if (step.toolCalls.length > 0) {
    return {
      icon: WrenchIcon,
      nodeClass: "border-info/40 bg-info/12 text-info-foreground",
      badgeVariant: "info",
    };
  }
  if (upperType.includes("WAIT") || upperStatus === "PENDING" || upperStatus === "RUNNING") {
    return {
      icon: ClockIcon,
      nodeClass: "border-warning/40 bg-warning/12 text-warning-foreground",
      badgeVariant: "warning",
    };
  }
  if (upperType.includes("PLANNER")) {
    return {
      icon: BotIcon,
      nodeClass: "border-primary/35 bg-primary/10 text-primary",
      badgeVariant: "secondary",
    };
  }
  return {
    icon: MessageSquareTextIcon,
    nodeClass: "border-border bg-muted/60 text-muted-foreground",
    badgeVariant: "secondary",
  };
}

function keyedToolCalls(
  toolCalls: OrchestrationV2NativeChildStep["toolCalls"],
): ReadonlyArray<{ readonly key: string; readonly name: string; readonly input: string }> {
  const seen = new Map<string, number>();
  return toolCalls.map((call) => {
    const base = `${call.name}:${call.input}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: `${base}#${count}`, name: call.name, input: call.input };
  });
}

/** Structured vertical step timeline for worker and native child transcripts. */
export function SwarmStepTimeline(props: {
  readonly steps: readonly OrchestrationV2NativeChildStep[];
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly cwd?: string | undefined;
}) {
  const gt = useGT();
  return (
    <ol className="m-0 flex list-none flex-col gap-3 p-0">
      {props.steps.map((step, index) => {
        const visual = stepVisualKind(step);
        const StepIcon = visual.icon;
        const isLast = index === props.steps.length - 1;
        return (
          <li key={step.index} className="relative flex min-w-0 gap-2.5">
            {!isLast ? (
              <span
                aria-hidden
                className="pointer-events-none absolute top-6 bottom-[-12px] left-2.5 w-px bg-border/60"
              />
            ) : null}
            <span
              aria-hidden
              className={cn(
                "mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full border",
                visual.nodeClass,
              )}
            >
              <StepIcon className="size-3" />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-2 rounded-lg border border-border/60 bg-card/45 p-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-foreground">
                  {formatStepLabel(step.type)}
                </span>
                {step.status !== null && step.status !== "DONE" ? (
                  <Badge size="sm" variant={visual.badgeVariant}>
                    {formatStepLabel(step.status)}
                  </Badge>
                ) : null}
                <span className="ms-auto font-mono text-2xs text-muted-foreground">
                  {gt`Step ${{ index: step.index + 1 }}`}
                </span>
              </div>

              {step.toolCalls.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  {keyedToolCalls(step.toolCalls).map((call) => (
                    <div
                      key={call.key}
                      className="flex min-w-0 flex-col gap-1 rounded-md border border-border/50 bg-muted/35 px-2 py-1.5"
                    >
                      <div className="flex items-center gap-1.5">
                        <WrenchIcon className="size-3 shrink-0 text-muted-foreground" />
                        <span className="truncate font-mono text-2xs font-medium text-foreground">
                          {call.name}
                        </span>
                      </div>
                      {call.input.trim().length > 0 ? (
                        <code className="max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-2xs text-muted-foreground">
                          {call.input}
                        </code>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}

              {step.text !== null && step.text.trim().length > 0 ? (
                <SwarmRichText
                  text={step.text}
                  threadRef={props.threadRef}
                  environmentId={props.environmentId}
                  cwd={props.cwd}
                  compact
                />
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
