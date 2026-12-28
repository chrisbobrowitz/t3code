import { msg } from "gt-react";
import type { ServerProvider } from "@t3tools/contracts/server";
import type {
  WorkflowQuestion,
  WorkflowRun,
  WorkflowStep,
  WorkflowSummary,
} from "@t3tools/contracts/workflow";

export const EGM_WORKFLOW_NAMES = {
  review: "egm-review",
  design: "egm-design",
  drift: "egm-drift-report",
} as const;

export type EgmWorkflowKind = keyof typeof EGM_WORKFLOW_NAMES;
export type EgmReviewMode = "interactive" | "consolidated" | "feature-spec" | "implementation";

export interface EgmModelSpec {
  readonly instanceId: string;
  readonly model: string;
}

export interface EgmModelOption {
  readonly key: string;
  readonly instanceId: string;
  readonly model: string;
  readonly providerLabel: string;
  readonly modelLabel: string;
  readonly driver: string;
}

export interface EgmQuickSkill {
  readonly id: string;
  readonly skillName: string;
  readonly label: string;
  readonly argPlaceholder?: string;
}

export const EGM_QUICK_SKILLS: ReadonlyArray<EgmQuickSkill> = [
  { id: "brainstorm", skillName: "egm-brainstorm", label: msg("Brainstorm"), argPlaceholder: "" },
  { id: "draft", skillName: "egm-draft", label: msg("Draft") },
  { id: "review", skillName: "egm-review", label: msg("Review"), argPlaceholder: "docs/designs/" },
  { id: "resolve", skillName: "egm-resolve", label: msg("Resolve") },
  { id: "lite", skillName: "egm-lite", label: msg("Lite") },
  { id: "bootstrap", skillName: "egm-bootstrap", label: msg("Bootstrap") },
  {
    id: "drift",
    skillName: "egm-drift-report",
    label: msg("Drift Report"),
    argPlaceholder: "docs/designs/",
  },
];

export type EgmStageStatus = "pending" | "running" | "waiting" | "completed" | "failed";

export interface EgmStageSummary {
  readonly id: string;
  readonly shortLabel: string;
  readonly title: string;
  readonly status: EgmStageStatus;
  readonly threadIds: ReadonlyArray<string>;
  readonly reportPath: string | null;
}

export interface EgmArtifactRef {
  readonly label: string;
  readonly absolutePath: string;
  readonly relativePath: string | null;
}

export function isEgmWorkflowName(name: string): boolean {
  return (
    name === EGM_WORKFLOW_NAMES.review ||
    name === EGM_WORKFLOW_NAMES.design ||
    name === EGM_WORKFLOW_NAMES.drift
  );
}

export function egmWorkflowInstalledStatus(workflows: ReadonlyArray<WorkflowSummary>): {
  readonly installed: boolean;
  readonly missing: ReadonlyArray<string>;
} {
  const registered = new Set(workflows.map((workflow) => workflow.name));
  const required = Object.values(EGM_WORKFLOW_NAMES);
  const missing = required.filter((name) => !registered.has(name));
  return { installed: missing.length === 0, missing };
}

export function formatEgmSlashPrompt(
  skill: EgmQuickSkill,
  providerDriver: string | undefined,
  targetPath?: string,
): string {
  const trimmedTarget = targetPath?.trim() ?? "";
  const arg =
    trimmedTarget.length > 0 && (skill.id === "review" || skill.id === "drift")
      ? ` ${trimmedTarget}`
      : skill.argPlaceholder
        ? ` ${skill.argPlaceholder}`
        : "";
  if (providerDriver === "codex") {
    return `$${skill.skillName}${arg}`;
  }
  return `/egm:${skill.skillName}${arg}`;
}

export function filterEgmWorkflowRuns(
  runs: ReadonlyArray<WorkflowRun>,
  questions: ReadonlyArray<WorkflowQuestion>,
): {
  readonly runs: ReadonlyArray<WorkflowRun>;
  readonly questionsByRunId: ReadonlyMap<string, ReadonlyArray<WorkflowQuestion>>;
  readonly needsYouCount: number;
  readonly activeCount: number;
} {
  const egmRuns = runs.filter((run) => isEgmWorkflowName(run.workflow));
  const egmRunIds = new Set(egmRuns.map((run) => run.runId));
  const questionsMap = new Map<string, WorkflowQuestion[]>();
  for (const question of questions) {
    if (!egmRunIds.has(question.runId)) continue;
    const existing = questionsMap.get(question.runId);
    if (existing) existing.push(question);
    else questionsMap.set(question.runId, [question]);
  }

  let needsYouCount = 0;
  let activeCount = 0;
  for (const run of egmRuns) {
    if (run.endedAt === null) activeCount += 1;
    if (run.status === "paused" || (questionsMap.get(run.runId)?.length ?? 0) > 0) {
      needsYouCount += 1;
    }
  }

  const sorted = egmRuns.slice().sort((left, right) => {
    const leftNeeds =
      left.status === "paused" || (questionsMap.get(left.runId)?.length ?? 0) > 0 ? 0 : 1;
    const rightNeeds =
      right.status === "paused" || (questionsMap.get(right.runId)?.length ?? 0) > 0 ? 0 : 1;
    if (leftNeeds !== rightNeeds) return leftNeeds - rightNeeds;
    const leftActive = left.endedAt === null ? 0 : 1;
    const rightActive = right.endedAt === null ? 0 : 1;
    if (leftActive !== rightActive) return leftActive - rightActive;
    return right.startedAt.localeCompare(left.startedAt);
  });

  return {
    runs: sorted,
    questionsByRunId: questionsMap,
    needsYouCount,
    activeCount,
  };
}

