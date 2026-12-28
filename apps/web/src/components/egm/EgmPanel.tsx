import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { readWorkflowQuestion } from "@t3tools/client-runtime/workflows";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { WorkflowQuestion, WorkflowRun, WorkflowRunDetail } from "@t3tools/contracts/workflow";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircle2Icon,
  CircleDashedIcon,
  ExternalLinkIcon,
  FileTextIcon,
  InfoIcon,
  MessageSquareIcon,
  PlayIcon,
  RefreshCwIcon,
  ScaleIcon,
  SendIcon,
  SquareIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";

import { useComposerDraftStore, type DraftId } from "../../composerDraftStore";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  buildEgmModelOptions,
  buildEgmStartRequest,
  collectEgmAgentThreads,
  deriveEgmReviewStages,
  EGM_QUICK_SKILLS,
  EGM_WORKFLOW_NAMES,
  egmWorkflowInstalledStatus,
  extractEgmArtifactPaths,
  filterEgmWorkflowRuns,
  formatEgmSlashPrompt,
  parseEgmModelKey,
  prioritizeDesignDocPaths,
  type EgmModelOption,
  type EgmReviewMode,
  type EgmStageStatus,
  type EgmWorkflowKind,
} from "./egmPresentation.logic";
import { EGM_WORKFLOW_FILENAME, EGM_WORKFLOW_SOURCE } from "./egmWorkflowTemplate";

type EgmPanelTab = "launch" | "runs";

const DEFAULT_MODEL_VALUE = "__default__";

const REVIEW_MODE_OPTIONS: ReadonlyArray<{
  readonly value: EgmReviewMode;
  readonly label: string;
}> = [
  { value: "interactive", label: msg("Interactive (5 stages + gates)") },
  { value: "consolidated", label: msg("Consolidated (uninterrupted)") },
  { value: "feature-spec", label: msg("Feature spec only (Stages 5–8)") },
  { value: "implementation", label: msg("Implementation plan only (Stage 9)") },
];

const RUN_STATUS_VARIANT: Record<
  WorkflowRun["status"],
  "default" | "info" | "warning" | "success" | "secondary" | "error"
> = {
  running: "info",
  waiting: "warning",
  paused: "error",
  completed: "success",
  stopped: "secondary",
  skipped: "secondary",
  cancelled: "secondary",
};

const STAGE_BADGE_VARIANT: Record<
  EgmStageStatus,
  "outline" | "info" | "warning" | "success" | "error"
> = {
  pending: "outline",
  running: "info",
  waiting: "warning",
  completed: "success",
  failed: "error",
};

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

export interface EgmPanelProps {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly visible: boolean;
  readonly workspaceRoot: string | undefined;
  readonly selectedProviderDriver: string | undefined;
  readonly onOpenFile: (relativePath: string) => void;
  readonly onOpenThread?: ((childThreadId: ThreadId) => void) | undefined;
}

