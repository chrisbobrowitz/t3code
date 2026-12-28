import type { WorkflowQuestion, WorkflowRun, WorkflowStep } from "@t3tools/contracts/workflow";
import { describe, expect, it } from "vite-plus/test";

import {
  buildEgmStartRequest,
  collectEgmAgentThreads,
  deriveEgmReviewStages,
  extractEgmArtifactPaths,
  filterEgmWorkflowRuns,
  formatEgmSlashPrompt,
  prioritizeDesignDocPaths,
  EGM_QUICK_SKILLS,
} from "./egmPresentation.logic";

function makeRun(overrides: Partial<WorkflowRun>): WorkflowRun {
  return {
    runId: "run-1",
    workflow: "egm-review",
    version: 1,
    title: "EGM Review: spec.md",
    status: "running",
    detail: null,
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    startedAt: "2026-12-08T15:00:00.000Z",
    updatedAt: "2026-12-08T15:00:00.000Z",
    endedAt: null,
    ...overrides,
  };
}

function makeStep(overrides: Partial<WorkflowStep>): WorkflowStep {
  return {
    name: "stage5-zoom-out-0",
    kind: "agent",
    status: "completed",
    attempts: 1,
    detail: null,
    threadId: null,
    environmentId: null,
    result: null,
    said: null,
    startedAt: "2026-12-08T15:00:00.000Z",
    endedAt: "2026-12-08T15:01:00.000Z",
    ...overrides,
  };
}

describe("egmPresentation.logic", () => {
  it("formats slash prompts per provider harness", () => {
    const reviewSkill = EGM_QUICK_SKILLS.find((skill) => skill.id === "review")!;
    expect(formatEgmSlashPrompt(reviewSkill, "antigravity", "docs/designs/auth.md")).toBe(
      "/egm:egm-review docs/designs/auth.md",
    );
    expect(formatEgmSlashPrompt(reviewSkill, "claudeAgent", "docs/designs/auth.md")).toBe(
      "/egm:egm-review docs/designs/auth.md",
    );
    expect(formatEgmSlashPrompt(reviewSkill, "codex", "docs/designs/auth.md")).toBe(
      "$egm-review docs/designs/auth.md",
    );
  });

  it("prioritizes design docs over generic markdown files and reports", () => {
    expect(
      prioritizeDesignDocPaths([
        "README.md",
        "docs/designs/zoom_out_report.md",
        "docs/designs/webhooks.md",
        "design_draft.md",
        "notes.txt",
      ]),
    ).toEqual([
      "docs/designs/webhooks.md",
      "docs/designs/zoom_out_report.md",
      "design_draft.md",
      "README.md",
    ]);
  });

  it("builds single-model vs multi-provider Goldfish ensemble payloads", () => {
    const single = buildEgmStartRequest({
      kind: "review",
      project: "/repo",
      targetFile: "docs/designs/api.md",
      idea: "",
      docsDir: "docs/designs",
      outputDir: "",
      reviewMode: "interactive",
      elephantModel: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
      goldfishModels: [{ instanceId: "antigravity", model: "gemini-4-neon" }],
      nowMs: 1234,
    });
    expect(single.workflow).toBe("egm-review");
    expect(single.payload).toMatchObject({
      project: "/repo",
      targetFile: "docs/designs/api.md",
      mode: "interactive",
      elephantModel: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
      goldfishModel: { instanceId: "antigravity", model: "gemini-4-neon" },
    });

    const ensemble = buildEgmStartRequest({
      kind: "review",
      project: "/repo",
      targetFile: "docs/designs/api.md",
      idea: "",
      docsDir: "docs/designs",
      outputDir: ".egm",
      reviewMode: "consolidated",
      elephantModel: null,
      goldfishModels: [
        { instanceId: "antigravity", model: "gemini-4-neon" },
        { instanceId: "codex", model: "gpt-6.2-sol" },
      ],
      nowMs: 5678,
    });
    expect(ensemble.payload).toMatchObject({
      outputDir: ".egm",
      goldfishModels: [
        { instanceId: "antigravity", model: "gemini-4-neon" },
        { instanceId: "codex", model: "gpt-6.2-sol" },
      ],
    });
  });

  it("filters EGM runs, puts runs needing action first, and derives stage progress", () => {
    const runs: WorkflowRun[] = [
      makeRun({ runId: "other", workflow: "release" }),
      makeRun({ runId: "done", status: "completed", endedAt: "2026-12-08T15:10:00.000Z" }),
      makeRun({ runId: "gated", status: "waiting" }),
    ];
    const questions: WorkflowQuestion[] = [
      {
        runId: "gated",
        name: "stage5-gate-0",
        request: { title: "Proceed?", choices: ["proceed"] },
        askedAt: "2026-12-08T15:02:00.000Z",
        thread: null,
      },
    ];
    const filtered = filterEgmWorkflowRuns(runs, questions);
    expect(filtered.runs.map((run) => run.runId)).toEqual(["gated", "done"]);
    expect(filtered.needsYouCount).toBe(1);
    expect(filtered.activeCount).toBe(1);

    const stages = deriveEgmReviewStages(
      [
        makeStep({ name: "stage5-zoom-out-0", threadId: "t-z1" }),
        makeStep({
          name: "stage5-write-0",
          kind: "step",
          result: "/repo/docs/designs/zoom_out_report.md",
        }),
        makeStep({ name: "stage5-gate-0", kind: "ask", status: "running", endedAt: null }),
      ],
      questions,
    );
    expect(stages[0]).toMatchObject({
      id: "stage5",
      status: "waiting",
      threadIds: ["t-z1"],
      reportPath: "/repo/docs/designs/zoom_out_report.md",
    });
    expect(stages[1]?.status).toBe("pending");
  });

  it("extracts workspace-relative artifact paths and agent roles", () => {
    const steps: WorkflowStep[] = [
      makeStep({ name: "stage7-design-critic-0", kind: "agent", threadId: "t-gf" }),
      makeStep({ name: "stage7-0-resolve-plan", kind: "agent", threadId: "t-el" }),
      makeStep({
        name: "stage7-write-0",
        kind: "step",
        result: "/repo/docs/designs/critic_report.md",
      }),
    ];
    expect(extractEgmArtifactPaths(steps, null, "/repo")).toEqual([
      {
        label: "critic_report.md",
        absolutePath: "/repo/docs/designs/critic_report.md",
        relativePath: "docs/designs/critic_report.md",
      },
    ]);
    expect(collectEgmAgentThreads(steps)).toEqual([
      {
        stepName: "stage7-design-critic-0",
        threadId: "t-gf",
        role: "goldfish",
        status: "completed",
      },
      {
        stepName: "stage7-0-resolve-plan",
        threadId: "t-el",
        role: "elephant",
        status: "completed",
      },
    ]);
  });
});