export function buildEgmModelOptions(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<EgmModelOption> {
  const options: EgmModelOption[] = [];
  for (const provider of providers) {
    if (!provider.enabled || provider.status === "disabled") continue;
    const providerLabel = provider.displayName ?? provider.instanceId;
    const visibleModels = provider.models.filter((model) => model.isLegacy !== true);
    const chosen = visibleModels.length > 0 ? visibleModels : provider.models;
    for (const model of chosen) {
      options.push({
        key: `${provider.instanceId}::${model.slug}`,
        instanceId: provider.instanceId,
        model: model.slug,
        providerLabel,
        modelLabel: model.shortName ?? model.name,
        driver: provider.driver,
      });
    }
  }
  return options;
}

export function parseEgmModelKey(key: string): EgmModelSpec | null {
  const separator = key.indexOf("::");
  if (separator <= 0) return null;
  const instanceId = key.slice(0, separator);
  const model = key.slice(separator + 2);
  if (!instanceId || !model) return null;
  return { instanceId, model };
}

export function prioritizeDesignDocPaths(paths: ReadonlyArray<string>): ReadonlyArray<string> {
  const rank = (entry: string): number => {
    const lower = entry.toLowerCase();
    if (lower.includes("docs/designs/")) return 0;
    if (lower.endsWith("design_draft.md") || lower.endsWith("concepts_brief.md")) return 1;
    if (lower.includes("design") || lower.includes("rfc") || lower.includes("spec")) return 2;
    if (lower.endsWith("_report.md") || lower.endsWith("_drift_report.md")) return 4;
    return 3;
  };
  return paths
    .filter((entry) => entry.toLowerCase().endsWith(".md"))
    .slice()
    .sort((left, right) => rank(left) - rank(right) || left.localeCompare(right));
}

export function buildEgmIdempotencyKey(kind: EgmWorkflowKind, hint: string, nowMs: number): string {
  const slug =
    hint
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "run";
  return `egm-${kind}-${slug}-${nowMs}`;
}

export function buildEgmStartRequest(input: {
  readonly kind: EgmWorkflowKind;
  readonly project: string;
  readonly targetFile: string;
  readonly idea: string;
  readonly docsDir: string;
  readonly outputDir: string;
  readonly reviewMode: EgmReviewMode;
  readonly elephantModel: EgmModelSpec | null;
  readonly goldfishModels: ReadonlyArray<EgmModelSpec>;
  readonly nowMs: number;
}): {
  readonly workflow: string;
  readonly payload: Record<string, unknown>;
  readonly idempotencyKey: string;
} {
  const workflow = EGM_WORKFLOW_NAMES[input.kind];
  const outputDir = input.outputDir.trim();
  const modelFields: Record<string, unknown> = {
    ...(input.elephantModel ? { elephantModel: input.elephantModel } : {}),
    ...(input.goldfishModels.length === 1
      ? { goldfishModel: input.goldfishModels[0] }
      : input.goldfishModels.length > 1
        ? { goldfishModels: [...input.goldfishModels] }
        : {}),
  };

  if (input.kind === "review") {
    const targetFile = input.targetFile.trim();
    return {
      workflow,
      idempotencyKey: buildEgmIdempotencyKey("review", targetFile, input.nowMs),
      payload: {
        project: input.project,
        targetFile,
        mode: input.reviewMode,
        ...(outputDir ? { outputDir } : {}),
        ...modelFields,
      },
    };
  }

  if (input.kind === "design") {
    const idea = input.idea.trim();
    return {
      workflow,
      idempotencyKey: buildEgmIdempotencyKey("design", idea, input.nowMs),
      payload: {
        project: input.project,
        idea,
        reviewMode: input.reviewMode,
        ...(outputDir ? { outputDir } : {}),
        ...modelFields,
      },
    };
  }

  const docsDir = input.docsDir.trim();
  const driftModel = input.goldfishModels[0] ?? null;
  return {
    workflow,
    idempotencyKey: buildEgmIdempotencyKey("drift", docsDir || "designs", input.nowMs),
    payload: {
      project: input.project,
      ...(docsDir ? { docsDir } : {}),
      ...(outputDir ? { outputDir } : {}),
      ...(driftModel ? { goldfishModel: driftModel } : {}),
    },
  };
}

const REVIEW_STAGE_SPECS = [
  { id: "stage5", shortLabel: "5", title: msg("Zoom Out"), prefix: "stage5-" },
  { id: "stage6", shortLabel: "6", title: msg("Comprehension"), prefix: "stage6-" },
  { id: "stage7", shortLabel: "7", title: msg("Critic"), prefix: "stage7-" },
  { id: "stage8", shortLabel: "8", title: msg("Re-Zoom"), prefix: "stage8-" },
  { id: "stage9", shortLabel: "9", title: msg("Impl Ready"), prefix: "stage9-" },
  {
    id: "consolidated",
    shortLabel: "✓",
    title: msg("Report"),
    prefix: "write-consolidated-report",
  },
] as const;

export function deriveEgmReviewStages(
  steps: ReadonlyArray<WorkflowStep>,
  openQuestions: ReadonlyArray<WorkflowQuestion>,
): ReadonlyArray<EgmStageSummary> {
  const openNames = new Set(openQuestions.map((question) => question.name));

  return REVIEW_STAGE_SPECS.map((spec) => {
    const matched = steps.filter((step) => step.name.startsWith(spec.prefix));
    if (matched.length === 0) {
      return {
        id: spec.id,
        shortLabel: spec.shortLabel,
        title: spec.title,
        status: "pending" as const,
        threadIds: [],
        reportPath: null,
      };
    }

    const threadIds: string[] = [];
    let reportPath: string | null = null;
    for (const step of matched) {
      if (step.threadId && !threadIds.includes(step.threadId)) {
        threadIds.push(step.threadId);
      }
      if (
        (step.name.includes("-write-") || step.name === "write-consolidated-report") &&
        typeof step.result === "string" &&
        step.result.endsWith(".md")
      ) {
        reportPath = step.result;
      }
    }

    const hasWaitingGate = matched.some((step) => openNames.has(step.name));
    const hasFailed = matched.some((step) => step.status === "failed");
    const hasRunning = matched.some((step) => step.status === "running");

    const status: EgmStageStatus = hasWaitingGate
      ? "waiting"
      : hasFailed
        ? "failed"
        : hasRunning
          ? "running"
          : "completed";

    return {
      id: spec.id,
      shortLabel: spec.shortLabel,
      title: spec.title,
      status,
      threadIds,
      reportPath,
    };
  });
}

function toWorkspaceRelativePath(
  absolutePath: string,
  workspaceRoot: string | undefined,
): string | null {
  if (!workspaceRoot) return null;
  const normalizedRoot = workspaceRoot.replace(/\/+$/, "");
  if (!normalizedRoot) return null;
  if (absolutePath.startsWith(`${normalizedRoot}/`)) {
    return absolutePath.slice(normalizedRoot.length + 1);
  }
  return null;
}

function collectMarkdownPaths(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    if (value.startsWith("/") && value.endsWith(".md")) {
      out.add(value);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectMarkdownPaths(entry, out);
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      if (
        key.toLowerCase().includes("path") ||
        key.toLowerCase().includes("report") ||
        key.toLowerCase().includes("file")
      ) {
        collectMarkdownPaths(entry, out);
      }
    }
  }
}