export function EgmPanel(props: EgmPanelProps) {
  const gt = useGT();
  const messages = useMessages();
  const nowIso = useNowMinute();

  const [activeTab, setActiveTab] = useState<EgmPanelTab>("launch");
  const [workflowKind, setWorkflowKind] = useState<EgmWorkflowKind>("review");
  const [targetFile, setTargetFile] = useState("docs/designs/design_draft.md");
  const [idea, setIdea] = useState("");
  const [docsDir, setDocsDir] = useState("docs/designs");
  const [outputDir, setOutputDir] = useState("");
  const [reviewMode, setReviewMode] = useState<EgmReviewMode>("interactive");
  const [elephantModelKey, setElephantModelKey] = useState<string>(DEFAULT_MODEL_VALUE);
  const [goldfishModelKeys, setGoldfishModelKeys] = useState<ReadonlyArray<string>>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [installingWorkflows, setInstallingWorkflows] = useState(false);

  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const workflowsEnabled = serverConfig?.settings.workflowsEnabled === true;
  const providers = serverConfig?.providers ?? EMPTY_PROVIDERS;
  const modelOptions = buildEgmModelOptions(providers);

  const canStartWorkflow = useAtomValue(
    serverEnvironment.startWorkflowRun.permissionAtom(props.environmentId),
  );
  const canSaveDefinition = useAtomValue(
    serverEnvironment.saveWorkflowDefinition.permissionAtom(props.environmentId),
  );
  const canAnswerQuestion = useAtomValue(
    serverEnvironment.answerWorkflowQuestion.permissionAtom(props.environmentId),
  );
  const canResumeRun = useAtomValue(
    serverEnvironment.resumeWorkflowRun.permissionAtom(props.environmentId),
  );
  const canCancelRun = useAtomValue(
    serverEnvironment.cancelWorkflowRun.permissionAtom(props.environmentId),
  );

  const startWorkflow = useAtomCommand(serverEnvironment.startWorkflowRun, {
    label: "egm workflow start",
    reportFailure: false,
  });
  const saveDefinition = useAtomCommand(serverEnvironment.saveWorkflowDefinition, {
    label: "egm workflow install",
    reportFailure: false,
  });
  const answerQuestion = useAtomCommand(serverEnvironment.answerWorkflowQuestion, {
    label: "egm workflow answer",
    reportFailure: false,
  });
  const resumeRun = useAtomCommand(serverEnvironment.resumeWorkflowRun, {
    label: "egm workflow resume",
    reportFailure: false,
  });
  const cancelRun = useAtomCommand(serverEnvironment.cancelWorkflowRun, {
    label: "egm workflow cancel",
    reportFailure: false,
  });

  const liveWorkflows = useEnvironmentQuery(
    props.visible && workflowsEnabled
      ? serverEnvironment.workflowsLive({ environmentId: props.environmentId, input: {} })
      : null,
    messages,
  );

  const mdSearch = useEnvironmentQuery(
    props.visible && props.workspaceRoot
      ? projectEnvironment.searchEntries({
          environmentId: props.environmentId,
          input: { cwd: props.workspaceRoot, query: ".md", limit: 30, kind: "file" },
        })
      : null,
    messages,
  );

  const discoveredDocs = prioritizeDesignDocPaths(
    (mdSearch.data?.entries ?? []).map((entry) => entry.path),
  ).slice(0, 8);

  const snapshot = liveWorkflows.data;
  const installState = egmWorkflowInstalledStatus(snapshot?.workflows ?? []);
  const egmState = filterEgmWorkflowRuns(snapshot?.runs ?? [], snapshot?.questions ?? []);

  const activeRunId =
    selectedRunId && egmState.runs.some((run) => run.runId === selectedRunId)
      ? selectedRunId
      : (egmState.runs[0]?.runId ?? null);

  const runDetailQuery = useEnvironmentQuery<WorkflowRunDetail, unknown>(
    props.visible && workflowsEnabled && activeTab === "runs" && activeRunId !== null
      ? serverEnvironment.workflowRun({
          environmentId: props.environmentId,
          input: { runId: activeRunId },
        })
      : null,
    messages,
  );

  const toggleGoldfishModel = (key: string) => {
    setGoldfishModelKeys((previous) =>
      previous.includes(key) ? previous.filter((item) => item !== key) : [...previous, key],
    );
  };

  const handleInstallWorkflows = async () => {
    setActionError(null);
    setStatusNote(null);
    setInstallingWorkflows(true);
    const result = await saveDefinition({
      environmentId: props.environmentId,
      input: {
        name: EGM_WORKFLOW_FILENAME,
        source: EGM_WORKFLOW_SOURCE,
      },
    });
    setInstallingWorkflows(false);
    if (result._tag === "Success") {
      if (result.value.problems.length > 0) {
        setActionError(result.value.problems.map((problem) => problem.message).join(" "));
      } else {
        setStatusNote(gt`Installed egm.ts workflows on this server.`);
      }
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setActionError(errorDisplayMessage(failure, messages));
    }
  };

  const handleStartWorkflow = async () => {
    if (!props.workspaceRoot) return;
    setActionError(null);
    setStatusNote(null);

    const elephantModel =
      elephantModelKey === DEFAULT_MODEL_VALUE ? null : parseEgmModelKey(elephantModelKey);
    const goldfishModels = goldfishModelKeys
      .map(parseEgmModelKey)
      .filter((spec): spec is NonNullable<typeof spec> => spec !== null);

    const request = buildEgmStartRequest({
      kind: workflowKind,
      project: props.workspaceRoot,
      targetFile,
      idea,
      docsDir,
      outputDir,
      reviewMode,
      elephantModel,
      goldfishModels,
      nowMs: Date.now(),
    });

    setStarting(true);
    const result = await startWorkflow({
      environmentId: props.environmentId,
      input: {
        workflow: request.workflow,
        payload: request.payload as never,
        idempotencyKey: request.idempotencyKey,
      },
    });
    setStarting(false);

    if (result._tag === "Success") {
      setSelectedRunId(result.value.runId);
      setActiveTab("runs");
      setStatusNote(gt`Started ${{ workflow: request.workflow }}.`);
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setActionError(errorDisplayMessage(failure, messages));
    }
  };

  const handleInsertQuickSkill = (skill: (typeof EGM_QUICK_SKILLS)[number]) => {
    const prompt = formatEgmSlashPrompt(
      skill,
      props.selectedProviderDriver,
      skill.id === "review" ? targetFile : skill.id === "drift" ? docsDir : undefined,
    );
    useComposerDraftStore.getState().setPrompt(props.composerDraftTarget, prompt);
    setStatusNote(gt`Inserted ${{ prompt }} into the thread composer.`);
  };

  const canSubmit =
    props.workspaceRoot !== undefined &&
    workflowsEnabled &&
    installState.installed &&
    canStartWorkflow &&
    !starting &&
    (workflowKind === "review"
      ? targetFile.trim().length > 0
      : workflowKind === "design"
        ? idea.trim().length > 0
        : true);

  const selectedElephantOption = modelOptions.find((option) => option.key === elephantModelKey);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <ScaleIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate text-xs font-semibold tracking-tight">
            <T>Elephant-Goldfish Model</T>
          </span>
          {egmState.needsYouCount > 0 ? (
            <Badge variant="warning" size="sm">
              <T>
                <Var>{egmState.needsYouCount}</Var> waiting
              </T>
            </Badge>
          ) : egmState.activeCount > 0 ? (
            <Badge variant="info" size="sm">
              <T>
                <Var>{egmState.activeCount}</Var> running
              </T>
            </Badge>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          <ToggleGroup
            size="sm"
            value={[activeTab]}
            onValueChange={(next) => {
              const first = next[0];
              if (first === "launch" || first === "runs") setActiveTab(first);
            }}
          >
            <Toggle value="launch">
              <T>Launch</T>
            </Toggle>
            <Toggle value="runs">
              <T>
                Runs (<Var>{egmState.runs.length}</Var>)
              </T>
            </Toggle>
          </ToggleGroup>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Open Workflows page`}
            render={<Link to="/workflows" />}
          >
            <ExternalLinkIcon />
          </Button>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-3 p-3">
          {actionError ? (
            <Alert variant="error" size="compact">
              <AlertTriangleIcon className="size-3.5" />
              <AlertTitle>
                <T>Action failed</T>
              </AlertTitle>
              <AlertDescription>{actionError}</AlertDescription>
            </Alert>
          ) : null}

          {statusNote ? (
            <Alert variant="info" size="compact">
              <InfoIcon className="size-3.5" />
              <AlertDescription>{statusNote}</AlertDescription>
            </Alert>
          ) : null}

          {!workflowsEnabled ? (
            <Alert variant="warning" size="compact">
              <AlertTriangleIcon className="size-3.5" />
              <AlertTitle>
                <T>Durable workflows are off</T>
              </AlertTitle>
              <AlertDescription>
                <T>
                  Enable Workflows in Labs to launch durable multi-provider Goldfish reviews from
                  this panel. In-thread slash commands below still work now.
                </T>
              </AlertDescription>
              <AlertAction>
                <Button size="xs" variant="outline" render={<Link to="/settings/labs" />}>
                  <T>Open Labs</T>
                </Button>
              </AlertAction>
            </Alert>
          ) : snapshot !== undefined && !installState.installed ? (
            <Alert variant="info" size="compact">
              <WrenchIcon className="size-3.5" />
              <AlertTitle>
                <T>EGM workflows not installed on this server</T>
              </AlertTitle>
              <AlertDescription>
                <T>
                  Install egm.ts to enable durable 5-stage reviews, cross-provider Goldfish
                  ensembles, and approval gates.
                </T>
              </AlertDescription>
              <AlertAction>
                <Button
                  size="xs"
                  variant="default"
                  disabled={!canSaveDefinition || installingWorkflows}
                  onClick={() => void handleInstallWorkflows()}
                >
                  {installingWorkflows ? <Spinner /> : null}
                  <T>Install EGM workflows</T>
                </Button>
              </AlertAction>
            </Alert>
          ) : null}

          {activeTab === "launch" ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <span className="text-2xs font-medium text-muted-foreground">
                  <T>Workflow</T>
                </span>
                <ToggleGroup
                  size="sm"
                  value={[workflowKind]}
                  onValueChange={(next) => {
                    const first = next[0];
                    if (first === "review" || first === "design" || first === "drift") {
                      setWorkflowKind(first);
                    }
                  }}
                >
                  <Toggle value="review">
                    <T>Review Doc</T>
                  </Toggle>
                  <Toggle value="design">
                    <T>Design Idea</T>
                  </Toggle>
                  <Toggle value="drift">
                    <T>Drift Audit</T>
                  </Toggle>
                </ToggleGroup>
              </div>

              {workflowKind === "review" ? (
                <div className="flex flex-col gap-2.5">
                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor="egm-target-file"
                      className="text-2xs font-medium text-muted-foreground"
                    >
                      <T>Design document</T>
                    </label>
                    <Input
                      id="egm-target-file"
                      size="compact"
                      font="mono"
                      value={targetFile}
                      onChange={(event) => setTargetFile(event.currentTarget.value)}
                      placeholder="docs/designs/webhooks.md"
                    />
                    {discoveredDocs.length > 0 ? (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {discoveredDocs.map((docPath) => (
                          <Button
                            key={docPath}
                            size="micro"
                            variant={targetFile === docPath ? "secondary" : "outline"}
                            onClick={() => setTargetFile(docPath)}
                          >
                            <FileTextIcon />
                            {docPath}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <ReviewModePicker
                    value={reviewMode}
                    onChange={setReviewMode}
                    resolve={messages}
                  />
                </div>
              ) : null}

              {workflowKind === "design" ? (
                <div className="flex flex-col gap-2.5">
                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor="egm-idea-input"
                      className="text-2xs font-medium text-muted-foreground"
                    >
                      <T>Concept or feature to design</T>
                    </label>
                    <Textarea
                      id="egm-idea-input"
                      size="sm"
                      rows={3}
                      value={idea}
                      onChange={(event) => setIdea(event.currentTarget.value)}
                      placeholder={gt`Describe the problem, goals, and constraints to explore with Elephant + Goldfish…`}
                    />
                  </div>
                  <ReviewModePicker
                    value={reviewMode}
                    onChange={setReviewMode}
                    resolve={messages}
                  />
                </div>
              ) : null}

              {workflowKind === "drift" ? (
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="egm-docs-dir"
                    className="text-2xs font-medium text-muted-foreground"
                  >
                    <T>Design docs folder</T>
                  </label>
                  <Input
                    id="egm-docs-dir"
                    size="compact"
                    font="mono"
                    value={docsDir}
                    onChange={(event) => setDocsDir(event.currentTarget.value)}
                    placeholder="docs/designs"
                  />
                </div>
              ) : null}

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="egm-output-dir"
                  className="text-2xs font-medium text-muted-foreground"
                >
                  <T>Report output folder (optional)</T>
                </label>
                <Input
                  id="egm-output-dir"
                  size="compact"
                  font="mono"
                  value={outputDir}
                  onChange={(event) => setOutputDir(event.currentTarget.value)}
                  placeholder={gt`Defaults to the document folder`}
                />
              </div>

              <div className="flex flex-col gap-2.5 rounded-lg border border-border/60 bg-muted/20 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">
                    <T>Model Assignment</T>
                  </span>
                  <span className="text-2xs text-muted-foreground">
                    <T>Cross-provider isolation</T>
                  </span>
                </div>

                {workflowKind !== "drift" ? (
                  <div className="flex flex-col gap-1">
                    <span className="text-2xs text-muted-foreground">
                      <T>Elephant (persistent draft & resolution thread)</T>
                    </span>
                    <Select
                      value={elephantModelKey}
                      onValueChange={(value) => {
                        if (typeof value === "string") setElephantModelKey(value);
                      }}
                    >
                      <SelectTrigger size="compact">
                        <SelectValue>
                          {selectedElephantOption
                            ? `${selectedElephantOption.providerLabel} · ${selectedElephantOption.modelLabel}`
                            : gt`Project default`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value={DEFAULT_MODEL_VALUE}>
                          <T>Project default</T>
                        </SelectItem>
                        {modelOptions.map((option) => (
                          <SelectItem key={option.key} value={option.key}>
                            {option.providerLabel} · {option.modelLabel}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                ) : null}

                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-2xs text-muted-foreground">
                      <T>Goldfish reviewers (fresh zero-context threads)</T>
                    </span>
                    {goldfishModelKeys.length > 0 ? (
                      <Button
                        size="micro"
                        variant="ghost-muted"
                        onClick={() => setGoldfishModelKeys([])}
                      >
                        <T>Use default</T>
                      </Button>
                    ) : null}
                  </div>
                  <GoldfishEnsemblePicker
                    options={modelOptions}
                    selectedKeys={goldfishModelKeys}
                    onToggle={toggleGoldfishModel}
                  />
                </div>
              </div>

              <Button
                size="sm"
                variant="default"
                disabled={!canSubmit}
                onClick={() => void handleStartWorkflow()}
              >
                {starting ? <Spinner /> : <PlayIcon />}
                {workflowKind === "review" ? (
                  <T>Start 5-Stage Goldfish Review</T>
                ) : workflowKind === "design" ? (
                  <T>Start Elephant → Goldfish Design</T>
                ) : (
                  <T>Run Drift Audit</T>
                )}
              </Button>

              <div className="flex flex-col gap-1.5 border-t border-border/60 pt-3">
                <span className="text-2xs font-medium text-muted-foreground">
                  <T>Quick in-thread slash commands</T>
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {EGM_QUICK_SKILLS.map((skill) => (
                    <Button
                      key={skill.id}
                      size="xs"
                      variant="outline"
                      onClick={() => handleInsertQuickSkill(skill)}
                    >
                      <SendIcon />
                      {messages(skill.label)}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <EgmRunsSection
              environmentId={props.environmentId}
              workspaceRoot={props.workspaceRoot}
              runs={egmState.runs}
              questionsByRunId={egmState.questionsByRunId}
              activeRunId={activeRunId}
              detail={runDetailQuery.data ?? null}
              detailLoading={runDetailQuery.isPending}
              nowIso={nowIso}
              canAnswerQuestion={canAnswerQuestion}
              canResumeRun={canResumeRun}
              canCancelRun={canCancelRun}
              onSelectRun={setSelectedRunId}
              onBackToLaunch={() => setActiveTab("launch")}
              onOpenFile={props.onOpenFile}
              onOpenThread={props.onOpenThread}
              onAnswer={async (runId, name, choice, reason) => {
                setActionError(null);
                const result = await answerQuestion({
                  environmentId: props.environmentId,
                  input: {
                    runId,
                    name,
                    choice,
                    ...(reason.trim() ? { reason: reason.trim() } : {}),
                  },
                });
                if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                  setActionError(errorDisplayMessage(squashAtomCommandFailure(result), messages));
                }
              }}
              onResume={async (runId) => {
                setActionError(null);
                const result = await resumeRun({
                  environmentId: props.environmentId,
                  input: { runId },
                });
                if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                  setActionError(errorDisplayMessage(squashAtomCommandFailure(result), messages));
                }
              }}
              onCancel={async (runId) => {
                setActionError(null);
                const result = await cancelRun({
                  environmentId: props.environmentId,
                  input: { runId, reason: "Cancelled from EGM panel" },
                });
                if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                  setActionError(errorDisplayMessage(squashAtomCommandFailure(result), messages));
                }
              }}
            />
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function ReviewModePicker(props: {
  readonly value: EgmReviewMode;
  readonly onChange: (next: EgmReviewMode) => void;
  readonly resolve: ReturnType<typeof useMessages>;
}) {
  const current = REVIEW_MODE_OPTIONS.find((option) => option.value === props.value);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-2xs font-medium text-muted-foreground">
        <T>Review mode</T>
      </span>
      <Select
        value={props.value}
        onValueChange={(next) => {
          if (
            next === "interactive" ||
            next === "consolidated" ||
            next === "feature-spec" ||
            next === "implementation"
          ) {
            props.onChange(next);
          }
        }}
      >
        <SelectTrigger size="compact">
          <SelectValue>{current ? props.resolve(current.label) : props.value}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {REVIEW_MODE_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {props.resolve(option.label)}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

function GoldfishEnsemblePicker(props: {
  readonly options: ReadonlyArray<EgmModelOption>;
  readonly selectedKeys: ReadonlyArray<string>;
  readonly onToggle: (key: string) => void;
}) {
  if (props.options.length === 0) {
    return (
      <span className="text-xs text-muted-foreground">
        <T>Project default model will be used.</T>
      </span>
    );
  }
  const featured = props.options.slice(0, 12);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-1">
        {featured.map((option) => {
          const selected = props.selectedKeys.includes(option.key);
          return (
            <Button
              key={option.key}
              size="micro"
              variant={selected ? "default" : "outline"}
              onClick={() => props.onToggle(option.key)}
            >
              {option.providerLabel}: {option.modelLabel}
            </Button>
          );
        })}
      </div>
      <span className="text-2xs text-muted-foreground">
        {props.selectedKeys.length === 0 ? (
          <T>Using project default. Pick 2+ models for a cross-provider Goldfish ensemble.</T>
        ) : props.selectedKeys.length === 1 ? (
          <T>1 model selected for all Goldfish reviewers.</T>
        ) : (
          <T>
            <Var>{props.selectedKeys.length}</Var> models rotating across parallel Goldfish
            reviewers.
          </T>
        )}
      </span>
    </div>
  );
}

function EgmRunsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | undefined;
  readonly runs: ReadonlyArray<WorkflowRun>;
  readonly questionsByRunId: ReadonlyMap<string, ReadonlyArray<WorkflowQuestion>>;
  readonly activeRunId: string | null;
  readonly detail: WorkflowRunDetail | null;
  readonly detailLoading: boolean;
  readonly nowIso: string;
  readonly canAnswerQuestion: boolean;
  readonly canResumeRun: boolean;
  readonly canCancelRun: boolean;
  readonly onSelectRun: (runId: string) => void;
  readonly onBackToLaunch: () => void;
  readonly onOpenFile: (relativePath: string) => void;
  readonly onOpenThread?: ((childThreadId: ThreadId) => void) | undefined;
  readonly onAnswer: (runId: string, name: string, choice: string, reason: string) => Promise<void>;
  readonly onResume: (runId: string) => Promise<void>;
  readonly onCancel: (runId: string) => Promise<void>;
}) {
  const messages = useMessages();
  if (props.runs.length === 0) {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ScaleIcon />
          </EmptyMedia>
          <EmptyTitle>
            <T>No EGM workflow runs yet</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              Start a 5-stage Goldfish review, full Elephant → Goldfish design, or drift audit from
              the Launch tab.
            </T>
          </EmptyDescription>
        </EmptyHeader>
        <Button size="xs" variant="outline" onClick={props.onBackToLaunch}>
          <ArrowLeftIcon />
          <T>Go to Launch</T>
        </Button>
      </Empty>
    );
  }

  const activeRun = props.runs.find((run) => run.runId === props.activeRunId) ?? props.runs[0]!;
  const detail = props.detail && props.detail.run.runId === activeRun.runId ? props.detail : null;
  const openQuestions = detail?.questions ?? props.questionsByRunId.get(activeRun.runId) ?? [];
  const steps = detail?.steps ?? [];
  const stages =
    activeRun.workflow === EGM_WORKFLOW_NAMES.review
      ? deriveEgmReviewStages(steps, openQuestions)
      : null;
  const threads = collectEgmAgentThreads(steps);
  const artifacts = extractEgmArtifactPaths(
    steps,
    detail?.run.result ?? activeRun.result,
    props.workspaceRoot,
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        {props.runs.slice(0, 6).map((run) => {
          const isSelected = run.runId === activeRun.runId;
          const questionCount = props.questionsByRunId.get(run.runId)?.length ?? 0;
          return (
            <button
              key={run.runId}
              type="button"
              onClick={() => props.onSelectRun(run.runId)}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors",
                isSelected
                  ? "border-primary/50 bg-accent/60 text-foreground"
                  : "border-border/60 bg-background hover:bg-accent/30",
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{run.title || run.workflow}</div>
                <div className="text-2xs text-muted-foreground">
                  {run.workflow} ·{" "}
                  {formatRelativeTimeLabel(run.startedAt, messages, Date.parse(props.nowIso))}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {questionCount > 0 ? (
                  <Badge variant="warning" size="sm">
                    <T>Gate</T>
                  </Badge>
                ) : null}
                <Badge variant={RUN_STATUS_VARIANT[run.status]} size="sm">
                  {run.status}
                </Badge>
              </div>
            </button>
          );
        })}
      </div>

      <div className="flex flex-col gap-3 rounded-lg border border-border/60 bg-muted/15 p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold">
              {activeRun.title || activeRun.workflow}
            </div>
            {activeRun.detail ? (
              <div className="text-2xs text-muted-foreground">{activeRun.detail}</div>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            {activeRun.status === "paused" && props.canResumeRun ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => void props.onResume(activeRun.runId)}
              >
                <RefreshCwIcon />
                <T>Resume</T>
              </Button>
            ) : null}
            {activeRun.endedAt === null && props.canCancelRun ? (
              <Button
                size="xs"
                variant="destructive-outline"
                onClick={() => void props.onCancel(activeRun.runId)}
              >
                <SquareIcon />
                <T>Cancel</T>
              </Button>
            ) : null}
          </div>
        </div>

        {props.detailLoading && detail === null ? (
          <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
            <Spinner />
            <T>Loading run steps…</T>
          </div>
        ) : null}

        {stages !== null ? (
          <div className="grid grid-cols-3 gap-1.5">
            {stages.map((stage) => (
              <div
                key={stage.id}
                className="flex flex-col gap-1 rounded-md border border-border/60 bg-background px-2 py-1.5"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-2xs font-medium">
                    {stage.shortLabel}. {messages(stage.title)}
                  </span>
                  <Badge variant={STAGE_BADGE_VARIANT[stage.status]} size="sm">
                    {stage.status}
                  </Badge>
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {openQuestions.map((question) => (
          <EgmGateCard
            key={`${question.runId}:${question.name}`}
            question={question}
            canAnswer={props.canAnswerQuestion}
            onAnswer={props.onAnswer}
          />
        ))}

        {artifacts.length > 0 ? (
          <div className="flex flex-col gap-1">
            <span className="text-2xs font-medium text-muted-foreground">
              <T>Reports & artifacts</T>
            </span>
            <div className="flex flex-wrap gap-1">
              {artifacts.map((artifact) => (
                <Button
                  key={artifact.absolutePath}
                  size="micro"
                  variant="outline"
                  disabled={artifact.relativePath === null}
                  onClick={() => {
                    if (artifact.relativePath) props.onOpenFile(artifact.relativePath);
                  }}
                >
                  <FileTextIcon />
                  {artifact.label}
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        {threads.length > 0 ? (
          <div className="flex flex-col gap-1">
            <span className="text-2xs font-medium text-muted-foreground">
              <T>Elephant & Goldfish threads</T>
            </span>
            <div className="flex flex-col gap-1">
              {threads.map((entry) => (
                <div
                  key={entry.threadId}
                  className="flex items-center justify-between gap-2 rounded-md border border-border/50 bg-background px-2 py-1"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    {entry.status === "completed" ? (
                      <CheckCircle2Icon className="size-3 shrink-0 text-success" />
                    ) : (
                      <CircleDashedIcon className="size-3 shrink-0 text-muted-foreground" />
                    )}
                    <Badge variant={entry.role === "elephant" ? "info" : "secondary"} size="sm">
                      {entry.role === "elephant" ? <T>Elephant</T> : <T>Goldfish</T>}
                    </Badge>
                    <span className="truncate text-2xs font-mono">{entry.stepName}</span>
                  </div>
                  {props.onOpenThread ? (
                    <Button
                      size="micro"
                      variant="ghost"
                      onClick={() => props.onOpenThread?.(ThreadId.make(entry.threadId))}
                    >
                      <MessageSquareIcon />
                      <T>Open</T>
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function EgmGateCard(props: {
  readonly question: WorkflowQuestion;
  readonly canAnswer: boolean;
  readonly onAnswer: (runId: string, name: string, choice: string, reason: string) => Promise<void>;
}) {
  const gt = useGT();
  const [reason, setReason] = useState("");
  const [submittingChoice, setSubmittingChoice] = useState<string | null>(null);
  const view = readWorkflowQuestion(props.question);

  const handleChoose = async (value: string) => {
    setSubmittingChoice(value);
    await props.onAnswer(props.question.runId, props.question.name, value, reason);
    setSubmittingChoice(null);
  };

  return (
    <div className="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning-surface p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-warning-foreground">
          <T>Approval gate</T>
        </span>
        <Badge variant="warning" size="sm">
          {props.question.name}
        </Badge>
      </div>
      <div className="text-xs text-foreground">{view.title}</div>
      <Input
        size="compact"
        value={reason}
        onChange={(event) => setReason(event.currentTarget.value)}
        placeholder={gt`Optional note or guidance for the Elephant agent…`}
      />
      <div className="flex flex-col gap-1.5">
        {view.choices.map((choice) => (
          <Button
            key={choice.value}
            size="xs"
            variant={
              choice.value === "proceed" ||
              choice.value === "apply" ||
              choice.value === "draft" ||
              choice.value === "review"
                ? "default"
                : "outline"
            }
            disabled={
              !props.canAnswer ||
              submittingChoice !== null ||
              (choice.requireReason && reason.trim().length === 0)
            }
            onClick={() => void handleChoose(choice.value)}
          >
            {submittingChoice === choice.value ? <Spinner /> : null}
            {choice.description ?? choice.value}
          </Button>
        ))}
      </div>
    </div>
  );
}