export function extractEgmArtifactPaths(
  steps: ReadonlyArray<WorkflowStep>,
  runResult: unknown,
  workspaceRoot: string | undefined,
): ReadonlyArray<EgmArtifactRef> {
  const paths = new Set<string>();
  for (const step of steps) {
    if (step.status === "completed") {
      collectMarkdownPaths(step.result, paths);
    }
  }
  collectMarkdownPaths(runResult, paths);

  return [...paths].map((absolutePath) => {
    const slash = Math.max(absolutePath.lastIndexOf("/"), absolutePath.lastIndexOf("\\"));
    return {
      label: slash >= 0 ? absolutePath.slice(slash + 1) : absolutePath,
      absolutePath,
      relativePath: toWorkspaceRelativePath(absolutePath, workspaceRoot),
    };
  });
}

export function collectEgmAgentThreads(steps: ReadonlyArray<WorkflowStep>): ReadonlyArray<{
  readonly stepName: string;
  readonly threadId: string;
  readonly role: "elephant" | "goldfish";
  readonly status: WorkflowStep["status"];
}> {
  const seen = new Set<string>();
  const rows: Array<{
    readonly stepName: string;
    readonly threadId: string;
    readonly role: "elephant" | "goldfish";
    readonly status: WorkflowStep["status"];
  }> = [];

  for (const step of steps) {
    if (step.kind !== "agent" || !step.threadId || seen.has(step.threadId)) continue;
    seen.add(step.threadId);
    const lower = step.name.toLowerCase();
    const role = lower.includes("elephant") || lower.includes("resolve") ? "elephant" : "goldfish";
    rows.push({
      stepName: step.name,
      threadId: step.threadId,
      role,
      status: step.status,
    });
  }
  return rows;
}
